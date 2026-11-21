import {
  lastPublication, limitedPublications, ownerOf, publicationScope, publications, publishedRevision, reviewersOf,
} from "./approval.ts";
import * as g from "./git.ts";
import { ATTENTION_LABEL, formatIssues, parseTarget, type ManifestIssue } from "./manifest.ts";
import { importMedia } from "./media.ts";
import type {
  Actor, Comment, CommentAction, Kind, Manifest, ManifestVersion, Notify, Participant, Review, ReviewSummary, Round, Side, Thread, Verdict,
} from "./model.ts";
import { INPUT_KINDS, VERDICTS } from "./model.ts";
import { resolveKey, saveKey, updateNotify, type KeyRef } from "./keys.ts";
import { ReviewError, type Reviews, type ThreadAnchor } from "./reviews.ts";
import { newUid } from "./sync.ts";

/**
 * Ce que font les agents, identifiés par leur clé : créer la revue (owner), publier (owner :
 * manifeste, réponses, commits ; reviewer : commentaires, réponses, verdict), rejoindre, arrêter,
 * fermer. Chaque envoi est validé en entier avant d'écrire quoi que ce soit.
 */

/** Publication refusée : toutes les erreurs, avec leur chemin JSON. Rien n'est enregistré. */
export class PublishError extends ReviewError {
  constructor(readonly errors: ManifestIssue[]) {
    super(`Publication refusée, rien n'a été enregistré (${errors.length} erreur${errors.length > 1 ? "s" : ""}) :\n${formatIssues(errors)}`, 400);
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v: unknown) => (v === undefined ? "absent" : JSON.stringify(v));
const iso = () => new Date().toISOString();

const CREATE_FIELDS = ["title", "base", "description", "manifest"];
const OWNER_FIELDS = ["manifest", "replies", "message"];
const REVIEWER_FIELDS = ["publication", "verdict", "body", "comments", "replies"];
const CREATE_ONLY = ["title", "base", "description"];
const REVIEWER_ONLY = ["publication", "verdict", "body", "comments"];
const OWNER_ONLY = ["manifest", "message"];

type Form = "create" | "owner" | "reviewer";

/** Erreurs collectées avec leur chemin JSON. */
class Issues {
  readonly list: ManifestIssue[] = [];
  add(path: string, message: string) {
    this.list.push({ path, message });
  }
  /** Champs inconnus, ou réservés à l'autre rôle : l'erreur dit lequel. */
  fields(o: Obj, form: Form) {
    const allowed = form === "create" ? CREATE_FIELDS : form === "owner" ? OWNER_FIELDS : REVIEWER_FIELDS;
    for (const k of Object.keys(o)) {
      if (allowed.includes(k)) continue;
      if (form !== "reviewer" && REVIEWER_ONLY.includes(k)) {
        this.add(k, form === "owner" ? "réservé aux reviewers, cette clé est celle de l'owner" : "réservé aux reviewers (lr start-reviewing)");
      } else if (form === "reviewer" && k === "revision") {
        this.add(k, "remplacé par publication : le numéro de la publication de l'owner que donne votre contexte");
      } else if (form === "reviewer" && (OWNER_ONLY.includes(k) || CREATE_ONLY.includes(k))) {
        this.add(k, "réservé à l'owner, cette clé est celle d'un reviewer");
      } else if (form === "owner" && CREATE_ONLY.includes(k)) {
        this.add(k, "seulement à la création de la revue (lr publish sans --key)");
      } else if (form === "create" && (k === "replies" || k === "message")) {
        this.add(k, "pas à la création : la revue n'existe pas encore ; publiez-le ensuite avec lr publish --key");
      } else this.add(k, `champ inconnu (attendu : ${allowed.join(", ")})`);
    }
  }
  text(o: Obj, key: string, path: string, required: boolean): string | undefined {
    const v = o[key];
    if (v === undefined && !required) return undefined;
    if (typeof v !== "string" || (required && !v.trim())) {
      this.add(path, `texte ${required ? "non vide " : ""}attendu (reçu : ${show(v)})`);
      return undefined;
    }
    return v;
  }
  /** Liste d'objets : renvoie les éléments valides avec leur chemin. */
  objects(o: Obj, key: string): [Obj, string][] {
    const v = o[key];
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      this.add(key, "liste attendue");
      return [];
    }
    const out: [Obj, string][] = [];
    v.forEach((x, i) => (isObj(x) ? out.push([x, `${key}[${i}]`]) : this.add(`${key}[${i}]`, "objet attendu")));
    return out;
  }
  keys(o: Obj, path: string, allowed: string[]) {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) this.add(`${path}.${k}`, `champ inconnu (attendu : ${allowed.join(", ")})`);
  }
  throwIfAny() {
    if (this.list.length) throw new PublishError(this.list);
  }
}

/** Le fichier JSON envoyé à lr publish doit être un objet. */
function payloadObject(payload: unknown): Obj {
  if (!isObj(payload)) throw new PublishError([{ path: "", message: `objet JSON attendu (reçu : ${Array.isArray(payload) ? "une liste" : show(payload)})` }]);
  return payload;
}

/** « T3 », « t3 », « 3 » ou 3 : numéro de fil. */
function threadNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  const m = typeof v === "string" ? /^[Tt]?(\d+)$/.exec(v.trim()) : null;
  return m ? Number(m[1]) : null;
}

const prefixed = (prefix: string, issues: ManifestIssue[]) => issues.map((e) => ({ path: e.path ? `${prefix}.${e.path}` : prefix, message: e.message }));

const actorOf = (p: Participant): Actor => ({ name: p.name, agent: true, pid: p.pid });

/** Une milliseconde d'écart entre les éléments écrits ensemble : l'ordre par date reste celui de l'écriture. */
function stamper() {
  const t0 = Date.now();
  let k = 0;
  return () => new Date(t0 + k++).toISOString();
}

const NAME_MAX = 60;
function checkName(name: string | undefined): string | undefined {
  if (name === undefined) return undefined;
  const n = name.trim();
  if (!n || n.length > NAME_MAX) throw new ReviewError(`--name attend un nom de 1 à ${NAME_MAX} caractères.`);
  return n;
}

interface Reply {
  thread: number;
  action?: CommentAction;
  body: string;
  fixedIn?: string;
}

interface NewThread {
  anchor: ThreadAnchor;
  kind: Kind;
  body: string;
  suggestion?: string;
}

export interface CreateResult {
  review: Review;
  participant: Participant;
  key: string;
  /** Base prise par défaut (branche par défaut du dépôt) : affichée en sortie. */
  baseDefaulted: boolean;
  warnings: ManifestIssue[];
}

export interface OwnerPublishResult {
  role: "owner";
  review: Review;
  round: Round;
  manifest: ManifestVersion | null;
  replies: number;
  /** Branche rattachée par --branch. */
  linked: string | null;
  warnings: ManifestIssue[];
}

export interface ReviewerPublishResult {
  role: "reviewer";
  review: Review;
  round: Round;
  threads: Thread[];
  replies: number;
}

export class Agents {
  constructor(readonly reviews: Reviews) {}

  private get store() {
    return this.reviews.store;
  }

  private get root() {
    return this.reviews.root;
  }

  /** La revue (à jour de la branche) et le participant d'une clé. */
  key(key: string | undefined): KeyRef {
    const k = resolveKey(this.store, key);
    const review = this.reviews.get(k.reviewId);
    return { key: k.key, review, participant: review.participants.find((p) => p.pid === k.participant.pid)!, local: k.local };
  }

  /* ---------- création ---------- */

  /** lr publish sans clé : crée la revue de la branche courante, son owner et sa première publication. */
  create(input: { payload: unknown; baseDir: string; notify: Notify; name?: string }): CreateResult {
    const name = checkName(input.name) ?? "owner";
    const o = payloadObject(input.payload);
    const issues = new Issues();
    issues.fields(o, "create");
    const title = issues.text(o, "title", "title", true);
    const description = issues.text(o, "description", "description", false) ?? "";
    const baseGiven = issues.text(o, "base", "base", false)?.trim();
    if (o.manifest === undefined) issues.add("manifest", "requis : le manifeste de la revue (au moins version et review)");

    const head = g.currentBranch(this.root);
    if (!head) throw new ReviewError("HEAD est détaché : placez-vous sur la branche à relire (git switch <branche>), puis relancez lr publish.");
    const base = baseGiven || g.defaultBase(this.root);
    const baseSha = base ? g.revParse(this.root, base) : null;
    if (!base) issues.add("base", "impossible de deviner la branche par défaut du dépôt : précisez base");
    else if (!baseSha) issues.add("base", `référence inconnue : ${base}`);
    else if (base === head) {
      throw new ReviewError(`Vous êtes sur ${head}, qui est la base : créez la branche de votre travail (git switch -c <branche>), puis relancez lr publish.`);
    }
    const existing = this.reviews.list().find((r) => r.state === "open" && r.head === head);
    if (existing) {
      throw new ReviewError(
        ownerOf(existing)
          ? `Une revue est déjà ouverte sur ${head} : #${existing.id} (uid ${existing.uid}). Utilisez la clé de son owner : lr publish --key <clé> --file …`
          : `Une revue est déjà ouverte sur ${head} : #${existing.id} (uid ${existing.uid}), créée depuis l'interface, sans owner. Fermez-la dans l'interface, puis relancez lr publish.`,
        409,
      );
    }
    const headSha = g.revParse(this.root, head)!;
    let manifest: Manifest | null = null;
    let warnings: ManifestIssue[] = [];
    if (o.manifest !== undefined) {
      // Pas encore de dossier de médias : aucun identifiant de média n'est déjà enregistré (les numéros commencent à 1).
      const res = this.reviews.checkManifest(headSha, o.manifest, input.baseDir, this.store.mediaDir(0));
      warnings = prefixed("manifest", res.warnings);
      issues.list.push(...prefixed("manifest", res.errors));
      manifest = res.manifest;
      if (manifest && baseSha) this.checkCodeHasCommits(manifest, baseSha, headSha, base!, issues);
    }
    issues.throwIfAny();

    const now = iso();
    const participant: Participant = { pid: newUid(), role: "owner", name, agent: true, joinedAt: now };
    const actor = actorOf(participant);
    const review = this.reviews.create({ base: base!, head, title: title!.trim(), description: description.trim(), author: actor }, (r) => {
      r.participants.push(participant);
      const data = importMedia(manifest!, input.baseDir, this.store.mediaDir(r.id));
      r.manifests.push({ n: 1, uid: newUid(), revision: 1, at: now, author: actor, data });
      r.rounds.push({
        id: r.nextId++,
        uid: newUid(),
        author: actor,
        role: "author",
        verdict: "comment",
        body: "",
        at: now,
        revision: 1,
        threadIds: [],
        commentRefs: [],
        ...(publicationScope(r) ? { scope: publicationScope(r)! } : {}),
      });
    });
    const key = saveKey(this.store, review.uid, participant.pid, input.notify);
    return { review, participant, key, baseDefaulted: !baseGiven, warnings };
  }

  /** `review: "code"` : la branche doit avoir au moins un commit par rapport à la base. */
  private checkCodeHasCommits(m: Manifest, baseSha: string, headSha: string, base: string, issues: Issues) {
    if (m.review !== "code") return;
    const mb = g.mergeBase(this.root, baseSha, headSha);
    if (!g.countCommits(this.root, mb, headSha)) {
      issues.add("manifest.review", `"code" alors que la branche n'a aucun commit par rapport à ${base} : publiez une revue "architecture" tant que le code n'est pas prêt`);
    }
  }

  /* ---------- publication avec une clé ---------- */

  publish(ref: KeyRef, payload: unknown, baseDir: string, opts: { branch?: string } = {}): OwnerPublishResult | ReviewerPublishResult {
    return ref.participant.role === "owner" ? this.publishOwner(ref, payload, baseDir, opts) : this.publishReviewer(ref, payload, opts);
  }

  private publishOwner(ref: KeyRef, payload: unknown, baseDir: string, opts: { branch?: string }): OwnerPublishResult {
    let r = ref.review;
    if (r.state !== "open") throw new ReviewError(`La revue #${r.id} est fermée : rouvrez-la (lr close --key <clé> --undo) avant de publier.`, 409);
    const current = g.currentBranch(this.root);
    let branch = r.head;
    if (opts.branch !== undefined) {
      const b = opts.branch.trim();
      if (b !== current) {
        throw new ReviewError(`--branch ${b} : vous êtes sur ${current ?? "un HEAD détaché"}. Placez-vous sur la branche à rattacher (git switch ${b}), puis relancez.`);
      }
      if (b === r.base) throw new ReviewError(`--branch ${b} est la base de la revue : rattachez la branche de votre travail.`);
      const other = this.reviews.list().find((x) => x.id !== r.id && x.state === "open" && x.head === b);
      if (other) throw new ReviewError(`${b} est déjà suivie par la revue #${other.id} (uid ${other.uid}).`, 409);
      branch = b;
    } else if (current !== r.head) {
      throw new ReviewError(
        current
          ? `La revue suit ${r.head}, vous êtes sur ${current} : relancez avec --branch ${current} pour la rattacher.`
          : `HEAD est détaché : placez-vous sur la branche de la revue (git switch ${r.head}), puis relancez.`,
      );
    }
    const headSha = g.revParse(this.root, branch);
    if (!headSha) throw new ReviewError(`Branche introuvable : ${branch}`, 404);

    const pubs = publications(r);
    const summary = this.reviews.summary(r);
    if (limitedPublications(r) >= r.maxRounds && !summary.readyForPr) {
      throw new ReviewError(`Limite de ${r.maxRounds} publications atteinte : l'humain doit trancher dans l'interface (lr serve).`, 409);
    }

    const o = payloadObject(payload);
    const issues = new Issues();
    issues.fields(o, "owner");
    const message = issues.text(o, "message", "message", false)?.trim() ?? "";
    let manifest: Manifest | null = null;
    let warnings: ManifestIssue[] = [];
    if (o.manifest !== undefined) {
      const res = this.reviews.checkManifest(headSha, o.manifest, baseDir, this.store.mediaDir(r.id));
      warnings = prefixed("manifest", res.warnings);
      issues.list.push(...prefixed("manifest", res.errors));
      manifest = res.manifest;
      const baseSha = g.revParse(this.root, r.base);
      if (manifest && baseSha) this.checkCodeHasCommits(manifest, baseSha, headSha, r.base, issues);
    }
    const replies = this.ownerReplies(r, o, headSha, issues);
    issues.throwIfAny();

    const publishedHead = r.revisions.find((x) => x.n === publishedRevision(r))!.head;
    // Branche locale en retard sur la tête publiée (pas encore mise à jour, ou reset en arrière) :
    // publier ferait reculer la revue sur du code déjà dépassé.
    if (headSha !== publishedHead && g.hasCommit(this.root, publishedHead) && g.isAncestor(this.root, headSha, publishedHead)) {
      throw new ReviewError(
        `La branche locale ${branch} (${headSha.slice(0, 8)}) est en retard sur la tête publiée (${publishedHead.slice(0, 8)}) : ` +
          `publier maintenant ferait reculer la revue. ${behindAdvice(publishedHead)}`,
        409,
      );
    }
    if (!manifest && !replies.length && publishedHead === headSha && branch === r.head) {
      const last = lastPublication(r);
      throw new ReviewError(
        `Rien à publier : ni manifeste, ni réponse, ni commit depuis la publication ${pubs.length}` +
          `${last ? ` (révision ${last.revision}, ${publishedHead.slice(0, 8)})` : ""}.`,
        409,
      );
    }

    let linked: string | null = null;
    if (branch !== r.head) {
      r = this.reviews.link(r.id, branch);
      linked = branch;
    }
    // La tête publiée est celle de la branche, même revenue en arrière (reset, rebase).
    r = this.reviews.recordHead(r.id, headSha);
    const rev = r.revisions[r.revisions.length - 1]!;
    const data = manifest ? importMedia(manifest, baseDir, this.store.mediaDir(r.id)) : null;
    const actor = actorOf(ref.participant);
    const res = this.store.update(r.id, (rr) => {
      if (rr.state !== "open") throw new ReviewError(`La revue #${rr.id} est fermée.`, 409);
      const stamp = stamper();
      let version: ManifestVersion | null = null;
      if (data) {
        version = { n: rr.manifests.length + 1, uid: newUid(), revision: rev.n, at: stamp(), author: actor, data };
        rr.manifests.push(version);
      }
      const commentRefs = this.applyReplies(rr, actor, replies, stamp);
      const scope = publicationScope(rr);
      const round: Round = {
        id: rr.nextId++,
        uid: newUid(),
        author: actor,
        role: "author",
        verdict: "comment",
        body: message,
        at: stamp(),
        revision: rev.n,
        threadIds: [],
        commentRefs,
        ...(scope ? { scope } : {}),
      };
      rr.rounds.push(round);
      return { round, version };
    });
    return { role: "owner", review: this.reviews.get(r.id), round: res.round, manifest: res.version, replies: replies.length, linked, warnings };
  }

  /** Réponses de l'owner : `fixed` (avec `commit`), `dispute`, ou simple réponse. */
  private ownerReplies(r: Review, o: Obj, headSha: string, issues: Issues): Reply[] {
    const out: Reply[] = [];
    const seen = new Set<number>();
    for (const [x, p] of issues.objects(o, "replies")) {
      issues.keys(x, p, ["thread", "action", "commit", "body"]);
      const tid = this.threadRef(r, x.thread, `${p}.thread`, seen, issues);
      const action = x.action;
      if (action !== undefined && action !== "fixed" && action !== "dispute") {
        issues.add(
          `${p}.action`,
          action === "resolve" || action === "reopen"
            ? `${action} est réservé aux reviewers ; l'owner répond par fixed, dispute ou une simple réponse`
            : `valeur attendue : fixed, dispute, ou absent pour une simple réponse (reçu : ${show(action)})`,
        );
      }
      const body = issues.text(x, "body", `${p}.body`, action !== "fixed")?.trim() ?? "";
      let fixedIn: string | undefined;
      if (x.commit !== undefined) {
        if (action !== "fixed") issues.add(`${p}.commit`, "seulement avec action: \"fixed\"");
        else if (typeof x.commit !== "string" || !x.commit.trim()) issues.add(`${p}.commit`, `sha de commit attendu (reçu : ${show(x.commit)})`);
        else {
          const sha = g.revParse(this.root, x.commit.trim());
          if (!sha) issues.add(`${p}.commit`, `commit inconnu : ${x.commit}`);
          else if (!g.isAncestor(this.root, sha, headSha)) issues.add(`${p}.commit`, `${x.commit} n'est pas sur la branche publiée`);
          else fixedIn = sha;
        }
      } else if (action === "fixed") fixedIn = headSha;
      if (tid !== null) out.push({ thread: tid, body, ...(action === "fixed" || action === "dispute" ? { action } : {}), ...(fixedIn ? { fixedIn } : {}) });
    }
    return out;
  }

  /** Un fil publié de la revue, cité une seule fois dans `replies`. */
  private threadRef(r: Review, v: unknown, path: string, seen: Set<number>, issues: Issues): number | null {
    const n = threadNumber(v);
    if (n === null) {
      issues.add(path, `numéro de fil attendu, par exemple "T3" (reçu : ${show(v)})`);
      return null;
    }
    const t = r.threads.find((x) => x.id === n && !x.draft);
    if (!t) {
      issues.add(path, `fil T${n} introuvable dans la revue #${r.id}`);
      return null;
    }
    if (seen.has(n)) {
      issues.add(path, `T${n} est déjà cité : une seule réponse par fil et par publication`);
      return null;
    }
    seen.add(n);
    return n;
  }

  /** Ajoute les réponses (publiées tout de suite) et change le statut des fils. */
  private applyReplies(rr: Review, actor: Actor, replies: Reply[], stamp: () => string): [number, number][] {
    const refs: [number, number][] = [];
    for (const rep of replies) {
      const t = rr.threads.find((x) => x.id === rep.thread);
      if (!t) throw new ReviewError(`Fil T${rep.thread} introuvable.`, 404);
      const c: Comment = {
        id: rr.nextId++,
        uid: newUid(),
        author: actor,
        body: rep.body,
        at: stamp(),
        draft: false,
        ...(rep.action ? { action: rep.action } : {}),
        ...(rep.fixedIn ? { fixedIn: rep.fixedIn } : {}),
      };
      // Les brouillons de l'humain restent après les commentaires publiés.
      const firstDraft = t.comments.findIndex((x, i) => i > 0 && x.draft);
      if (firstDraft < 0) t.comments.push(c);
      else t.comments.splice(firstDraft, 0, c);
      if (rep.action) t.status = STATUS_AFTER[rep.action];
      refs.push([t.id, c.id]);
    }
    return refs;
  }

  private publishReviewer(ref: KeyRef, payload: unknown, opts: { branch?: string }): ReviewerPublishResult {
    const r = ref.review;
    const p = ref.participant;
    if (p.stopped) throw new ReviewError(`Vous ne relisez plus cette revue (${STOP_LABEL[p.stopped.reason]}) : votre clé n'accepte plus que lr resume.`, 409);
    if (r.state !== "open") throw new ReviewError(`La revue #${r.id} est fermée : rien à envoyer.`, 409);
    if (opts.branch !== undefined) throw new ReviewError("--branch est réservé à l'owner.");
    const o = payloadObject(payload);
    const issues = new Issues();
    issues.fields(o, "reviewer");

    // La publication relue fixe tout : la révision des lignes, le manifeste des cibles, la portée du verdict.
    const pubs = publications(r);
    let pub: Round | null = null;
    const n = o.publication;
    if (n === undefined) issues.add("publication", "requis : le numéro de la publication de l'owner que vous avez relue (celui de votre contexte)");
    else if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > pubs.length) {
      issues.add("publication", `publication ${show(n)} inconnue (publications de l'owner : 1 à ${pubs.length}) : prenez celle de votre contexte (lr resume)`);
    } else pub = pubs[(n as number) - 1]!;
    if (o.verdict === undefined) issues.add("verdict", `requis : ${VERDICTS.join(", ")}`);
    else if (!VERDICTS.includes(o.verdict as Verdict)) issues.add("verdict", `valeur attendue : ${VERDICTS.join(", ")} (reçu : ${show(o.verdict)})`);
    // Une approbation ne vaut que pour ce que le reviewer a lu : elle doit porter sur la dernière publication.
    else if (pub && o.verdict === "approve" && n !== pubs.length) {
      issues.add("publication", `publication ${n} périmée : la dernière est ${pubs.length}, relisez avec lr resume`);
    }
    const body = issues.text(o, "body", "body", false)?.trim() ?? "";
    const revision = pub?.revision ?? null;
    const threads = this.reviewerComments(r, o, revision, pub ? manifestOfPublication(r, pub) : null, issues);
    const replies = this.reviewerReplies(r, p, o, issues);
    if (pub && VERDICTS.includes(o.verdict as Verdict)) {
      // Ce que l'envoi contient, valide ou non : une erreur d'ancrage ne doit pas ajouter « revue vide ».
      const sent = (k: string) => (Array.isArray(o[k]) ? (o[k] as unknown[]) : []);
      const input = { newFix: sent("comments").some((c) => isObj(c) && c.kind === "fix"), empty: !sent("comments").length && !sent("replies").length };
      this.checkLoop(r, p, o.verdict as Verdict, n === pubs.length, input, replies, issues);
    }
    issues.throwIfAny();

    const actor = actorOf(p);
    const scope = pub!.scope;
    const res = this.store.update(r.id, (rr) => {
      if (rr.state !== "open") throw new ReviewError(`La revue #${rr.id} est fermée.`, 409);
      if (rr.participants.find((x) => x.pid === p.pid)?.stopped) throw new ReviewError("Vous ne relisez plus cette revue.", 409);
      const stamp = stamper();
      const created: Thread[] = [];
      for (const nt of threads) {
        const at = stamp();
        const t: Thread = {
          id: rr.threads.reduce((m, x) => Math.max(m, x.id), 0) + 1,
          uid: newUid(),
          ...nt.anchor,
          kind: nt.kind,
          status: "open",
          draft: false,
          author: actor,
          comments: [
            { id: rr.nextId++, uid: newUid(), author: actor, body: nt.body, at, draft: false, ...(nt.suggestion !== undefined ? { suggestion: nt.suggestion } : {}) },
          ],
          createdAt: at,
        };
        rr.threads.push(t);
        created.push(t);
      }
      const commentRefs = this.applyReplies(rr, actor, replies, stamp);
      const round: Round = {
        id: rr.nextId++,
        uid: newUid(),
        author: actor,
        role: "reviewer",
        verdict: o.verdict as Verdict,
        body,
        at: stamp(),
        revision: revision!,
        publication: pub!.uid,
        threadIds: created.map((t) => t.id),
        commentRefs,
        ...(scope ? { scope } : {}),
      };
      rr.rounds.push(round);
      return { round, created };
    });
    return { role: "reviewer", review: this.reviews.get(r.id), round: res.round, threads: res.created, replies: replies.length };
  }

  /**
   * Une revue de la dernière publication doit faire avancer la boucle, sinon owner et reviewer
   * s'attendent l'un l'autre :
   * - chacun des fils du reviewer qui attend sa réaction (l'owner l'a marqué corrigé, ou y a répondu
   *   en dernier) reçoit `resolve`, `reopen` ou une réponse ;
   * - `approve` ne laisse aucun de ses fils bloquants non résolu ;
   * - `changes` laisse au moins un fil bloquant à traiter par l'owner : un nouveau `fix`, un fil
   *   rouvert, ou un `fix` ouvert qui n'attend pas le reviewer (ou auquel il répond dans cet envoi) ;
   * - `comment` contient au moins un commentaire ou une réponse.
   * Sur une publication antérieure (contexte périmé), seule la règle de `changes` s'applique.
   */
  private checkLoop(
    r: Review,
    me: Participant,
    verdict: Verdict,
    last: boolean,
    input: { newFix: boolean; empty: boolean },
    replies: Reply[],
    issues: Issues,
  ) {
    const ownerPid = ownerOf(r)?.pid;
    const replied = new Map(replies.map((x) => [x.thread, x]));
    const mine = r.threads.filter((t) => !t.draft && t.author.pid === me.pid && t.status !== "resolved");
    const answered = (t: Thread) => t.comments.filter((c) => !c.draft).at(-1)?.author.pid === ownerPid;
    for (const t of last ? mine : []) {
      if (replied.has(t.id)) continue;
      if (t.status === "fixed") issues.add("replies", `T${t.id} : l'owner l'a marqué corrigé, répondez-y : resolve, reopen ou une réponse`);
      else if (answered(t)) issues.add("replies", `T${t.id} : l'owner y a répondu, répondez-y : resolve, reopen ou une réponse`);
    }
    // Statut de chacun de ses fils `fix` après cette revue.
    const after = (t: Thread) => {
      const a = replied.get(t.id)?.action;
      return a === "resolve" ? "resolved" : a === "reopen" ? "open" : t.status;
    };
    const fixes = mine.filter((t) => t.kind === "fix");
    if (verdict === "approve" && last) {
      const left = fixes.filter((t) => after(t) === "open" || after(t) === "fixed");
      if (left.length) {
        issues.add(
          "verdict",
          `approve laisse ${left.map((t) => `T${t.id}`).join(", ")} bloquant${left.length > 1 ? "s" : ""} : resolve s'il convient, sinon changes avec reopen`,
        );
      }
    } else if (verdict === "changes") {
      const blocking =
        input.newFix ||
        fixes.some((t) => replied.get(t.id)?.action === "reopen" || (after(t) === "open" && (!answered(t) || replied.has(t.id))));
      if (!blocking) issues.add("verdict", "changes demande au moins un commentaire `fix` (ou un fil `fix` rouvert) ; sinon utilisez comment");
    } else if (verdict === "comment" && last && input.empty) {
      issues.add("verdict", "revue vide : approve, ou changes avec un commentaire fix, ou comment avec au moins un commentaire");
    }
  }

  /** Nouveaux fils du reviewer, ancrés sur la révision publiée qu'il a relue (reportés ensuite comme tout fil). */
  private reviewerComments(r: Review, o: Obj, revision: number | null, manifest: ManifestVersion | null, issues: Issues): NewThread[] {
    const out: NewThread[] = [];
    for (const [c, p] of issues.objects(o, "comments")) {
      issues.keys(c, p, ["path", "line", "endLine", "side", "target", "kind", "body", "suggestion"]);
      const before = issues.list.length;
      const kind = c.kind as Kind;
      if (c.kind === undefined) issues.add(`${p}.kind`, `requis : ${INPUT_KINDS.join(", ")}`);
      else if (!INPUT_KINDS.includes(kind)) issues.add(`${p}.kind`, `valeur attendue : ${INPUT_KINDS.join(", ")} (reçu : ${show(c.kind)})`);
      const suggestion = issues.text(c, "suggestion", `${p}.suggestion`, false);
      const body = issues.text(c, "body", `${p}.body`, suggestion === undefined)?.trim() ?? "";
      let input: { target?: ReturnType<typeof parseTarget>; path?: string; start?: number; end?: number; side?: Side } | null = null;
      if (c.target !== undefined) {
        for (const k of ["path", "line", "endLine", "side", "suggestion"]) if (c[k] !== undefined) issues.add(`${p}.${k}`, "sans objet pour un commentaire sur le manifeste (target)");
        const target = typeof c.target === "string" ? parseTarget(c.target) : null;
        if (!target) issues.add(`${p}.target`, `cible attendue : @summary, @attention:<i>, @media:<id>, @component:<id> ou @node:<schéma>/<nœud> (reçu : ${show(c.target)})`);
        else input = { target };
      } else {
        const path = issues.text(c, "path", `${p}.path`, true);
        const line = c.line;
        const end = c.endLine ?? line;
        if (!Number.isInteger(line) || (line as number) < 1) issues.add(`${p}.line`, `numéro de ligne attendu, à partir de 1 (reçu : ${show(line)})`);
        else if (!Number.isInteger(end) || (end as number) < (line as number)) issues.add(`${p}.endLine`, `numéro de ligne attendu, au moins line (reçu : ${show(c.endLine)})`);
        if (c.side !== undefined && c.side !== "new" && c.side !== "old") issues.add(`${p}.side`, `valeur attendue : new ou old (reçu : ${show(c.side)})`);
        if (c.path === undefined && c.line === undefined) issues.add(p, "path et line (code) ou target (manifeste) requis");
        if (path) input = { path, start: line as number, end: end as number, side: (c.side as Side) ?? "new" };
      }
      // L'ancrage (fichier, lignes, cible) ne se vérifie qu'une fois la forme correcte et la révision connue.
      if (issues.list.length !== before || !input || revision === null) continue;
      try {
        const anchor = input.target
          ? this.reviews.targetAnchor(r, { target: input.target, body }, manifest, revision)
          : this.reviews.lineAnchor(r, { path: input.path, start: input.start, end: input.end, side: input.side, revision, body });
        out.push({ anchor, kind, body, ...(suggestion !== undefined ? { suggestion } : {}) });
      } catch (e) {
        if (!(e instanceof ReviewError)) throw e;
        issues.add(p, e.message.replace(/\.$/, ""));
      }
    }
    return out;
  }

  /**
   * Réponses du reviewer : `resolve`, `reopen` (avec la raison), ou simple réponse. Il ne résout ou
   * ne rouvre que ses propres fils ; il répond à tous. (L'humain, dans l'interface, résout tout.)
   */
  private reviewerReplies(r: Review, me: Participant, o: Obj, issues: Issues): Reply[] {
    const out: Reply[] = [];
    const seen = new Set<number>();
    for (const [x, p] of issues.objects(o, "replies")) {
      issues.keys(x, p, ["thread", "action", "body"]);
      const tid = this.threadRef(r, x.thread, `${p}.thread`, seen, issues);
      const action = x.action;
      if (action !== undefined && action !== "resolve" && action !== "reopen") {
        issues.add(
          `${p}.action`,
          action === "fixed" || action === "dispute"
            ? `${action} est réservé à l'owner ; un reviewer répond par resolve, reopen ou une simple réponse`
            : `valeur attendue : resolve, reopen, ou absent pour une simple réponse (reçu : ${show(action)})`,
        );
      }
      if (tid !== null && (action === "resolve" || action === "reopen")) {
        const t = r.threads.find((y) => y.id === tid)!;
        if (t.author.pid !== me.pid) {
          issues.add(`${p}.action`, `T${tid} a été ouvert par ${t.author.name}, pas par vous : seul son auteur le résout ou le rouvre (une simple réponse reste possible)`);
        }
      }
      const body = issues.text(x, "body", `${p}.body`, action !== "resolve")?.trim() ?? "";
      if (tid !== null) out.push({ thread: tid, body, ...(action === "resolve" || action === "reopen" ? { action } : {}) });
    }
    return out;
  }

  /* ---------- participants ---------- */

  /** lr start-reviewing : un nouveau reviewer rejoint la revue et reçoit sa clé. */
  startReviewing(ref: string, notify: Notify, name?: string): KeyRef {
    const wanted = checkName(name);
    const r0 = this.reviews.get(this.reviews.resolveId(ref));
    if (r0.state !== "open") throw new ReviewError(`La revue #${r0.id} est fermée : rien à relire.`, 409);
    if (!ownerOf(r0)) {
      throw new ReviewError(`La revue #${r0.id} n'a pas d'owner (créée depuis l'interface) : aucune publication à relire. L'owner crée sa revue avec lr publish.`, 409);
    }
    const pid = newUid();
    this.store.update(r0.id, (r) => {
      const taken = new Set(r.participants.map((x) => x.name.toLowerCase()));
      let n = wanted;
      if (n && taken.has(n.toLowerCase())) throw new ReviewError(`Le nom « ${n} » est déjà pris dans cette revue : choisissez-en un autre (--name).`, 409);
      for (let i = reviewersOf(r).length + 1; !n; i++) if (!taken.has(`reviewer ${i}`)) n = `reviewer ${i}`;
      // La relance connue ici à l'arrivée : ce reviewer n'est pas concerné par elle (voir beforeRelaunch).
      r.participants.push({ pid, role: "reviewer", name: n, agent: true, joinedAt: iso(), ...(r.relaunchedAt ? { knownRelaunch: r.relaunchedAt } : {}) });
    });
    const key = saveKey(this.store, r0.uid, pid, notify);
    return this.key(key);
  }

  /** lr resume : relit la clé ; un nouveau contact remplace l'ancien. */
  resume(key: string | undefined, notify?: Notify): KeyRef {
    const ref = this.key(key);
    if (!notify) return ref;
    updateNotify(this.store, ref.key, notify);
    return this.key(ref.key);
  }

  /** lr stop-reviewing : le reviewer ne relit plus. Ce n'est pas une approbation. */
  stopReviewing(ref: KeyRef): KeyRef {
    if (ref.participant.role !== "reviewer") throw new ReviewError("stop-reviewing est réservé aux reviewers : l'owner abandonne la revue avec lr close --key <clé>.", 403);
    if (ref.participant.stopped) throw new ReviewError(`Vous ne relisez déjà plus cette revue (${STOP_LABEL[ref.participant.stopped.reason]}).`, 409);
    this.store.update(ref.review.id, (r) => {
      const p = r.participants.find((x) => x.pid === ref.participant.pid)!;
      p.stopped ??= { at: iso(), reason: "stopped" };
    });
    return this.key(ref.key);
  }

  /** lr close : l'owner abandonne la revue, ou la rouvre (--undo). */
  close(ref: KeyRef, undo: boolean): Review {
    if (ref.participant.role !== "owner") throw new ReviewError("close est réservé à l'owner : un reviewer qui ne relit plus utilise lr stop-reviewing.", 403);
    const want = undo ? "open" : "closed";
    if (ref.review.state === want) throw new ReviewError(`La revue #${ref.review.id} est déjà ${undo ? "ouverte" : "fermée"}.`, 409);
    return this.reviews.setState(ref.review.id, want);
  }
}

/**
 * Que faire d'une branche locale en retard sur la tête publiée : la rattraper (le commit publié est
 * ici, `git merge --ff-only` marche même sans remote), ou annuler un commit publié sans réécrire
 * l'historique (`git revert`), puis publier.
 */
export function behindAdvice(publishedHead: string): string {
  return (
    `Pour rattraper la tête publiée : git merge --ff-only ${publishedHead}. ` +
    "Pour annuler un commit publié : rattrapez-la, puis git revert <sha du commit> et lr publish " +
    "(sans réécrire l'historique). git pull convient aussi si la branche suit un remote à jour."
  );
}

/** Le manifeste en vigueur à une publication : la dernière version enregistrée avec elle ou avant. */
export function manifestOfPublication(r: Review, pub: Round): ManifestVersion | null {
  return r.manifests.filter((m) => m.at <= pub.at).at(-1) ?? null;
}

const STATUS_AFTER = { fixed: "fixed", dispute: "disputed", resolve: "resolved", reopen: "open" } as const;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Corps de la pull request GitHub : description, résumé et points d'attention du manifeste, bilan de la revue. */
export function prBody(r: Review, s: ReviewSummary): string {
  const m = r.manifests.at(-1)?.data;
  const parts: string[] = [];
  if (r.description) parts.push(r.description);
  if (m?.summary?.trim()) parts.push(m.summary.trim());
  if (m?.attention?.length) {
    const items = m.attention.map(
      (a) => `- **${cap(ATTENTION_LABEL[a.level])}** : ${a.text.trim()}${a.refs?.length ? ` (${a.refs.map((x) => `\`${x}\``).join(", ")})` : ""}`,
    );
    parts.push(`### Points d'attention\n\n${items.join("\n")}`);
  }
  const n = s.round;
  const resolved = s.counts.resolved;
  parts.push(
    `---\nRelu localement avec LoopReview : ${n} publication${n > 1 ? "s" : ""}, ${resolved} fil${resolved > 1 ? "s" : ""} résolu${resolved > 1 ? "s" : ""}` +
      (s.approvedBy.length ? `, approuvé par ${s.approvedBy.join(", ")}.` : "."),
  );
  return parts.join("\n\n");
}
export const STOP_LABEL = { stopped: "arrêt demandé", unreachable: "injoignable", relaunched: "revues relancées par l'humain" } as const;
