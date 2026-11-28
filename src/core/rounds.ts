import { createHash, randomBytes } from "node:crypto";
import { sameActor } from "./approval.ts";
import { draftsOf as threadDrafts } from "./turn.ts";
import type {
  Actor, AttentionReply, Comment, CommentAction, Kind, Manifest, ManifestVersion, ProofReproduction, Review, Round, RoundCheck, RoundScope, Thread, ThreadStatus, Uid, Verdict,
} from "./model.ts";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
export const UID = /^[a-z2-7]{10}$/;

const encodeUid = (bytes: Uint8Array): Uid => {
  let s = "";
  for (const b of bytes.subarray(0, 10)) s += ALPHABET[b & 31];
  return s;
};

export const newUid = (): Uid => encodeUid(randomBytes(10));

export const derivedUid = (...seed: unknown[]): Uid => encodeUid(createHash("sha256").update(JSON.stringify(seed)).digest());

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const byAt = (a: { at: string; uid: string }, b: { at: string; uid: string }) => cmp(a.at, b.at) || cmp(a.uid, b.uid);

export const STATUS_AFTER: Record<CommentAction, ThreadStatus> = { fixed: "fixed", dispute: "disputed", resolve: "resolved", reopen: "open" };

export type ThreadAnchor = Pick<Thread, "path" | "side" | "start" | "end" | "revision" | "sha" | "snippet" | "target">;

export type ReviewFields = Omit<Review, "threads" | "rounds" | "manifests" | "participants" | "viewed" | "nextId">;

export const blankReview = (fields: ReviewFields): Review => ({
  ...fields,
  threads: [],
  rounds: [],
  manifests: [],
  participants: [],
  viewed: {},
  nextId: 1,
});

export const nextThreadId = (r: Review) => r.threads.reduce((m, t) => Math.max(m, t.id), 0) + 1;

export function publishedOrder(t: Thread): Comment[] {
  const pub = t.comments.filter((c) => !c.draft);
  const first = t.comments[0];
  if (!first || first.draft) return pub.sort(byAt);
  return [first, ...pub.filter((c) => c !== first).sort(byAt)];
}

export function settle(t: Thread): void {
  const first = t.comments[0];
  const drafts = t.comments.filter((c) => c.draft && c !== first);
  const published = t.draft ? [] : publishedOrder(t);
  t.comments = t.draft ? t.comments : [...published, ...drafts];
  let status: ThreadStatus = "open";
  for (const c of published) if (c.action) status = STATUS_AFTER[c.action];
  for (const c of drafts) {
    if (!c.action) continue;
    c.prevStatus = status;
    status = STATUS_AFTER[c.action];
  }
  t.status = status;
}

export function insertThread(r: Review, t: Omit<Thread, "id">): Thread {
  const thread: Thread = { id: nextThreadId(r), ...t };
  r.threads.push(thread);
  return thread;
}

export function insertComment(r: Review, t: Thread, c: Omit<Comment, "id">): Comment {
  const comment: Comment = { id: r.nextId++, ...c };
  t.comments.push(comment);
  settle(t);
  return comment;
}

export function insertRound(r: Review, x: Omit<Round, "id">): Round {
  const round: Round = { id: r.nextId++, ...x };
  r.rounds.push(round);
  return round;
}

export interface NewThread {
  anchor: ThreadAnchor;
  kind: Kind;
  body: string;
  suggestion?: string;
  quote?: string;
}

export interface NewReply {
  thread: number;
  body: string;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
}

const iso = () => new Date().toISOString();

function thread(r: Review, tid: number): Thread {
  const t = r.threads.find((x) => x.id === tid);
  if (!t) throw new RangeError(`Thread T${tid} not found in review #${r.id}.`);
  return t;
}

const commentOf = (author: Actor, x: { body: string; action?: CommentAction; fixedIn?: string; suggestion?: string }, at: string, draft: boolean) => ({
  uid: newUid(),
  author,
  body: x.body,
  at,
  draft,
  ...(x.action ? { action: x.action } : {}),
  ...(x.fixedIn ? { fixedIn: x.fixedIn } : {}),
  ...(x.suggestion !== undefined ? { suggestion: x.suggestion } : {}),
});

function threadOf(r: Review, author: Actor, nt: NewThread, at: string, draft: boolean): Thread {
  const t = insertThread(r, {
    uid: newUid(),
    ...nt.anchor,
    kind: nt.kind,
    status: "open",
    draft,
    author,
    ...(nt.quote ? { quote: nt.quote.slice(0, 300) } : {}),
    comments: [],
    createdAt: at,
  });
  insertComment(r, t, commentOf(author, nt, at, draft));
  return t;
}

export const addDraftThread = (r: Review, author: Actor, nt: NewThread, at = iso()): Thread => threadOf(r, author, nt, at, true);

export function addDraftReply(r: Review, tid: number, author: Actor, reply: Omit<NewReply, "thread">, at = iso()): { thread: Thread; comment: Comment } {
  const t = thread(r, tid);
  return { thread: t, comment: insertComment(r, t, commentOf(author, reply, at, true)) };
}

export function removeDraftComment(t: Thread, cid: number): void {
  t.comments = t.comments.filter((c) => c.id !== cid);
  settle(t);
}

export function draftsOf(r: Review, author: Actor) {
  return threadDrafts(r.threads, author);
}

function publish(c: Comment, at: string): Comment {
  c.draft = false;
  c.at = at;
  delete c.prevStatus;
  return c;
}

export interface RoundInput {
  author: Actor;
  role: Round["role"];
  verdict: Verdict;
  body: string;
  revision: number;
  scope?: RoundScope | ((r: Review) => RoundScope | undefined);
  publication?: Uid;
  manifest?: Manifest | null;
  drafts?: boolean;
  threads?: NewThread[];
  replies?: NewReply[];
  attention?: AttentionReply[];
  checks?: RoundCheck[];
  reproduced?: ProofReproduction[];
  createPrWhenReady?: boolean;
}

export interface WrittenRound {
  round: Round;
  threads: Thread[];
  manifest: ManifestVersion | null;
}

export function writeRound(r: Review, input: RoundInput, at = iso()): WrittenRound {
  const written: { uid: Uid }[] = [];
  const ordered = <O extends { uid: Uid }>(item: O): O => (written.push(item), item);
  const touched = new Set<Thread>();
  const threadIds: number[] = [];
  const commentRefs: [number, number][] = [];

  let manifest: ManifestVersion | null = null;
  if (input.manifest) {
    manifest = ordered({ n: r.manifests.length + 1, uid: "", revision: input.revision, at, author: input.author, data: input.manifest });
    r.manifests.push(manifest);
  }
  if (input.drafts) {
    const d = draftsOf(r, input.author);
    for (const t of d.threads) {
      t.draft = false;
      for (const c of t.comments) if (sameActor(c.author, input.author)) ordered(publish(c, at));
      threadIds.push(t.id);
      touched.add(t);
    }
    for (const { thread: t, comment } of d.replies) {
      ordered(publish(comment, at));
      commentRefs.push([t.id, comment.id]);
      touched.add(t);
    }
  }
  const created: Thread[] = [];
  for (const nt of input.threads ?? []) {
    const t = ordered(threadOf(r, input.author, nt, at, false));
    ordered(t.comments[0]!);
    threadIds.push(t.id);
    created.push(t);
  }
  for (const rep of input.replies ?? []) {
    const t = thread(r, rep.thread);
    const c = ordered(insertComment(r, t, commentOf(input.author, rep, at, false)));
    commentRefs.push([t.id, c.id]);
    touched.add(t);
  }
  const scope = typeof input.scope === "function" ? input.scope(r) : input.scope;
  const round = ordered(
    insertRound(r, {
      uid: "",
      author: input.author,
      role: input.role,
      verdict: input.verdict,
      body: input.body,
      at,
      revision: input.revision,
      ...(input.publication ? { publication: input.publication } : {}),
      threadIds,
      commentRefs,
      ...(scope ? { scope } : {}),
      ...(input.attention?.length ? { attention: input.attention } : {}),
      ...(input.checks?.length ? { checks: input.checks } : {}),
      ...(input.reproduced?.length ? { reproduced: input.reproduced } : {}),
      ...(input.createPrWhenReady ? { createPrWhenReady: true } : {}),
    }),
  );

  const uids = written.map(() => newUid()).sort(cmp);
  written.forEach((item, i) => (item.uid = uids[i]!));
  for (const t of touched) settle(t);
  return { round, threads: created, manifest };
}
