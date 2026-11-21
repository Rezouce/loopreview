import type { LocalKey, Notify, Participant, ParticipantRole, Review, Uid } from "./model.ts";
import { ReviewError } from "./reviews.ts";
import type { Store } from "./store.ts";
import { newUid } from "./sync.ts";

/**
 * Participant keys: `<review uid>.<pid>.<secret>`. The key names both the review and the
 * participant; it lives in .git/loopreview/local.json, never in the review nor in the snapshot.
 * It is not a security secret: it is an identifier that `lr` hands out and that the agent can
 * neither invent nor mix up with someone else's.
 */

export const KEY = /^([a-z2-7]{10})\.([a-z2-7]{10})\.([a-z2-7]{10})$/;

export const newKey = (review: Uid, pid: Uid) => `${review}.${pid}.${newUid()}`;

const NOTIFY_FORMS = "url:<https://…>, cmd:<command>";

/**
 * Reads a `--notify` contact (or LR_NOTIFY). `owner` is only allowed for reviewers: the owner must
 * be reachable directly, otherwise nobody restarts the loop.
 */
export function parseNotify(raw: string | undefined, role: ParticipantRole): Notify {
  const forms = role === "reviewer" ? `${NOTIFY_FORMS} or owner (ephemeral subagent: the owner relaunches it)` : NOTIFY_FORMS;
  const s = raw?.trim();
  if (!s) throw new ReviewError(`--notify is required (or the LR_NOTIFY variable): ${forms}.`);
  if (s === "owner") {
    if (role !== "reviewer") throw new ReviewError("--notify owner is for reviewers only: the owner must be notified directly (url:… or cmd:…).");
    return { kind: "owner" };
  }
  if (s.startsWith("url:")) {
    const url = s.slice(4).trim();
    let u: URL | null = null;
    try {
      u = new URL(url);
    } catch {}
    if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) throw new ReviewError(`--notify url: expects an http(s) address (got: ${url || "nothing"}).`);
    return { kind: "url", url: u.toString() };
  }
  if (s.startsWith("cmd:")) {
    const command = s.slice(4).trim();
    if (!command) throw new ReviewError("--notify cmd: expects a command (markers {message} and {file}).");
    const refused = commandProblem(command);
    if (refused) throw new ReviewError(`--notify: ${refused}`);
    return { kind: "cmd", command };
  }
  if (s === "none") throw new ReviewError(`--notify none does not exist: an unreachable participant blocks the loop without anyone knowing. Expected: ${forms}.`);
  throw new ReviewError(`Invalid --notify contact: ${s} (expected: ${forms}).`);
}

/** A standalone marker: at the start or after a space, at the end or before a space. */
export const MARKER = /(^|[ \t])\{(message|file)\}(?=[ \t]|$)/g;

/**
 * What makes a `cmd:` command dangerous or wrong for the platform's shell, or null.
 *
 * - Everywhere: `{message}` and `{file}` are separate words (`x{message}`, `\{message}`, `'{file}'`
 *   are refused).
 * - sh: lr replaces them with `"$LR_MESSAGE"` and `"$LR_FILE"`. sh never parses the result of an
 *   expansion again: whatever the context, the value is not executed. A marker inside a quoted
 *   string (`"Note: {message}"`) is refused anyway, because it would not expand as intended.
 * - cmd.exe: `%LR_MESSAGE%` is expanded before parsing, so the protection relies on the quotes lr
 *   puts around it. The command must therefore contain no `^` (which changes what a quote means) and
 *   no unclosed quote, and the marker must be outside quotes (only `"` counts, not `'`).
 */
export function commandProblem(command: string, platform: NodeJS.Platform = process.platform): string | null {
  const example = "for example cmd:notify-send LoopReview {message}";
  const isolated = new Set<number>();
  for (const m of command.matchAll(MARKER)) isolated.add(m.index + m[1]!.length);
  for (const m of command.matchAll(/\{(?:message|file)\}/g)) {
    if (!isolated.has(m.index)) {
      return `${m[0]} must be a separate word, between spaces, in the command (${command.slice(0, 120)}): lr quotes it itself. Correct form: ${example}`;
    }
  }
  const win = platform === "win32";
  if (win && command.includes("^")) return `on Windows, use neither ^ nor unclosed quotes in cmd: (${command.slice(0, 120)}).`;
  if (win && (command.match(/"/g)?.length ?? 0) % 2) return `on Windows, use neither ^ nor unclosed quotes in cmd: (${command.slice(0, 120)}).`;
  // Reading quotes: cmd.exe only knows "; sh also knows ' and \ (outside single quotes).
  let q: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (!q && isolated.has(i)) continue;
    if (q && isolated.has(i)) {
      const m = command.startsWith("{message}", i) ? "{message}" : "{file}";
      return `${m} is inside a quoted string in the command (${command.slice(0, 120)}): lr quotes it itself. Put the marker bare, outside any quotes, ${example}`;
    }
    if (!win && c === "\\" && q !== "'") i++;
    else if (c === '"' || (!win && c === "'")) {
      if (!q) q = c;
      else if (q === c) q = null;
    }
  }
  return null;
}

export const notifyLabel = (n: Notify) => (n.kind === "url" ? `url:${n.url}` : n.kind === "cmd" ? `cmd:${n.command}` : "owner");

/** What a key names here: the review, the participant and their contact. */
export interface KeyRef {
  key: string;
  review: Review;
  participant: Participant;
  local: LocalKey;
}

/** Finds the review and the participant of a key, or explains why it is not valid here. */
export function resolveKey(store: Store, key: string | undefined): Omit<KeyRef, "review"> & { reviewId: number } {
  const k = key?.trim() ?? "";
  if (!k) throw new ReviewError("--key is required: the key lr gave you (lr publish at creation, lr start-reviewing for a reviewer).");
  const m = KEY.exec(k);
  if (!m) throw new ReviewError(`Invalid key: ${k.slice(0, 60)} (expected: <review uid>.<pid>.<secret>, exactly as lr printed it).`);
  const local = store.readLocal().keys[k];
  if (!local) throw new ReviewError("Unknown key here: it was created on another machine or in another repository (run lr from inside the repository of the review).", 404);
  if (local.review !== m[1] || local.pid !== m[2]) throw new ReviewError("Inconsistent key: it does not match its entry in local.json. Use the key exactly as lr printed it.");
  const review = store.list().find((r) => r.uid === local.review);
  if (!review) throw new ReviewError(`The review ${local.review} of this key no longer exists here.`, 404);
  const participant = review.participants.find((p) => p.pid === local.pid);
  if (!participant) throw new ReviewError(`Key of another review: no participant ${local.pid} in review ${review.uid}.`, 404);
  return { key: k, reviewId: review.id, participant, local };
}

/** Saves a new participant's key in local.json. */
export function saveKey(store: Store, review: Uid, pid: Uid, notify: Notify): string {
  const key = newKey(review, pid);
  store.updateLocal((d) => {
    d.keys[key] = { review, pid, notify, delivery: { lastOk: null, lastError: null } };
  });
  return key;
}

/** Notes that a reviewer's key started a run for this publication (see `LocalKey.ranFor`). */
export function markRun(store: Store, key: string, publication: Uid | undefined): void {
  if (!publication) return;
  store.updateLocal((d) => {
    const k = d.keys[key];
    if (k) k.ranFor = publication;
  });
}

/** Updates a key's contact (the agent changed session). */
export function updateNotify(store: Store, key: string, notify: Notify): void {
  store.updateLocal((d) => {
    const k = d.keys[key];
    if (!k) throw new ReviewError("Unknown key here: it was created on another machine or in another repository (run lr from inside the repository of the review).", 404);
    k.notify = notify;
  });
}
