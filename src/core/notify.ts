import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { displayName, lastPublication, onLastPublication, ownerOf, publications, reviewersOf } from "./approval.ts";
import { buildContext } from "./context.ts";
import { VERDICT_LABEL } from "./feedback.ts";
import { commandProblem, MARKER, notifyLabel, type KeyRef } from "./keys.ts";
import type { LocalKey, Notify, Participant, ParticipantRole, Review, Round, Uid } from "./model.ts";
import type { Reviews } from "./reviews.ts";

/**
 * Envoi des notifications (§10) : un POST JSON (`url:`), une commande lancée par le shell de la
 * plateforme (`cmd:`), ou un relais vers l'owner pour un reviewer éphémère (`owner`). Les contacts
 * sont dans local.json : seuls les participants dont la clé est sur cette machine sont prévenus
 * d'ici ; les autres le sont par `lr sync` sur leur machine.
 */

/** Délai d'un envoi : réponse d'une url, ou temps après lequel une commande qui tourne encore a réussi. */
export const DELIVERY_WAIT_MS = 10_000;

export interface DeliveryOptions {
  /** 10 s par défaut ; les tests le raccourcissent. */
  waitMs?: number;
}

export type NotifyEvent = "publication" | "review" | "stopped" | "unreachable" | "approved" | "relaunched" | "closed" | "reopened";

/** Ce que reçoit le destinataire : le corps du POST, et le fichier `{file}` en Markdown. */
export interface Notification {
  event: NotifyEvent;
  review: { id: number; uid: Uid; title: string };
  recipient: { pid: Uid; role: ParticipantRole; name: string };
  /** Une ligne, avec la commande à lancer. */
  message: string;
  /** Le Markdown de `lr resume` pour ce destinataire. */
  context: string;
  /**
   * Reviewers en `--notify owner` (subagents éphémères) : l'owner reçoit l'événement pour eux et
   * relance un subagent par reviewer avec sa clé (`lr resume --key …`).
   */
  relay?: { via: "owner"; reviewers: { pid: Uid; name: string; key: string; command: string }[] };
}

export type DeliveryResult = { ok: true } | { ok: false; error: string };

/** Un contact qu'on joint directement (le relais `owner` passe par celui de l'owner). */
export type DirectNotify = Exclude<Notify, { kind: "owner" }>;

/* ---------- envoi bas niveau ---------- */

/** POST JSON : succès sur une réponse 2xx avant le délai. */
export function postJson(url: string, body: unknown, waitMs = DELIVERY_WAIT_MS): Promise<DeliveryResult> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: DeliveryResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return resolve({ ok: false, error: `adresse invalide : ${url}` });
    }
    const data = Buffer.from(JSON.stringify(body), "utf8");
    const lib = u.protocol === "https:" ? https : http;
    // Pas d'agent : aucune connexion gardée ouverte ne retient la commande après l'envoi.
    const rq = lib.request(u, {
      method: "POST",
      agent: false,
      headers: { "content-type": "application/json; charset=utf-8", "content-length": data.length, "user-agent": "loopreview" },
    });
    const timer = setTimeout(() => {
      finish({ ok: false, error: `pas de réponse en ${seconds(waitMs)}` });
      rq.destroy();
    }, waitMs);
    rq.on("response", (rs) => {
      const code = rs.statusCode ?? 0;
      finish(code >= 200 && code < 300 ? { ok: true } : { ok: false, error: `réponse HTTP ${code}` });
      // Le code suffit : un corps sans fin (flux, long-polling) ne doit pas garder la socket, ni lr, en vie.
      rs.on("error", () => {});
      rs.destroy();
      rq.destroy();
    });
    rq.on("error", (e: NodeJS.ErrnoException) => finish({ ok: false, error: e.code ? `${e.code} (${u.host})` : e.message }));
    rq.end(data);
  });
}

const seconds = (ms: number) => (ms >= 1000 && ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);

/**
 * Remplace `{message}` et `{file}` dans une commande, cités pour le shell de la plateforme. Les
 * valeurs passent toujours par l'environnement (`LR_MESSAGE`, `LR_FILE`), jamais dans la commande.
 * - sh : `"$LR_MESSAGE"` et `"$LR_FILE"`. sh n'analyse jamais à nouveau le résultat d'un
 *   développement : aucun contexte autour du marqueur ne peut exécuter la valeur.
 * - cmd.exe : `"%LR_MESSAGE%"`, la valeur passant par l'environnement. cmd.exe ne réinterprète pas
 *   le texte d'une variable développée, et entre guillemets `& | < > ^` restent littéraux ; la valeur
 *   ne contient donc aucun guillemet (remplacés par des apostrophes), seule façon d'empêcher d'en
 *   sortir, y compris quand la commande est un fichier .cmd qui relaie ses arguments (`%*`). Les
 *   barres obliques inverses finales sont doublées pour que le programme ne lise pas `\"`.
 *   La commande est écrite dans un fichier .cmd (voir `runCommand`) : ses `%` littéraux sont
 *   doublés (`%%`), pour garder le sens qu'ils avaient sur la ligne de commande.
 * Une commande que `commandProblem` refuse (marqueur collé ou cité, `^` ou guillemet non fermé
 * sous Windows) lève une erreur.
 */
export function expandCommand(
  command: string,
  values: { message: string; file: string | null },
  platform: NodeJS.Platform = process.platform,
): { command: string; env: Record<string, string> } {
  const win = platform === "win32";
  const message = win ? values.message.replace(/"/g, "'").replace(/(\\+)$/, "$1$1") : values.message;
  // LR_FILE toujours défini : une valeur héritée de l'environnement ne doit pas passer pour la nôtre.
  const env: Record<string, string> = { LR_MESSAGE: message, LR_FILE: values.file ?? "" };
  const quoted = (name: "message" | "file") => {
    const v = name === "message" ? "LR_MESSAGE" : "LR_FILE";
    return win ? `"%${v}%"` : `"$${v}"`;
  };
  const refused = commandProblem(command, platform);
  if (refused) throw new Error(refused);
  // Les marqueurs ne contiennent pas de % : doubler d'abord ne touche pas aux variables de lr.
  const text = win ? command.replace(/%/g, "%%") : command;
  const out = text.replace(MARKER, (_m, before: string, name: "message" | "file") => before + quoted(name));
  return { command: out, env };
}

/** Dossier privé d'un envoi (fichier {file}, lanceur .cmd), retiré au bout d'un jour. */
function deliveryDir(): string {
  sweepNotificationFiles();
  return mkdtempSync(join(tmpdir(), "lr-notify-"));
}

/**
 * Lance la commande par le shell sans attendre sa fin : succès si elle tourne encore après le délai
 * ou si elle sort avec 0 ; échec si elle sort avant avec un autre code ou ne démarre pas. Toute la
 * commande va au bout, même après la sortie de lr :
 * - POSIX : `sh -c` dans son propre groupe de processus (`detached`).
 * - Windows : sans `detached`, Node place l'enfant dans un job tué à la sortie de lr ; avec, il n'a
 *   plus de console et cmd.exe sort parfois avec 0xC000013A. La commande est donc écrite dans un
 *   fichier .cmd lancé par un cmd.exe petit-enfant (`cmd.exe /d /c cmd.exe /d /c <fichier>`) : le
 *   job le laisse partir, il garde la console et finit la commande ; l'extérieur transmet le code de
 *   sortie et peut mourir avec lr. Il ne lit que le chemin du fichier : il ne développe jamais
 *   `%LR_MESSAGE%`.
 */
export function runCommand(command: string, env: Record<string, string>, waitMs = DELIVERY_WAIT_MS, dir?: string): Promise<DeliveryResult> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      const full = { ...process.env, ...env };
      if (process.platform === "win32") {
        const run = join(dir ?? deliveryDir(), "run.cmd");
        writeFileSync(run, `@echo off\r\n${command}\r\n`);
        child = spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", "cmd.exe", "/d", "/c", run], { env: full, stdio: "ignore", windowsHide: true });
      } else {
        child = spawn(command, { shell: true, env: full, stdio: "ignore", detached: true });
      }
    } catch (e) {
      return resolve({ ok: false, error: `la commande ne démarre pas : ${(e as Error).message}` });
    }
    let done = false;
    const finish = (r: DeliveryResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      // Elle tourne encore : c'est un succès, et elle continue sans retenir lr.
      child.unref();
      finish({ ok: true });
    }, waitMs);
    child.once("error", (e) => finish({ ok: false, error: `la commande ne démarre pas : ${e.message}` }));
    child.once("exit", (code, signal) =>
      finish(code === 0 ? { ok: true } : { ok: false, error: signal ? `la commande a été arrêtée (${signal})` : `la commande est sortie avec le code ${code}` }),
    );
  });
}

/** Markdown de toute la notification (`{file}`). */
export function notificationMarkdown(n: Notification): string {
  const o = [
    `# LoopReview : notification (${n.event})`,
    "",
    `- Revue : #${n.review.id} « ${n.review.title} » · uid ${n.review.uid}`,
    `- Destinataire : ${n.recipient.role} « ${n.recipient.name} » (pid ${n.recipient.pid})`,
  ];
  for (const x of n.relay?.reviewers ?? []) o.push(`- Relais : « ${x.name} » est un subagent éphémère (--notify owner) : relancez un subagent avec \`${x.command}\``);
  o.push("", n.message, "", "---", "", n.context);
  return o.join("\n");
}

/** Envoie une notification par un contact direct (url ou cmd). */
export async function deliver(notify: DirectNotify, n: Notification, opts: DeliveryOptions = {}): Promise<DeliveryResult> {
  const waitMs = opts.waitMs ?? DELIVERY_WAIT_MS;
  if (notify.kind === "url") return postJson(notify.url, n, waitMs);
  // Contact enregistré avant ce contrôle : refusé à l'envoi plutôt que lancé sans protection.
  const refused = commandProblem(notify.command);
  if (refused) return { ok: false, error: refused };
  // Fichiers laissés en place : la commande peut les lire après notre retour (retirés au bout d'un jour).
  const wantsFile = notify.command.includes("{file}");
  const dir = wantsFile || process.platform === "win32" ? deliveryDir() : undefined;
  let file: string | null = null;
  if (wantsFile) {
    file = join(dir!, "notification.md");
    writeFileSync(file, notificationMarkdown(n));
  }
  const { command, env } = expandCommand(notify.command, { message: n.message, file });
  return runCommand(command, env, waitMs, dir);
}

/** Retire les fichiers {file} de plus d'un jour : leur commande a eu tout le temps de les lire. */
function sweepNotificationFiles() {
  try {
    const dir = tmpdir();
    for (const name of readdirSync(dir)) {
      if (!name.startsWith("lr-notify-")) continue;
      const path = join(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs > 86_400_000) rmSync(path, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

/* ---------- événements ---------- */

/** Un événement de la revue, et ce qu'il faut pour le décrire. */
export type ReviewEvent =
  | { event: "publication"; round: Round }
  | { event: "review"; round: Round }
  | { event: "stopped"; pid: Uid }
  /** `error` : la raison de l'échec, quand il a eu lieu ici. */
  | { event: "unreachable"; pid: Uid; error?: string }
  | { event: "approved"; round: Round }
  /** `at` : la date de la relance (`relaunchedAt`), qui identifie l'événement ; `by` absent quand elle vient d'une autre machine. */
  | { event: "relaunched"; by?: string; at: string }
  | { event: "closed" | "reopened"; by: string };

/**
 * L'événement d'un round : publication de l'owner, approbation d'un humain, ou revue. Null pour un
 * round de l'auteur d'une revue sans owner (créée depuis l'interface) : personne à prévenir.
 */
export function roundEvent(r: Review, round: Round): ReviewEvent | null {
  const owner = ownerOf(r);
  if (round.role === "author") return owner && round.author.pid === owner.pid ? { event: "publication", round } : null;
  return !round.author.pid && round.verdict === "approve" ? { event: "approved", round } : { event: "review", round };
}

/** Résultat d'un envoi, pour l'affichage. */
export interface DeliveryReport {
  event: NotifyEvent;
  recipient: Notification["recipient"];
  /** Contact utilisé (`owner (url:…)` pour un relais), null si aucun ici. */
  via: string | null;
  /** `sent` ; `failed` ; `remote` : sa clé n'est pas sur cette machine (il est prévenu par lr sync sur la sienne). */
  status: "sent" | "failed" | "remote";
  error: string | null;
  /** Reviewer injoignable : il ne relit plus, et l'owner en est prévenu (rapport suivant). */
  stopped?: true;
}

/** Ce que les participants de chaque revue avaient avant un import : rounds, arrêts et dernière relance. */
export type Marks = Map<Uid, { rounds: Set<Uid>; stopped: Set<Uid>; relaunchedAt: string | null }>;

/** Identifiant d'un événement pour `notified` : jamais deux fois le même au même destinataire. */
function eventId(e: ReviewEvent): string | null {
  if (e.event === "publication" || e.event === "review" || e.event === "approved") return e.round.uid;
  if (e.event === "stopped" || e.event === "unreachable") return `stopped:${e.pid}`;
  if (e.event === "relaunched") return `relaunched:${e.at}`;
  return null;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export class Notifier {
  constructor(
    readonly reviews: Reviews,
    readonly opts: DeliveryOptions = {},
  ) {}

  private get store() {
    return this.reviews.store;
  }

  /** Clé locale de chaque participant de la revue (pid → clé). */
  private localKeys(r: Review): Map<Uid, { key: string; local: LocalKey }> {
    const out = new Map<Uid, { key: string; local: LocalKey }>();
    for (const [key, local] of Object.entries(this.store.readLocal().keys)) if (local.review === r.uid) out.set(local.pid, { key, local });
    return out;
  }

  /** Destinataires d'un événement (§10), sans son auteur. */
  private recipients(r: Review, e: ReviewEvent): Participant[] {
    const owner = ownerOf(r);
    const active = reviewersOf(r).filter((p) => !p.stopped);
    switch (e.event) {
      case "publication":
        return active;
      case "closed":
        return [...(owner ? [owner] : []), ...active];
      case "review":
        return owner && e.round.author.pid !== owner.pid ? [owner] : [];
      default:
        return owner ? [owner] : [];
    }
  }

  /** La phrase de l'événement, sans l'en-tête de la revue. */
  private what(r: Review, e: ReviewEvent): string {
    const pubs = publications(r);
    const nameOf = (pid: Uid) => r.participants.find((p) => p.pid === pid)?.name ?? pid;
    switch (e.event) {
      case "publication": {
        const n = pubs.findIndex((x) => x.uid === e.round.uid) + 1;
        return `${displayName(r, e.round.author)} a publié la publication ${n} (revue ${e.round.scope === "architecture" ? "architecture" : "code"}), à relire`;
      }
      case "review": {
        const who = e.round.author.pid ? displayName(r, e.round.author) : `${e.round.author.name} (humain)`;
        const pub = e.round.publication ? pubs.findIndex((x) => x.uid === e.round.publication) + 1 : 0;
        return `${who} a envoyé sa revue${pub ? ` de la publication ${pub}` : ""} : ${VERDICT_LABEL[e.round.verdict].toLowerCase()}`;
      }
      case "stopped": {
        const approved = r.rounds.some((x) => x.author.pid === e.pid && x.verdict === "approve" && onLastPublication(r, x));
        return `${nameOf(e.pid)} ne relit plus${approved ? "" : ", sans avoir approuvé la dernière publication"}`;
      }
      case "unreachable":
        return `${nameOf(e.pid)} est injoignable${e.error ? ` (${e.error})` : ""} et ne relit plus`;
      case "approved":
        return `${e.round.author.name} (humain) a approuvé la revue`;
      case "relaunched":
        return `${e.by ? `${e.by} (humain)` : "L'humain (sur une autre machine)"} a relancé les revues : les reviewers actuels ne comptent plus, lancez-en de nouveaux`;
      case "closed":
        return `${e.by} a fermé la revue`;
      case "reopened":
        return `${e.by} a rouvert la revue`;
    }
  }

  /** Le contexte de `lr resume` du participant d'une clé (ou l'erreur qui l'empêche). */
  private context(r: Review, p: Participant, key: string, local: LocalKey): string {
    try {
      return buildContext(this.reviews, { key, review: r, participant: p, local } satisfies KeyRef).markdown;
    } catch (e) {
      return `Contexte indisponible ici (${(e as Error).message}) : lancez lr resume --key ${key}.`;
    }
  }

  /** Note le résultat d'un envoi sur une clé, et l'événement comme reçu. */
  /**
   * Réserve un événement pour ses destinataires, sous le verrou et avant tout envoi : ceux qui l'ont
   * déjà (envoyé, ou en cours d'envoi par un autre lr : deux sync en même temps) sont écartés, les
   * autres le notent tout de suite. Au plus une fois, même si l'envoi échoue ensuite. Un destinataire
   * sans clé ici reste (il sera affiché « autre machine »).
   */
  private reserve(wanted: Participant[], keys: Map<Uid, { key: string; local: LocalKey }>, id: string): Participant[] {
    return this.store.updateLocal((d) =>
      wanted.filter((p) => {
        const key = keys.get(p.pid)?.key;
        const k = key ? d.keys[key] : undefined;
        if (!k) return true;
        if ((k.notified ??= []).includes(id)) return false;
        k.notified.push(id);
        return true;
      }),
    );
  }

  private record(key: string, res: DeliveryResult) {
    const now = new Date().toISOString();
    this.store.updateLocal((d) => {
      const k = d.keys[key];
      if (!k) return;
      k.delivery ??= { lastOk: null, lastError: null };
      if (res.ok) {
        k.delivery.lastOk = now;
        k.delivery.lastError = null;
        delete k.delivery.lastErrorAt;
      } else {
        k.delivery.lastError = res.error;
        k.delivery.lastErrorAt = now;
      }
    });
  }

  /**
   * Envoie un événement à ses destinataires, en parallèle, après l'enregistrement. Un reviewer
   * injoignable passe à `stopped.reason = "unreachable"` et l'owner en est prévenu ; un échec vers
   * l'owner est noté dans sa clé (l'interface l'affiche) et le prochain événement réessaie.
   */
  async send(reviewId: number, e: ReviewEvent): Promise<DeliveryReport[]> {
    const r = this.review(reviewId);
    const keys = this.localKeys(r);
    const id = eventId(e);
    const owner = ownerOf(r);
    const wanted = this.recipients(r, e);
    const targets = id ? this.reserve(wanted, keys, id) : wanted;
    const ownerIsTarget = targets.some((p) => p.pid === owner?.pid);
    const head = `LoopReview #${r.id} « ${oneLine(r.title)} »`;
    const what = this.what(r, e);

    const review = { id: r.id, uid: r.uid, title: r.title };
    const who = (p: Participant) => ({ pid: p.pid, role: p.role, name: p.name });
    const relayed = targets.filter((p) => keys.get(p.pid)?.local.notify.kind === "owner");
    const unreachable: { pid: Uid; error: string }[] = [];

    // Contact direct (url, cmd), ou aucun ici.
    const direct = async (p: Participant): Promise<DeliveryReport> => {
      const recipient = who(p);
      const mine = keys.get(p.pid);
      if (!mine) return { event: e.event, recipient, via: null, status: "remote", error: null };
      const n: Notification = {
        event: e.event,
        review,
        recipient,
        message: oneLine(`${head} : ${what}. Reprenez avec : lr resume --key ${mine.key}`),
        context: this.context(r, p, mine.key, mine.local),
      };
      const res = await deliver(mine.local.notify as DirectNotify, n, this.opts);
      this.record(mine.key, res);
      const report: DeliveryReport = { event: e.event, recipient, via: notifyLabel(mine.local.notify), status: res.ok ? "sent" : "failed", error: res.ok ? null : res.error };
      // Reviewer injoignable sur une publication à relire : il ne relit plus, et l'owner en sera prévenu.
      // Un accusé de fermeture raté n'est pas une faute : seul l'échec est noté.
      if (!res.ok && p.role === "reviewer" && e.event === "publication" && this.markUnreachable(r.id, p.pid)) {
        unreachable.push({ pid: p.pid, error: res.error });
        return { ...report, stopped: true };
      }
      return report;
    };

    /*
     * Reviewers en --notify owner : une seule notification à l'owner, avec la clé de chacun, pour ne
     * pas le réveiller plusieurs fois en même temps. Inutile si l'owner reçoit déjà l'événement.
     */
    const relay = async (): Promise<DeliveryReport[]> => {
      if (!relayed.length || ownerIsTarget || !owner) return [];
      const theirs = keys.get(owner.pid);
      if (!theirs) return relayed.map((p) => ({ event: e.event, recipient: who(p), via: "owner", status: "remote", error: null }));
      const reviewers = relayed.map((p) => {
        const key = keys.get(p.pid)!.key;
        return { pid: p.pid, name: p.name, key, command: `lr resume --key ${key}` };
      });
      const list = reviewers.map((x) => `« ${x.name} » : ${x.command}`).join(" ; ");
      const n: Notification = {
        event: e.event,
        review,
        recipient: who(owner),
        message: oneLine(
          `${head} : ${what}. Pour ${reviewers.length > 1 ? "vos reviewers" : "votre reviewer"} en --notify owner, relancez un subagent par reviewer avec sa clé : ${list}`,
        ),
        context: this.context(r, owner, theirs.key, theirs.local),
        relay: { via: "owner", reviewers },
      };
      const res = await deliver(theirs.local.notify as DirectNotify, n, this.opts);
      // Un relais raté est un owner injoignable : les reviewers, eux, n'y sont pour rien.
      this.record(theirs.key, res);
      for (const x of reviewers) this.record(x.key, res);
      const via = `owner (${notifyLabel(theirs.local.notify)})`;
      return relayed.map((p) => ({ event: e.event, recipient: who(p), via, status: res.ok ? "sent" : "failed", error: res.ok ? null : res.error }));
    };

    const reports = (await Promise.all([...targets.filter((p) => !relayed.includes(p)).map(async (p) => [await direct(p)]), relay()])).flat();
    // L'owner apprend chaque reviewer injoignable, l'un après l'autre.
    for (const x of unreachable) reports.push(...(await this.send(r.id, { event: "unreachable", ...x })));
    return reports;
  }

  /** La revue à jour de sa branche ; telle qu'enregistrée si ses commits manquent ici (revue importée). */
  private review(id: number): Review {
    try {
      return this.reviews.get(id);
    } catch {
      return this.store.require(id);
    }
  }

  /** Arrête un reviewer injoignable (un arrêt antérieur reste). Vrai s'il relisait encore. */
  private markUnreachable(reviewId: number, pid: Uid): boolean {
    return this.store.update(reviewId, (r) => {
      const p = r.participants.find((x) => x.pid === pid);
      if (!p || p.stopped) return false;
      p.stopped = { at: new Date().toISOString(), reason: "unreachable" };
      return true;
    });
  }

  /* ---------- lr sync ---------- */

  /** Rounds et arrêts connus de chaque revue, avant un import. */
  marks(): Marks {
    const m: Marks = new Map();
    for (const r of this.store.list()) {
      m.set(r.uid, {
        rounds: new Set(r.rounds.map((x) => x.uid)),
        stopped: new Set(r.participants.filter((p) => p.stopped).map((p) => p.pid)),
        relaunchedAt: r.relaunchedAt ?? null,
      });
    }
    return m;
  }

  /**
   * Après un import : prévient les participants locaux des événements importés (publication de
   * l'owner, revue, arrêt d'un reviewer) qu'ils n'ont pas encore reçus. Plusieurs publications
   * importées d'un coup donnent une seule notification, la dernière ; les autres sont notées reçues.
   */
  async afterImport(before: Marks): Promise<DeliveryReport[]> {
    const jobs: Promise<DeliveryReport[]>[] = [];
    for (const r of this.store.list()) {
      const keys = this.localKeys(r);
      if (!keys.size) continue;
      const known = before.get(r.uid);
      const fresh = r.rounds.filter((x) => !known?.rounds.has(x.uid));
      const owner = ownerOf(r);
      const pubs = fresh.filter((x) => x.role === "author" && owner && x.author.pid === owner.pid);
      const events: ReviewEvent[] = [
        ...fresh.filter((x) => x.role === "reviewer").map((round) => roundEvent(r, round)!),
        ...r.participants
          .filter((p) => p.stopped && p.stopped.reason !== "relaunched" && !known?.stopped.has(p.pid))
          .map((p): ReviewEvent => (p.stopped!.reason === "unreachable" ? { event: "unreachable", pid: p.pid } : { event: "stopped", pid: p.pid })),
      ];
      // Relance importée : l'owner d'ici lance de nouveaux reviewers (une seule fois par relance, via `notified`).
      if (r.state === "open" && r.relaunchedAt && r.relaunchedAt !== known?.relaunchedAt) events.push({ event: "relaunched", at: r.relaunchedAt });
      const last = pubs.at(-1);
      const sent = last && r.state === "open" && last.uid === lastPublication(r)?.uid ? last : null;
      if (sent) events.unshift({ event: "publication", round: sent });
      // Les publications plus anciennes sont dépassées : notées reçues, sans envoi.
      const skipped = pubs.filter((x) => x !== sent).map((x) => x.uid);
      if (skipped.length) {
        this.store.updateLocal((d) => {
          for (const { key } of keys.values()) {
            const k = d.keys[key];
            if (k) k.notified = [...new Set([...(k.notified ?? []), ...skipped])];
          }
        });
      }
      // Les événements d'une même revue partent l'un après l'autre : un même agent n'est pas réveillé deux fois en même temps.
      const id = r.id;
      jobs.push(
        events.reduce<Promise<DeliveryReport[]>>(async (acc, e) => [...(await acc), ...(await this.send(id, e))], Promise.resolve([])),
      );
    }
    // Les participants d'ailleurs sont prévenus sur leur machine.
    return (await Promise.all(jobs)).flat().filter((x) => x.status !== "remote");
  }
}

/** Une ligne par envoi, pour la sortie des commandes. */
export function deliveryLines(reports: DeliveryReport[]): string {
  if (!reports.length) return "";
  const label: Record<NotifyEvent, string> = {
    publication: "publication",
    review: "revue",
    stopped: "arrêt",
    unreachable: "reviewer injoignable",
    approved: "approbation",
    relaunched: "revues relancées",
    closed: "fermeture",
    reopened: "réouverture",
  };
  const lines = reports.map((x) => {
    const who = `${x.recipient.role} « ${x.recipient.name} »`;
    const what =
      x.status === "sent"
        ? `prévenu (${x.via})`
        : x.status === "remote"
          ? "sa clé est sur une autre machine : il sera prévenu par lr sync là-bas"
          : `échec (${x.via}) : ${x.error}` +
            (x.stopped ? ` ; ${x.recipient.name} est injoignable et ne relit plus` : x.recipient.role === "owner" || x.via?.startsWith("owner") ? " ; le prochain événement réessaiera" : "");
    return `  ${label[x.event]} → ${who} : ${what}\n`;
  });
  return `Notifications :\n${lines.join("")}`;
}
