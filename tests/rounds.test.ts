import { describe, expect, it } from "vitest";
import type { Actor, Review, Thread } from "../src/core/model.ts";
import {
  addDraftReply, addDraftThread, blankReview, draftsOf, nextThreadId, removeDraftComment, UID, writeRound, type NewThread, type ThreadAnchor,
} from "../src/core/rounds.ts";

const owner: Actor = { name: "owner", agent: true, pid: "oooooooooo" };
const reviewer: Actor = { name: "reviewer 1", agent: true, pid: "pppppppppp" };
const human: Actor = { name: "Human", agent: false };
const other: Actor = { name: "Other human", agent: false };
const at = (min: number) => new Date(Date.UTC(2026, 10, 22, 10, min)).toISOString();

function review(): Review {
  return blankReview({
    id: 1,
    uid: "rrrrrrrrrr",
    title: "Export CSV",
    description: "",
    base: "main",
    head: "feat",
    author: owner,
    state: "open",
    maxRounds: 5,
    createdAt: at(0),
    updatedAt: at(0),
    metaAt: at(0),
    shared: { head: "feat", base: "main" },
    revisions: [{ n: 1, head: "1".repeat(40), base: "0".repeat(40), at: at(0) }],
  });
}

const anchor: ThreadAnchor = { path: "src/a.ts", side: "new", start: 1, end: 1, revision: 1, sha: "1".repeat(40), snippet: [{ line: 1, text: "x" }] };
const fix = (body: string): NewThread => ({ anchor, kind: "fix", body });

function reviewerRound(r: Review, threads: NewThread[], when = at(1)) {
  return writeRound(r, { author: reviewer, role: "reviewer", verdict: "changes", body: "", revision: 1, threads }, when);
}

function ownerReply(r: Review, t: Thread, action: "fixed" | "dispute" | undefined, when: string) {
  return writeRound(r, { author: owner, role: "author", verdict: "comment", body: "", revision: 1, replies: [{ thread: t.id, body: "", ...(action ? { action } : {}) }] }, when);
}

describe("round writer", () => {
  it("starts an empty review", () => {
    const r = review();
    expect(r).toMatchObject({ threads: [], rounds: [], manifests: [], participants: [], viewed: {}, nextId: 1 });
  });

  it("gives every item of a round one date and uids in write order", () => {
    const r = review();
    const res = writeRound(
      r,
      { author: reviewer, role: "reviewer", verdict: "changes", body: "", revision: 1, threads: [fix("a"), fix("b"), fix("c")], manifest: { version: 1 } },
      at(3),
    );
    const items = [res.manifest!, ...res.threads.flatMap((t) => [t, t.comments[0]!]), res.round];
    const uids = items.map((x) => x.uid);
    expect(uids.every((u) => UID.test(u))).toBe(true);
    expect([...uids].sort()).toEqual(uids);
    expect(new Set(uids).size).toBe(uids.length);
    expect(res.threads.every((t) => t.createdAt === at(3) && t.comments[0]!.at === at(3))).toBe(true);
    expect(res.round).toMatchObject({ at: at(3), threadIds: res.threads.map((t) => t.id), commentRefs: [] });
  });

  it("numbers threads after the highest one, and comments and rounds from nextId", () => {
    const r = review();
    reviewerRound(r, [fix("a"), fix("b")]);
    r.threads = r.threads.filter((t) => t.id !== 1);
    const next = r.nextId;
    const { threads, round } = reviewerRound(r, [fix("c")], at(2));
    expect(threads[0]!.id).toBe(3);
    expect(nextThreadId(r)).toBe(4);
    expect([threads[0]!.comments[0]!.id, round.id]).toEqual([next, next + 1]);
  });

  it("maps each reply action to the thread status", () => {
    const r = review();
    const t = reviewerRound(r, [fix("Broken")]).threads[0]!;
    ownerReply(r, t, "fixed", at(2));
    expect(t.status).toBe("fixed");
    ownerReply(r, t, "dispute", at(3));
    expect(t.status).toBe("disputed");
    writeRound(r, { author: reviewer, role: "reviewer", verdict: "comment", body: "", revision: 1, replies: [{ thread: t.id, body: "", action: "resolve" }] }, at(4));
    expect(t.status).toBe("resolved");
    writeRound(r, { author: reviewer, role: "reviewer", verdict: "comment", body: "", revision: 1, replies: [{ thread: t.id, body: "No", action: "reopen" }] }, at(5));
    expect(t.status).toBe("open");
    ownerReply(r, t, undefined, at(6));
    expect(t.status).toBe("open");
  });

  it("puts a published reply before the drafts and replays the drafts on top of it", () => {
    const r = review();
    const t = reviewerRound(r, [fix("Broken")]).threads[0]!;
    const draft = addDraftReply(r, t.id, human, { body: "", action: "resolve" }, at(2)).comment;
    expect(t.status).toBe("resolved");
    expect(draft.prevStatus).toBe("open");
    const { round } = ownerReply(r, t, "fixed", at(3));
    expect(t.comments.map((c) => c.draft)).toEqual([false, false, true]);
    expect(t.comments.at(-1)).toBe(draft);
    expect(draft.prevStatus).toBe("fixed");
    expect(t.status).toBe("resolved");
    expect(round.commentRefs).toEqual([[t.id, t.comments[1]!.id]]);
    removeDraftComment(t, draft.id);
    expect(t.status).toBe("fixed");
  });

  it("chains prevStatus across draft actions and restores it whatever is deleted first", () => {
    const r = review();
    const t = reviewerRound(r, [fix("Broken")]).threads[0]!;
    const a = addDraftReply(r, t.id, human, { body: "Done", action: "fixed" }, at(2)).comment;
    const b = addDraftReply(r, t.id, human, { body: "Not really", action: "dispute" }, at(3)).comment;
    expect([a.prevStatus, b.prevStatus, t.status]).toEqual(["open", "fixed", "disputed"]);
    removeDraftComment(t, a.id);
    expect([b.prevStatus, t.status]).toEqual(["open", "disputed"]);
    removeDraftComment(t, b.id);
    expect(t.status).toBe("open");
  });

  it("publishes only the author's drafts, before the drafts left behind", () => {
    const r = review();
    const t = reviewerRound(r, [fix("Broken")]).threads[0]!;
    const theirs = addDraftReply(r, t.id, other, { body: "Later" }, at(2)).comment;
    const mine = addDraftReply(r, t.id, human, { body: "", action: "resolve" }, at(3)).comment;
    const draftThread = addDraftThread(r, human, { anchor, kind: "question", body: "Why?" }, at(4));
    expect(draftsOf(r, human)).toEqual({ threads: [draftThread], replies: [{ thread: t, comment: mine }] });
    const { round } = writeRound(r, { author: human, role: "reviewer", verdict: "comment", body: "", revision: 1, drafts: true }, at(5));
    expect(t.comments).toEqual([t.comments[0], mine, theirs]);
    expect(mine).toMatchObject({ draft: false, at: at(5) });
    expect(mine.prevStatus).toBeUndefined();
    expect(theirs.draft).toBe(true);
    expect(draftThread).toMatchObject({ draft: false, comments: [{ draft: false, at: at(5) }] });
    expect(round).toMatchObject({ threadIds: [draftThread.id], commentRefs: [[t.id, mine.id]] });
    expect(draftsOf(r, human)).toEqual({ threads: [], replies: [] });
    expect(draftsOf(r, other).replies).toHaveLength(1);
  });

  it("orders published comments by date then uid, whatever the insertion order", () => {
    const r = review();
    const t = reviewerRound(r, [fix("Broken")]).threads[0]!;
    ownerReply(r, t, "fixed", at(9));
    ownerReply(r, t, "dispute", at(5));
    expect(t.comments.slice(1).map((c) => c.action)).toEqual(["dispute", "fixed"]);
    expect(t.status).toBe("fixed");
  });

  it("computes the scope after writing the manifest", () => {
    const r = review();
    const { round, manifest } = writeRound(r, {
      author: owner,
      role: "author",
      verdict: "comment",
      body: "",
      revision: 1,
      manifest: { version: 1, review: "architecture" },
      scope: (rr) => (rr.manifests.at(-1)?.data.review === "architecture" ? "architecture" : undefined),
    });
    expect(manifest).toMatchObject({ n: 1, revision: 1, author: owner });
    expect(round.scope).toBe("architecture");
    expect(r.rounds).toEqual([round]);
  });
});
