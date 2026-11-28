import { sameActor } from "./approval.ts";
import type { Actor, Comment, CommentAction, Participant, Review, Thread, Verdict } from "./model.ts";

type Turn = Pick<Review, "participants" | "threads">;

export type Party = "owner" | "reviewer";

const ownerPid = (r: Pick<Review, "participants">) => r.participants?.find((p) => p.role === "owner")?.pid;

export const lastWord = (t: Pick<Thread, "comments">): Actor | null => t.comments.filter((c) => !c.draft).at(-1)?.author ?? null;

export function ownerAnswered(r: Pick<Review, "participants">, t: Pick<Thread, "comments">): boolean {
  const pid = ownerPid(r);
  return !!pid && lastWord(t)?.pid === pid;
}

export function waitsFor(r: Pick<Review, "participants">, t: Thread): Party | null {
  if (t.draft || t.status === "resolved") return null;
  if (t.status === "fixed" || ownerAnswered(r, t)) return "reviewer";
  return t.status === "open" ? "owner" : null;
}

export function isOwner(r: Pick<Review, "participants">, a: Actor): boolean {
  const pid = ownerPid(r);
  return !!pid && a.pid === pid;
}

export function waitingFor(r: Turn, me: Actor): Thread[] {
  if (isOwner(r, me)) return r.threads.filter((t) => waitsFor(r, t) === "owner");
  return r.threads.filter((t) => waitsFor(r, t) === "reviewer" && sameActor(t.author, me));
}

export const isBlocking = (t: Thread) => !t.draft && t.kind === "fix" && (t.status === "open" || t.status === "fixed");
export const blockingCount = (r: Pick<Review, "threads">) => r.threads.filter(isBlocking).length;

export interface RoundInput {
  verdict: Verdict;
  publication: number;
  latest: number;
  newFix: boolean;
  empty: boolean;
  replies: { thread: number; action?: CommentAction }[];
}

export interface RoundIssue {
  path: "publication" | "replies" | "verdict";
  message: string;
}

export function roundIssues(r: Turn, me: Participant, input: RoundInput): RoundIssue[] {
  const out: RoundIssue[] = [];
  const last = input.publication === input.latest;
  if (input.verdict === "approve" && !last) {
    out.push({ path: "publication", message: `publication ${input.publication} is stale: the latest is ${input.latest}, read it with lr resume` });
  }
  const replied = new Map(input.replies.map((x) => [x.thread, x]));
  const mine = r.threads.filter((t) => !t.draft && sameActor(t.author, me) && t.status !== "resolved");
  for (const t of last ? waitingFor(r, me) : []) {
    if (replied.has(t.id)) continue;
    const why = t.status === "fixed" ? "the owner marked it fixed" : "the owner replied to it";
    out.push({ path: "replies", message: `T${t.id}: ${why}, reply to it: resolve, reopen or a reply` });
  }
  const after = (t: Thread) => {
    const a = replied.get(t.id)?.action;
    return a === "resolve" ? "resolved" : a === "reopen" ? "open" : t.status;
  };
  const fixes = mine.filter((t) => t.kind === "fix");
  if (input.verdict === "approve" && last) {
    const left = fixes.filter((t) => after(t) === "open" || after(t) === "fixed");
    if (left.length) {
      out.push({
        path: "verdict",
        message: `approve leaves ${left.map((t) => `T${t.id}`).join(", ")} blocking: resolve if the fix is right, otherwise changes with reopen`,
      });
    }
  } else if (input.verdict === "changes") {
    const blocking =
      input.newFix ||
      fixes.some((t) => replied.get(t.id)?.action === "reopen" || (after(t) === "open" && (!ownerAnswered(r, t) || replied.has(t.id))));
    if (!blocking) out.push({ path: "verdict", message: "changes needs at least one `fix` comment (or a reopened `fix` thread); otherwise use comment" });
  } else if (input.verdict === "comment" && last && input.empty) {
    out.push({ path: "verdict", message: "empty round: approve, or changes with a fix comment, or comment with at least one comment or attention answer" });
  }
  return out;
}

export interface Drafts<T extends Thread = Thread> {
  threads: T[];
  replies: { thread: T; comment: Comment }[];
}

export function draftsOf<T extends Thread>(threads: T[], actor: Actor): Drafts<T> {
  const replies: Drafts<T>["replies"] = [];
  for (const t of threads) {
    if (t.draft) continue;
    for (const c of t.comments) if (c.draft && sameActor(c.author, actor)) replies.push({ thread: t, comment: c });
  }
  return { threads: threads.filter((t) => t.draft && sameActor(t.author, actor)), replies };
}

export const asksForFix = (d: Drafts) =>
  d.threads.some((t) => t.kind === "fix") || d.replies.some((x) => x.thread.kind === "fix" && x.comment.action === "reopen");

export const hasComments = (d: Drafts) => d.threads.length > 0 || d.replies.some((x) => x.comment.action !== "resolve");

export function defaultVerdict(d: Drafts): Verdict {
  return asksForFix(d) ? "changes" : "comment";
}
