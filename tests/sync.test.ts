import { describe, expect, it } from "vitest";
import { counted } from "../src/core/approval.ts";
import type { Actor, Comment, CommentAction, Participant, Review, Round, Thread } from "../src/core/model.ts";
import { newUid, UID } from "../src/core/rounds.ts";
import {
  contentKey, ensureShareFields, exportReview, mergeInto, parseSnapshot, reviewFromSnapshot, snapshotFiles, stableJson, SyncError, type Snapshot,
} from "../src/core/sync.ts";
import { importEvents, marks } from "../src/core/writes.ts";

const codex: Actor = { name: "codex", agent: true };
const claude: Actor = { name: "claude", agent: true };
const human: Actor = { name: "Human", agent: false };

function mergeSnapshot(local: Review, s: Snapshot): Review {
  const r = structuredClone(local);
  mergeInto(r, s);
  return r;
}

const sha = (c: string) => c.repeat(40);
const H1 = sha("1");
const H2 = sha("2");
const H3 = sha("3");
const B0 = sha("0");
const at = (min: number) => new Date(Date.UTC(2026, 10, 20, 10, min)).toISOString();

function review(): Review {
  return {
    id: 1,
    uid: "rrrrrrrrrr",
    title: "Export CSV",
    description: "",
    base: "main",
    head: "feat",
    author: codex,
    state: "open",
    maxRounds: 5,
    createdAt: at(0),
    updatedAt: at(0),
    metaAt: at(0),
    shared: { head: "feat", base: "main" },
    revisions: [{ n: 1, head: H1, base: B0, at: at(0) }],
    threads: [],
    rounds: [],
    manifests: [],
    participants: [],
    viewed: {},
    nextId: 1,
  };
}

function addThread(r: Review, o: { uid: string; author: Actor; at: string; body: string; revision?: number; draft?: boolean }): Thread {
  const t: Thread = {
    id: r.threads.reduce((m, x) => Math.max(m, x.id), 0) + 1,
    uid: o.uid,
    path: "src/a.ts",
    side: "new",
    start: 1,
    end: 1,
    revision: o.revision ?? r.revisions.at(-1)!.n,
    sha: r.revisions.find((v) => v.n === (o.revision ?? r.revisions.at(-1)!.n))!.head,
    snippet: [{ line: 1, text: "x" }],
    kind: "fix",
    status: "open",
    draft: !!o.draft,
    author: o.author,
    comments: [{ id: r.nextId++, uid: newUid(), author: o.author, body: o.body, at: o.at, draft: !!o.draft }],
    createdAt: o.at,
  };
  r.threads.push(t);
  return t;
}

function addReply(r: Review, t: Thread, o: { uid?: string; author: Actor; at: string; body?: string; action?: CommentAction; draft?: boolean }): Comment {
  const c: Comment = {
    id: r.nextId++,
    uid: o.uid ?? newUid(),
    author: o.author,
    body: o.body ?? "",
    at: o.at,
    draft: !!o.draft,
    ...(o.action ? { action: o.action } : {}),
  };
  if (o.action && o.draft) c.prevStatus = t.status;
  t.comments.push(c);
  if (o.action) t.status = ({ fixed: "fixed", dispute: "disputed", resolve: "resolved", reopen: "open" } as const)[o.action];
  return c;
}

function addRound(r: Review, o: { uid: string; author: Actor; at: string; threads?: Thread[]; replies?: [Thread, Comment][]; body?: string }): Round {
  const x: Round = {
    id: r.nextId++,
    uid: o.uid,
    author: o.author,
    role: o.author.name === r.author.name ? "author" : "reviewer",
    verdict: "comment",
    body: o.body ?? "",
    at: o.at,
    revision: r.revisions.at(-1)!.n,
    threadIds: (o.threads ?? []).map((t) => t.id),
    commentRefs: (o.replies ?? []).map(([t, c]) => [t.id, c.id]),
  };
  r.rounds.push(x);
  return x;
}

const snap = (r: Review): Snapshot => exportReview(r);
const local = (r: Review) => stableJson({ ...r, updatedAt: "" });

describe("ids", () => {
  it("draws 10-character base32 uids", () => {
    const ids = new Set(Array.from({ length: 200 }, newUid));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(UID);
  });

  it("fills in an old review only once, with the same uids on every read", () => {
    const r = review() as Partial<Review> & Review;
    delete (r as Partial<Review>).uid;
    delete r.shared;
    addThread(r, { uid: "", author: claude, at: at(1), body: "x" });
    r.threads[0]!.uid = undefined as unknown as string;
    const copy = structuredClone(r);
    expect(ensureShareFields(r)).toBe(true);
    ensureShareFields(copy);
    expect(stableJson(copy)).toBe(stableJson(r));
    expect(r.uid).toMatch(UID);
    expect(r.threads[0]!.uid).toMatch(UID);
    expect(r.shared).toEqual({ head: "feat", base: "main" });
    const before = stableJson(r);
    expect(ensureShareFields(r)).toBe(false);
    expect(stableJson(r)).toBe(before);
  });
});

describe("export", () => {
  it("never exports drafts, viewed or local numbers", () => {
    const r = review();
    const t = addThread(r, { uid: "tttttttttt", author: claude, at: at(1), body: "Published" });
    addReply(r, t, { author: codex, at: at(2), body: "Unpublished reply", action: "fixed", draft: true });
    addThread(r, { uid: "dddddddddd", author: claude, at: at(3), body: "Unpublished thread", draft: true });
    r.viewed = { claude: { "src/a.ts": "abc" } };
    const s = snap(r);
    expect(s.threads.map((x) => x.uid)).toEqual(["tttttttttt"]);
    expect(s.threads[0]!.comments.map((c) => c.body)).toEqual(["Published"]);
    const all = [...snapshotFiles(s).values()].join("\n");
    expect(all).not.toContain("Unpublished");
    expect(all).not.toContain("viewed");
    expect(all).not.toContain('"draft"');
    expect(all).not.toContain('"status"');
    expect(Object.keys(s.threads[0]!)).not.toContain("id");
    expect(s.threads[0]!.revision).toBe(H1);
  });

  it("exports the images pasted in published comments and rounds", () => {
    const r = review();
    const t = addThread(r, { uid: "tttttttttt", author: claude, at: at(1), body: "See ![image](media:aaaaaaaaaaaa.png)" });
    addReply(r, t, { author: codex, at: at(2), body: "![image](media:bbbbbbbbbbbb.jpg)", draft: true });
    addRound(r, { uid: "cccccccccc", author: claude, at: at(1), threads: [t], body: "![x](media:cccccccccccc.webp)" });
    expect(snap(r).media).toEqual(["aaaaaaaaaaaa.png", "cccccccccccc.webp"]);
  });

  it("produces the same bytes whatever the local order", () => {
    const a = review();
    const t1 = addThread(a, { uid: "aaaaaaaaaa", author: claude, at: at(1), body: "one" });
    const t2 = addThread(a, { uid: "bbbbbbbbbb", author: claude, at: at(1), body: "two" });
    addRound(a, { uid: "cccccccccc", author: claude, at: at(1), threads: [t1, t2] });
    const b = structuredClone(a);
    b.threads.reverse();
    b.threads.forEach((t, i) => (t.id = 10 + i));
    b.rounds[0]!.threadIds = [b.threads.find((t) => t.uid === "aaaaaaaaaa")!.id, b.threads.find((t) => t.uid === "bbbbbbbbbb")!.id];
    expect(contentKey(b)).toBe(contentKey(a));
    expect(stableJson({ b: 1, a: { d: 2, c: 3 } })).toBe(stableJson({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it("reads a snapshot back and rejects invalid content", () => {
    const r = review();
    const t = addThread(r, { uid: "tttttttttt", author: claude, at: at(1), body: "x" });
    addReply(r, t, { author: codex, at: at(2), action: "fixed" });
    addRound(r, { uid: "oooooooooo", author: claude, at: at(1), threads: [t] });
    const s = snap(r);
    const files = snapshotFiles(s);
    expect(parseSnapshot(files)).toEqual(s);
    const bad = new Map(files);
    bad.set("threads/tttttttttt.json", files.get("threads/tttttttttt.json")!.replace('"kind": "fix"', '"kind": "drop"'));
    expect(() => parseSnapshot(bad)).toThrow(SyncError);
    const moved = new Map(files);
    moved.set("threads/zzzzzzzzzz.json", files.get("threads/tttttttttt.json")!);
    expect(() => parseSnapshot(moved)).toThrow(/contains uid tttttttttt/);
    expect(() => parseSnapshot(new Map())).toThrow(/review.json/);
  });

  it("reads a stored manifest that still has the retired details, and a long summary", () => {
    const r = review();
    const data = { version: 1 as const, summary: `Exports the list. ${"Streams rows to the file. ".repeat(20)}`, details: "Built with a `stream`." };
    r.manifests.push({ n: 1, uid: "mamamamama", revision: 1, at: at(1), author: claude, data });
    expect(parseSnapshot(snapshotFiles(snap(r))).manifests[0]!.data).toEqual(data);
  });
});

describe("merge", () => {
  function diverge() {
    const a = review();
    const t1 = addThread(a, { uid: "t1t1t1t1t1", author: claude, at: at(1), body: "Fields not escaped" });
    addRound(a, { uid: "r1r1r1r1r1", author: claude, at: at(1), threads: [t1] });
    const b = reviewFromSnapshot(7, snap(a));
    const fa = addReply(a, a.threads[0]!, { uid: "cacacacaca", author: codex, at: at(3), body: "Escaped", action: "fixed" });
    addRound(a, { uid: "r2r2r2r2r2", author: codex, at: at(3), replies: [[a.threads[0]!, fa]] });
    const rb = addReply(b, b.threads[0]!, { uid: "cbcbcbcbcb", author: human, at: at(5), action: "resolve" });
    const t2 = addThread(b, { uid: "t2t2t2t2t2", author: human, at: at(4), body: "What about the tests?" });
    addRound(b, { uid: "r3r3r3r3r3", author: human, at: at(5), threads: [t2], replies: [[b.threads[0]!, rb]] });
    b.title = "Escaped CSV export";
    b.metaAt = at(6);
    return { a, b };
  }

  it("unions threads, comments and rounds, and recomputes statuses", () => {
    const { a, b } = diverge();
    const m = mergeSnapshot(a, snap(b));
    expect(m.threads.map((t) => t.uid).sort()).toEqual(["t1t1t1t1t1", "t2t2t2t2t2"]);
    const t1 = m.threads.find((t) => t.uid === "t1t1t1t1t1")!;
    expect(t1.comments.map((c) => c.body || c.action)).toEqual(["Fields not escaped", "Escaped", "resolve"]);
    expect(t1.status).toBe("resolved");
    expect(mergeSnapshot(b, snap(a)).threads.find((t) => t.uid === "t1t1t1t1t1")!.status).toBe("resolved");
    const t2 = m.threads.find((t) => t.uid === "t2t2t2t2t2")!;
    expect(t2.id).toBe(2);
    expect(t2.draft).toBe(false);
    expect(m.rounds.map((x) => x.uid)).toEqual(["r1r1r1r1r1", "r2r2r2r2r2", "r3r3r3r3r3"]);
    const r3 = m.rounds.at(-1)!;
    expect(r3.threadIds).toEqual([t2.id]);
    expect(r3.commentRefs).toEqual([[t1.id, t1.comments.find((c) => c.uid === "cbcbcbcbcb")!.id]]);
    const ids = [...m.rounds.map((x) => x.id), ...m.threads.flatMap((t) => t.comments.map((c) => c.id))];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("orders the items written together by uid, the same way on every machine", () => {
    const a = review();
    const t = addThread(a, { uid: "tttttttttt", author: claude, at: at(1), body: "x" });
    const b = reviewFromSnapshot(2, snap(a));
    addReply(a, t, { uid: "aaaaaaaaaa", author: human, at: at(5), action: "resolve" });
    addReply(a, t, { uid: "zzzzzzzzzz", author: human, at: at(5), action: "reopen", body: "Not this one" });
    const ab = mergeSnapshot(b, snap(a));
    expect(ab.threads[0]!.comments.map((c) => c.action ?? "")).toEqual(["", "resolve", "reopen"]);
    expect(ab.threads[0]!.status).toBe("open");
    expect(contentKey(mergeSnapshot(a, snap(b)))).toBe(contentKey(ab));
  });

  it("recomputes the status in date order, not arrival order", () => {
    const a = review();
    const t = addThread(a, { uid: "t1t1t1t1t1", author: claude, at: at(1), body: "x" });
    const b = reviewFromSnapshot(2, snap(a));
    addReply(a, t, { author: claude, at: at(9), action: "reopen", body: "Still broken" });
    addReply(b, b.threads[0]!, { author: codex, at: at(5), action: "fixed" });
    expect(mergeSnapshot(a, snap(b)).threads[0]!.status).toBe("open");
    expect(mergeSnapshot(b, snap(a)).threads[0]!.status).toBe("open");
  });

  it("keeps the most recent metadata (metaAt)", () => {
    const { a, b } = diverge();
    expect(mergeSnapshot(a, snap(b)).title).toBe("Escaped CSV export");
    expect(mergeSnapshot(b, snap(a)).title).toBe("Escaped CSV export");
    a.state = "closed";
    a.metaAt = at(8);
    const m = mergeSnapshot(b, snap(a));
    expect([m.title, m.state, m.metaAt]).toEqual(["Export CSV", "closed", at(8)]);
    b.metaAt = at(8);
    expect(mergeSnapshot(a, snap(b)).title).toBe(mergeSnapshot(b, snap(a)).title);
  });

  it("unions revisions by sha and renumbers local references", () => {
    const a = review();
    const b = reviewFromSnapshot(3, snap(a));
    a.revisions.push({ n: 2, head: H3, base: B0, at: at(30) });
    const ta = addThread(a, { uid: "tatatatata", author: claude, at: at(31), body: "on H3", revision: 2 });
    addRound(a, { uid: "rarararara", author: claude, at: at(31), threads: [ta] });
    a.manifests.push({ n: 1, uid: "mamamamama", revision: 2, at: at(32), author: codex, data: { version: 1, summary: "s" } });
    b.revisions.push({ n: 2, head: H2, base: B0, at: at(20) });
    addThread(b, { uid: "tbtbtbtbtb", author: human, at: at(21), body: "on H2", revision: 2 });

    const m = mergeSnapshot(a, snap(b));
    expect(m.revisions.map((v) => [v.n, v.head])).toEqual([
      [1, H1],
      [2, H2],
      [3, H3],
    ]);
    expect(m.threads.find((t) => t.uid === "tatatatata")!.revision).toBe(3);
    expect(m.threads.find((t) => t.uid === "tbtbtbtbtb")!.revision).toBe(2);
    expect(m.rounds[0]!.revision).toBe(3);
    expect(m.manifests[0]!.revision).toBe(3);
    const c = reviewFromSnapshot(4, snap(a));
    c.revisions = [c.revisions[0]!, { n: 2, head: H3, base: B0, at: at(35) }];
    expect(mergeSnapshot(c, snap(a)).revisions.map((v) => [v.head, v.at])).toEqual([
      [H1, at(0)],
      [H3, at(30)],
    ]);
  });

  it("keeps a branch that went back to an already seen head as a separate revision", () => {
    const a = review();
    a.revisions.push({ n: 2, head: H2, base: B0, at: at(10) }, { n: 3, head: H1, base: B0, at: at(20) });
    const b = reviewFromSnapshot(2, snap(a));
    expect(b.revisions.map((v) => v.head)).toEqual([H1, H2, H1]);
    expect(contentKey(mergeSnapshot(a, snap(b)))).toBe(contentKey(a));
  });

  it("is idempotent", () => {
    const { a, b } = diverge();
    const once = mergeSnapshot(a, snap(b));
    const twice = mergeSnapshot(once, snap(b));
    expect(local(twice)).toBe(local(once));
    expect(local(mergeSnapshot(once, snap(once)))).toBe(local(once));
  });

  it("does not depend on the import order", () => {
    const { a, b } = diverge();
    const c = reviewFromSnapshot(9, snap(a));
    c.revisions.push({ n: 2, head: H2, base: B0, at: at(2) });
    c.manifests.push({ n: 1, uid: "mcmcmcmcmc", revision: 2, at: at(2), author: codex, data: { version: 1, summary: "C" } });
    const base = review();
    const ab = mergeSnapshot(mergeSnapshot(mergeSnapshot(base, snap(a)), snap(b)), snap(c));
    const cba = mergeSnapshot(mergeSnapshot(mergeSnapshot(base, snap(c)), snap(b)), snap(a));
    const bac = mergeSnapshot(mergeSnapshot(mergeSnapshot(base, snap(b)), snap(a)), snap(c));
    expect(contentKey(cba)).toBe(contentKey(ab));
    expect(contentKey(bac)).toBe(contentKey(ab));
    const a2 = mergeSnapshot(a, snap(b));
    const b2 = mergeSnapshot(b, snap(a));
    expect(contentKey(a2)).toBe(contentKey(b2));
    expect(a2.threads.map((t) => [t.uid, t.status]).sort()).toEqual(b2.threads.map((t) => [t.uid, t.status]).sort());
  });

  it("keeps local drafts and their effect on the status", () => {
    const { a, b } = diverge();
    const t1 = a.threads[0]!;
    const draft = addReply(a, t1, { author: claude, at: at(4), body: "Not yet", action: "reopen", draft: true });
    const draftThread = addThread(a, { uid: "dtdtdtdtdt", author: claude, at: at(4), body: "In progress", draft: true });
    const m = mergeSnapshot(a, snap(b));
    const mt1 = m.threads.find((t) => t.uid === t1.uid)!;
    expect(mt1.comments.at(-1)).toMatchObject({ uid: draft.uid, draft: true });
    expect(mt1.status).toBe("open");
    expect(mt1.comments.at(-1)!.prevStatus).toBe("resolved");
    expect(m.threads.find((t) => t.uid === draftThread.uid)).toMatchObject({ draft: true, id: draftThread.id });
    expect(contentKey(m)).toBe(contentKey(mergeSnapshot(b, snap(a))));
  });

  it("rejects the snapshot of another review", () => {
    const a = review();
    const other = { ...snap(a), review: { ...snap(a).review, uid: "zzzzzzzzzz" } };
    expect(() => mergeSnapshot(a, other)).toThrow(SyncError);
  });
});

describe("participants and relaunch", () => {
  const owner: Participant = { pid: "pownerpown", role: "owner", name: "owner", agent: true, joinedAt: at(0) };
  const rev1: Participant = { pid: "prevaprevb", role: "reviewer", name: "reviewer 1", agent: true, joinedAt: at(1) };
  const rev2: Participant = { pid: "prevcprevd", role: "reviewer", name: "reviewer 2", agent: true, joinedAt: at(2) };

  it("brings a raised round limit and a removed reviewer from another machine, as one rounds event", () => {
    const a = review();
    a.participants = [owner, rev1, rev2];
    const before = marks([a]);
    const b = structuredClone(a);
    b.maxRounds = 6;
    b.participants[2] = { ...rev2, stopped: { at: at(9), reason: "removed" } };
    const s = parseSnapshot(snapshotFiles(snap(b)));
    expect(s.review.participants[2]!.stopped).toEqual({ at: at(9), reason: "removed" });
    expect(counted(b, b.participants[2]!)).toBe(false);
    expect(importEvents(before, [b])[0]!.send).toEqual([{ event: "rounds", maxRounds: 6, reviewers: [], removed: [rev2.pid] }]);
    expect(importEvents(marks([b]), [b])[0]!.send).toEqual([]);
  });

  it("shares the auto-approval, and the latest change of it wins", () => {
    const a = review();
    a.autoApprove = true;
    a.metaAt = at(5);
    const s = parseSnapshot(snapshotFiles(snap(a)));
    expect(s.review.autoApprove).toBe(true);
    expect(reviewFromSnapshot(3, s).autoApprove).toBe(true);
    expect(parseSnapshot(snapshotFiles(snap(review()))).review).not.toHaveProperty("autoApprove");
    const b = review();
    b.metaAt = at(9);
    mergeInto(a, parseSnapshot(snapshotFiles(snap(b))));
    expect(a.autoApprove).toBeUndefined();
  });

  it("shares the pull request, and the first one recorded wins on every side", () => {
    const a = review();
    a.pr = { url: "https://github.com/acme/app/pull/7", at: at(5) };
    const s = parseSnapshot(snapshotFiles(snap(a)));
    expect(s.review.pr).toEqual(a.pr);
    expect(reviewFromSnapshot(3, s).pr).toEqual(a.pr);
    expect(parseSnapshot(snapshotFiles(snap(review()))).review).not.toHaveProperty("pr");
    const b = review();
    b.pr = { url: "https://github.com/acme/app/pull/8", at: at(9) };
    mergeInto(b, s);
    expect(b.pr).toEqual(a.pr);
    mergeInto(a, parseSnapshot(snapshotFiles(snap(review()))));
    expect(a.pr).toEqual({ url: "https://github.com/acme/app/pull/7", at: at(5) });
  });

  it("exports participants and the relaunch, with the authors' pid", () => {
    const a = review();
    a.participants = [rev1, owner];
    a.relaunchedAt = at(9);
    const t = addThread(a, { uid: "taaaaaaaaa", author: { name: "reviewer 1", agent: true, pid: rev1.pid }, at: at(3), body: "x" });
    addRound(a, { uid: "raaaaaaaaa", author: { name: "reviewer 1", agent: true, pid: rev1.pid }, at: at(3), threads: [t] });
    const s = parseSnapshot(snapshotFiles(snap(a)));
    expect(s.review.participants.map((p) => p.pid)).toEqual([owner.pid, rev1.pid]);
    expect(s.review.relaunchedAt).toBe(at(9));
    expect(s.threads[0]!.author).toEqual({ name: "reviewer 1", agent: true, pid: rev1.pid });
    expect(s.rounds[0]!.author.pid).toBe(rev1.pid);
    const b = reviewFromSnapshot(3, s);
    expect(b.participants).toEqual([owner, { ...rev1, stopped: { at: at(9), reason: "relaunched" } }]);
    expect(b.relaunchedAt).toBe(at(9));
    const files = snapshotFiles(snap(review()));
    const meta = JSON.parse(files.get("review.json")!);
    delete meta.participants;
    files.set("review.json", JSON.stringify(meta));
    expect(parseSnapshot(files).review.participants).toEqual([]);
    const bad = snapshotFiles(snap(a));
    bad.set("review.json", JSON.stringify({ ...JSON.parse(bad.get("review.json")!), participants: [{ ...owner, role: "boss" }] }));
    expect(() => parseSnapshot(bad)).toThrow(SyncError);
  });

  it("unions participants by pid, keeps the oldest stop and the most recent relaunch", () => {
    const a = review();
    a.participants = [owner, { ...rev1, stopped: { at: at(5), reason: "stopped" } }];
    a.relaunchedAt = at(4);
    const b = review();
    b.participants = [owner, { ...rev1, stopped: { at: at(7), reason: "relaunched" } }, rev2];
    b.relaunchedAt = at(7);
    const ab = mergeSnapshot(a, snap(b));
    const ba = mergeSnapshot(b, snap(a));
    for (const m of [ab, ba]) {
      expect(m.participants.map((p) => p.pid)).toEqual([owner.pid, rev1.pid, rev2.pid]);
      expect(m.participants[1]!.stopped).toEqual({ at: at(5), reason: "stopped" });
      expect(m.relaunchedAt).toBe(at(7));
    }
    expect(contentKey(ab)).toBe(contentKey(ba));
    const c = review();
    c.participants = [owner, rev1];
    expect(mergeSnapshot(ab, snap(c)).participants[1]!.stopped).toEqual({ at: at(5), reason: "stopped" });
    expect(mergeSnapshot(c, snap(ab)).participants[1]!.stopped).toEqual({ at: at(5), reason: "stopped" });
  });

  it("on merge, stops the reviewers their machine let join before the relaunch, without comparing clocks", () => {
    const a = review();
    a.participants = [owner, rev1];
    a.relaunchedAt = at(9);
    const late: Participant = { ...rev2, joinedAt: at(8), knownRelaunch: at(9) };
    const before: Participant = { pid: "prevepreve", role: "reviewer", name: "reviewer 3", agent: true, joinedAt: at(3) };
    const b = review();
    b.participants = [owner, late, before];
    b.relaunchedAt = at(9);
    expect(parseSnapshot(snapshotFiles(snap(b))).review.participants.find((p) => p.pid === late.pid)!.knownRelaunch).toBe(at(9));
    const ab = mergeSnapshot(a, snap(b));
    const ba = mergeSnapshot(b, snap(a));
    for (const m of [ab, ba]) {
      const by = (pid: string) => m.participants.find((p) => p.pid === pid)!;
      expect(by(late.pid).stopped).toBeUndefined();
      expect(by(late.pid).knownRelaunch).toBe(at(9));
      expect(counted(m, by(late.pid))).toBe(true);
      expect(by(before.pid).stopped).toEqual({ at: at(9), reason: "relaunched" });
      expect(by(rev1.pid).stopped).toEqual({ at: at(9), reason: "relaunched" });
    }
    expect(contentKey(ab)).toBe(contentKey(ba));
    const c = review();
    c.participants = [owner];
    c.relaunchedAt = at(12);
    expect(mergeSnapshot(ab, snap(c)).participants.find((p) => p.pid === late.pid)!.stopped).toEqual({ at: at(12), reason: "relaunched" });
  });

  it("tells apart two same-name participants from two machines, the same way everywhere", () => {
    const a = review();
    a.participants = [owner, rev1];
    const b = review();
    b.participants = [owner, { ...rev2, name: "Reviewer 1" }];
    const ab = mergeSnapshot(a, snap(b));
    const ba = mergeSnapshot(b, snap(a));
    for (const m of [ab, ba]) expect(m.participants.map((p) => p.name)).toEqual(["owner", "reviewer 1", `Reviewer 1 (${rev2.pid.slice(0, 4)})`]);
    expect(contentKey(ab)).toBe(contentKey(ba));
    expect(mergeSnapshot(ab, snap(ba)).participants.map((p) => p.name)).toEqual(ab.participants.map((p) => p.name));
    expect(mergeSnapshot(ab, snap(b)).participants.map((p) => p.name)).toEqual(ab.participants.map((p) => p.name));
  });
});

describe("general threads and missions", () => {
  const owner: Participant = { pid: "pownerpown", role: "owner", name: "owner", agent: true, joinedAt: at(0) };
  const rev1: Participant = { pid: "prevaprevb", role: "reviewer", name: "ui", agent: true, joinedAt: at(1), mission: "Test the whole UI." };

  it("round-trips a thread on the whole review and a reviewer's mission", () => {
    const a = review();
    a.participants = [owner, rev1];
    const t = addThread(a, { uid: "tgtgtgtgtg", author: { name: "ui", agent: true, pid: rev1.pid }, at: at(2), body: "The page freezes." });
    Object.assign(t, { path: "", start: 0, end: 0, sha: "", snippet: [], target: { type: "review" } });
    addRound(a, { uid: "rgrgrgrgrg", author: { name: "ui", agent: true, pid: rev1.pid }, at: at(2), threads: [t] });
    const s = parseSnapshot(snapshotFiles(snap(a)));
    expect(s.threads[0]).toMatchObject({ target: { type: "review" }, path: "", sha: "" });
    expect(s.review.participants[1]).toEqual(rev1);
    const b = reviewFromSnapshot(4, s);
    expect(b.threads[0]).toMatchObject({ target: { type: "review" }, status: "open" });
    expect(b.participants[1]!.mission).toBe("Test the whole UI.");
    expect(contentKey(mergeSnapshot(b, snap(a)))).toBe(contentKey(b));
    const bad = snapshotFiles(snap(a));
    const meta = JSON.parse(bad.get("review.json")!);
    bad.set("review.json", JSON.stringify({ ...meta, participants: [owner, { ...rev1, mission: 3 }] }));
    expect(() => parseSnapshot(bad)).toThrow(/mission must be a string/);
    bad.set("review.json", JSON.stringify({ ...meta, participants: [owner, { ...rev1, mission: "  " }] }));
    expect(parseSnapshot(bad).review.participants[1]!.mission).toBeUndefined();
  });

  it("keeps a reviewer's mission whatever the merge order", () => {
    const a = review();
    a.participants = [owner, rev1];
    const b = review();
    const { mission: _, ...without } = rev1;
    b.participants = [owner, without];
    for (const m of [mergeSnapshot(a, snap(b)), mergeSnapshot(b, snap(a))]) expect(m.participants[1]!.mission).toBe("Test the whole UI.");
    expect(contentKey(mergeSnapshot(a, snap(b)))).toBe(contentKey(mergeSnapshot(b, snap(a))));
  });
});
