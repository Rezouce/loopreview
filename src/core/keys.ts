import { createHash } from "node:crypto";
import type { LocalKey, Notify, Participant, ParticipantRole, Review, Uid } from "./model.ts";
import { ReviewError } from "./reviews.ts";
import type { Store } from "./store.ts";
import { newUid } from "./rounds.ts";

export const KEY = /^([a-z2-7]{10})\.([a-z2-7]{10})\.([a-z2-7]{10})$/;

export const newKey = (review: Uid, pid: Uid) => `${review}.${pid}.${newUid()}`;

const NOTIFY_FORMS = "url:<https://…>, cmd:<command>";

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

export const MARKER = /(^|[ \t])\{(message|file)\}(?=[ \t]|$)/g;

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

export interface KeyRef {
  key: string;
  review: Review;
  participant: Participant;
  local: LocalKey;
}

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

export function saveKey(store: Store, review: Uid, pid: Uid, notify: Notify): string {
  const key = newKey(review, pid);
  store.updateLocal((d) => {
    d.keys[key] = { review, pid, notify, delivery: { lastOk: null, lastError: null } };
  });
  return key;
}

export function markRun(store: Store, key: string, publication: Uid | undefined): void {
  if (!publication) return;
  store.updateLocal((d) => {
    const k = d.keys[key];
    if (k) k.ranFor = publication;
  });
}

/** What this key's holder has already read: rounds, comments, thread statuses, stops, closing. */
export function seenMark(r: Review): string {
  const parts = [
    r.state,
    r.relaunchedAt ?? "",
    r.autoApprove ? "auto-approved" : "",
    `${r.maxRounds}`,
    r.head,
    ...r.rounds.map((x) => x.uid),
    ...r.threads.filter((t) => !t.draft).flatMap((t) => [`${t.uid}:${t.status}`, ...t.comments.filter((c) => !c.draft).map((c) => c.uid)]),
    ...r.participants.map((p) => `${p.pid}:${p.stopped?.reason ?? ""}`),
  ];
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 16);
}

export function markSeen(store: Store, key: string, r: Review): void {
  store.updateLocal((d) => {
    const k = d.keys[key];
    if (k) k.seen = seenMark(r);
  });
}

export function updateNotify(store: Store, key: string, notify: Notify): void {
  store.updateLocal((d) => {
    const k = d.keys[key];
    if (!k) throw new ReviewError("Unknown key here: it was created on another machine or in another repository (run lr from inside the repository of the review).", 404);
    k.notify = notify;
  });
}
