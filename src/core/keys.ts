import type { LocalKey, Notify, Participant, ParticipantRole, Review, Uid } from "./model.ts";
import { ReviewError } from "./reviews.ts";
import type { Store } from "./store.ts";
import { newUid } from "./sync.ts";

/**
 * Clés des participants : `<uid de la revue>.<pid>.<secret>`. La clé désigne la revue et le
 * participant ; elle vit dans .git/loopreview/local.json, jamais dans la revue ni dans le snapshot.
 * Ce n'est pas un secret de sécurité : c'est un identifiant que `lr` donne et que l'agent ne peut
 * ni inventer ni confondre avec celui d'un autre.
 */

export const KEY = /^([a-z2-7]{10})\.([a-z2-7]{10})\.([a-z2-7]{10})$/;

export const newKey = (review: Uid, pid: Uid) => `${review}.${pid}.${newUid()}`;

const NOTIFY_FORMS = "url:<https://…>, cmd:<commande>";

/**
 * Lit un contact `--notify` (ou LR_NOTIFY). `owner` n'est permis qu'aux reviewers : l'owner doit
 * pouvoir être joint directement, sinon personne ne relance la boucle.
 */
export function parseNotify(raw: string | undefined, role: ParticipantRole): Notify {
  const forms = role === "reviewer" ? `${NOTIFY_FORMS} ou owner (subagent éphémère : l'owner le relance)` : NOTIFY_FORMS;
  const s = raw?.trim();
  if (!s) throw new ReviewError(`--notify est requis (ou la variable LR_NOTIFY) : ${forms}.`);
  if (s === "owner") {
    if (role !== "reviewer") throw new ReviewError("--notify owner est réservé aux reviewers : l'owner doit pouvoir être prévenu directement (url:… ou cmd:…).");
    return { kind: "owner" };
  }
  if (s.startsWith("url:")) {
    const url = s.slice(4).trim();
    let u: URL | null = null;
    try {
      u = new URL(url);
    } catch {}
    if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) throw new ReviewError(`--notify url: attend une adresse http(s) (reçu : ${url || "rien"}).`);
    return { kind: "url", url: u.toString() };
  }
  if (s.startsWith("cmd:")) {
    const command = s.slice(4).trim();
    if (!command) throw new ReviewError("--notify cmd: attend une commande (marqueurs {message} et {file}).");
    const refused = quotedMarker(command);
    if (refused) throw new ReviewError(`--notify : ${refused}`);
    return { kind: "cmd", command };
  }
  if (s === "none") throw new ReviewError(`--notify none n'existe pas : un participant injoignable bloque la boucle sans que personne le sache. Attendu : ${forms}.`);
  throw new ReviewError(`Contact --notify invalide : ${s} (attendu : ${forms}).`);
}

/**
 * Un marqueur `{message}` ou `{file}` placé dans une chaîne citée de la commande (`"Note: {message}"`,
 * `'{file}'`) : la citation de lr s'y retrouverait imbriquée et le texte de la notification (titre de
 * la revue, noms) pourrait lancer des commandes. Renvoie l'erreur à afficher, ou null.
 *
 * Deux lectures, et le refus si l'une voit le marqueur cité : celle de sh (apostrophes littérales,
 * `\` échappe hors apostrophes) et celle de cmd.exe (seuls les guillemets comptent, sans échappement ;
 * les apostrophes y sont aussi refusées par prudence).
 */
export function quotedMarker(command: string): string | null {
  const markers = /\{(?:message|file)\}/y;
  const inside = (shell: "sh" | "cmd"): string | null => {
    let q: '"' | "'" | null = null;
    for (let i = 0; i < command.length; i++) {
      const c = command[i]!;
      markers.lastIndex = i;
      const m = markers.exec(command);
      if (m && q) return m[0];
      if (shell === "sh" && c === "\\" && q !== "'") {
        i++;
        continue;
      }
      if (c === '"' || c === "'") {
        if (!q) q = c;
        else if (q === c) q = null;
      }
    }
    return null;
  };
  const m = inside("sh") ?? inside("cmd");
  if (!m) return null;
  return (
    `${m} est dans une chaîne entre guillemets de la commande (${command.slice(0, 120)}) : lr le cite lui-même. ` +
    `Mettez le marqueur nu, hors de tout guillemet, par exemple cmd:notify-send LoopReview ${m}`
  );
}

export const notifyLabel = (n: Notify) => (n.kind === "url" ? `url:${n.url}` : n.kind === "cmd" ? `cmd:${n.command}` : "owner");

/** Ce qu'une clé désigne ici : la revue, le participant et son contact. */
export interface KeyRef {
  key: string;
  review: Review;
  participant: Participant;
  local: LocalKey;
}

/** Retrouve la revue et le participant d'une clé, ou explique pourquoi elle ne vaut rien ici. */
export function resolveKey(store: Store, key: string | undefined): Omit<KeyRef, "review"> & { reviewId: number } {
  const k = key?.trim() ?? "";
  if (!k) throw new ReviewError("--key est requis : la clé que lr vous a donnée (lr publish à la création, lr start-reviewing pour un reviewer).");
  const m = KEY.exec(k);
  if (!m) throw new ReviewError(`Clé invalide : ${k.slice(0, 60)} (attendu : <uid de la revue>.<pid>.<secret>, telle que lr l'a affichée).`);
  const local = store.readLocal().keys[k];
  if (!local) throw new ReviewError("Clé inconnue ici : elle a été créée sur une autre machine ou dans un autre dépôt.", 404);
  if (local.review !== m[1] || local.pid !== m[2]) throw new ReviewError("Clé incohérente : elle ne correspond pas à l'entrée de local.json. Utilisez la clé telle que lr l'a affichée.");
  const review = store.list().find((r) => r.uid === local.review);
  if (!review) throw new ReviewError(`La revue ${local.review} de cette clé n'existe plus ici.`, 404);
  const participant = review.participants.find((p) => p.pid === local.pid);
  if (!participant) throw new ReviewError(`Clé d'une autre revue : aucun participant ${local.pid} dans la revue ${review.uid}.`, 404);
  return { key: k, reviewId: review.id, participant, local };
}

/** Enregistre la clé d'un nouveau participant dans local.json. */
export function saveKey(store: Store, review: Uid, pid: Uid, notify: Notify): string {
  const key = newKey(review, pid);
  store.updateLocal((d) => {
    d.keys[key] = { review, pid, notify, delivery: { lastOk: null, lastError: null } };
  });
  return key;
}

/** Met le contact d'une clé à jour (l'agent a changé de session). */
export function updateNotify(store: Store, key: string, notify: Notify): void {
  store.updateLocal((d) => {
    const k = d.keys[key];
    if (!k) throw new ReviewError("Clé inconnue ici : elle a été créée sur une autre machine ou dans un autre dépôt.", 404);
    k.notify = notify;
  });
}
