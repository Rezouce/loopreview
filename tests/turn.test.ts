import { describe, expect, it } from "vitest";
import type { Actor, Comment, CommentAction, Kind, Participant, Review, Thread, ThreadStatus } from "../src/core/model.ts";
import { blockingCount } from "../src/core/approval.ts";
import { defaultVerdict, draftsOf, roundIssues, waitingFor, waitsFor, type RoundInput } from "../src/core/turn.ts";

const at = "2026-11-22T10:00:00.000Z";
const owner: Participant = { pid: "oooooooooo", role: "owner", name: "owner", agent: true, joinedAt: at };
const rev: Participant = { pid: "rrrrrrrrrr", role: "reviewer", name: "reviewer 1", agent: true, joinedAt: at };
const other: Participant = { pid: "ssssssssss", role: "reviewer", name: "reviewer 2", agent: true, joinedAt: at };
const human: Actor = { name: "Human", agent: false };

let nextId = 1;
const comment = (author: Actor, o: { draft?: boolean; action?: CommentAction } = {}): Comment => ({
  id: nextId++,
  uid: "",
  author,
  body: "x",
  at,
  draft: o.draft ?? false,
  ...(o.action ? { action: o.action } : {}),
});

function thread(id: number, o: { author?: Actor; kind?: Kind; status?: ThreadStatus; draft?: boolean; replies?: Comment[] } = {}): Thread {
  const author = o.author ?? rev;
  return {
    id,
    uid: "",
    path: "src/a.ts",
    side: "new",
    start: 1,
    end: 1,
    revision: 1,
    sha: "a".repeat(40),
    snippet: [],
    kind: o.kind ?? "fix",
    status: o.status ?? "open",
    draft: o.draft ?? false,
    author,
    comments: [comment(author, { draft: o.draft }), ...(o.replies ?? [])],
    createdAt: at,
  };
}

const review = (threads: Thread[]): Pick<Review, "participants" | "threads"> => ({ participants: [owner, rev, other], threads });
const round = (o: Partial<RoundInput>): RoundInput => ({ verdict: "comment", publication: 2, latest: 2, newFix: false, empty: false, replies: [], ...o });

describe("whose move", () => {
  it("waits for the reviewer when the owner marked a thread fixed or replied last, for the owner otherwise", () => {
    const r = review([
      thread(1),
      thread(2, { status: "fixed", replies: [comment(owner, { action: "fixed" })] }),
      thread(3, { replies: [comment(owner)] }),
      thread(4, { status: "disputed", replies: [comment(owner, { action: "dispute" })] }),
      thread(5, { status: "disputed", replies: [comment(owner, { action: "dispute" }), comment(rev)] }),
      thread(6, { status: "resolved" }),
      thread(7, { replies: [comment(owner, { draft: true })] }),
      thread(8, { draft: true }),
    ]);
    expect(r.threads.map((t) => waitsFor(r, t))).toEqual([
      "owner", "reviewer", "reviewer", "reviewer", null, null, "owner", null,
    ]);
    expect(waitingFor(r, owner).map((t) => t.id)).toEqual([1, 7]);
    expect(waitingFor(r, rev).map((t) => t.id)).toEqual([2, 3, 4]);
    expect(waitingFor(r, other)).toEqual([]);
  });

  it("identifies the reviewer by pid, not by name", () => {
    const r = review([thread(1, { status: "fixed", replies: [comment(owner, { action: "fixed" })] })]);
    expect(waitingFor(r, { name: rev.name, agent: true, pid: "zzzzzzzzzz" })).toEqual([]);
    expect(waitingFor(r, { name: "renamed", agent: true, pid: rev.pid })).toHaveLength(1);
  });

  it("counts open fix threads and fixed threads of any kind as blocking, never drafts", () => {
    const r = review([
      thread(1),
      thread(2, { status: "fixed" }),
      thread(3, { status: "disputed" }),
      thread(4, { status: "resolved" }),
      thread(5, { kind: "question" }),
      thread(6, { draft: true }),
      thread(7, { kind: "suggest", status: "fixed" }),
      thread(8, { kind: "suggest", status: "fixed", draft: true }),
    ]);
    expect(blockingCount(r)).toBe(3);
  });
});

describe("what a round must contain", () => {
  const fixed = () => thread(1, { status: "fixed", replies: [comment(owner, { action: "fixed" })] });
  const answered = () => thread(2, { replies: [comment(owner)] });

  it("asks for a reply to every thread waiting for the reviewer on the latest publication only", () => {
    const r = review([fixed(), answered()]);
    expect(roundIssues(r, rev, round({ replies: [] }))).toEqual([
      { path: "replies", message: "T1: the owner marked it fixed, reply to it: resolve, reopen or a reply" },
      { path: "replies", message: "T2: the owner replied to it, reply to it: resolve, reopen or a reply" },
    ]);
    expect(roundIssues(r, rev, round({ replies: [{ thread: 1, action: "resolve" }, { thread: 2 }] }))).toEqual([]);
    expect(roundIssues(r, rev, round({ publication: 1, empty: true }))).toEqual([]);
  });

  it("refuses approve on a stale publication or with a blocking thread left", () => {
    const r = review([fixed()]);
    expect(roundIssues(r, rev, round({ verdict: "approve", publication: 1 }))).toEqual([
      { path: "publication", message: "publication 1 is stale: the latest is 2, read it with lr resume" },
    ]);
    expect(roundIssues(r, rev, round({ verdict: "approve", replies: [{ thread: 1 }] }))).toEqual([
      { path: "verdict", message: "approve leaves T1 blocking: resolve if the fix is right, otherwise changes with reopen" },
    ]);
    expect(roundIssues(r, rev, round({ verdict: "approve", replies: [{ thread: 1, action: "resolve" }] }))).toEqual([]);
  });

  it("refuses approve while a fixed suggestion is left unverified", () => {
    const r = review([thread(1, { kind: "suggest", status: "fixed", replies: [comment(owner, { action: "fixed" })] })]);
    expect(roundIssues(r, rev, round({ verdict: "approve", replies: [{ thread: 1 }] }))).toEqual([
      { path: "verdict", message: "approve leaves T1 blocking: resolve if the fix is right, otherwise changes with reopen" },
    ]);
    expect(roundIssues(r, rev, round({ verdict: "approve", replies: [{ thread: 1, action: "resolve" }] }))).toEqual([]);
  });

  it("accepts changes only with a fix left for the owner, on any publication", () => {
    const noFix = { path: "verdict", message: "changes needs at least one `fix` comment (or a reopened `fix` thread); otherwise use comment" };
    expect(roundIssues(review([]), rev, round({ verdict: "changes", publication: 1 }))).toEqual([noFix]);
    expect(roundIssues(review([]), rev, round({ verdict: "changes", newFix: true }))).toEqual([]);
    expect(roundIssues(review([fixed()]), rev, round({ verdict: "changes", replies: [{ thread: 1, action: "reopen" }] }))).toEqual([]);
    expect(roundIssues(review([answered()]), rev, round({ verdict: "changes", replies: [{ thread: 2 }] }))).toEqual([]);
    expect(roundIssues(review([thread(3)]), rev, round({ verdict: "changes" }))).toEqual([]);
    expect(roundIssues(review([thread(3, { author: other })]), rev, round({ verdict: "changes" }))).toEqual([noFix]);
  });

  it("refuses an empty comment round on the latest publication", () => {
    const empty = { path: "verdict", message: "empty round: approve, or changes with a fix comment, or comment with at least one comment or attention answer" };
    expect(roundIssues(review([]), rev, round({ empty: true }))).toEqual([empty]);
    expect(roundIssues(review([]), rev, round({ empty: true, publication: 1 }))).toEqual([]);
  });
});

describe("default verdict", () => {
  it("requests changes when the drafts open or reopen a fix, comments otherwise", () => {
    const verdict = (threads: Thread[]) => defaultVerdict(draftsOf(threads, human));
    expect(verdict([thread(1, { author: human, draft: true })])).toBe("changes");
    expect(verdict([thread(1, { author: human, kind: "question", draft: true })])).toBe("comment");
    expect(verdict([thread(1, { author: human, replies: [comment(human, { draft: true, action: "reopen" })] })])).toBe("changes");
    expect(verdict([thread(1, { author: human, kind: "suggest", replies: [comment(human, { draft: true, action: "reopen" })] })])).toBe("comment");
    expect(verdict([thread(1, { replies: [comment(human, { draft: true })] })])).toBe("comment");
    expect(verdict([thread(1, { author: rev, draft: true })])).toBe("comment");
  });

  it("collects only the actor's drafts", () => {
    const d = draftsOf([thread(1, { author: human, draft: true }), thread(2, { draft: true }), thread(3, { replies: [comment(human, { draft: true }), comment(rev, { draft: true })] })], human);
    expect(d.threads.map((t) => t.id)).toEqual([1]);
    expect(d.replies.map((x) => [x.thread.id, x.comment.author.name])).toEqual([[3, "Human"]]);
  });
});
