import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agents, PublishError, type CreateResult } from "../src/core/agents.ts";
import { buildContext } from "../src/core/context.ts";
import { KEY, parseNotify, type KeyRef } from "../src/core/keys.ts";
import { formatTarget, parseTarget, targetExists, targetLabel, targetSection, toTarget } from "../src/core/manifest.ts";
import type { Actor, Notify } from "../src/core/model.ts";
import { ReviewError, Reviews } from "../src/core/reviews.ts";
import { exportReview, mergeInto, parseSnapshot, reviewFromSnapshot, snapshotFiles, type Snapshot } from "../src/core/sync.ts";
import { lines, repoFixture, type Repo } from "./helpers.ts";

const notify: Notify = { kind: "url", url: "http://127.0.0.1:9/hook" };
const human: Actor = { name: "Human Test", agent: false };
const manifest = {
  version: 1,
  review: "code",
  summary: "Exports the list as CSV.",
  components: [{ id: "csv", name: "Export CSV", status: "added", files: ["src/**"] }],
};

let repo: Repo;
let scratch: string;
let reviews: Reviews;
let agents: Agents;

const csvRepo = repoFixture((r) => {
  r.write("src/csv.ts", lines(20));
  r.commit("init");
  r.git("checkout", "-q", "-b", "feat/csv");
  r.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(',')\n"));
  r.commit("feat: csv");
});

beforeEach(() => {
  repo = csvRepo();
  scratch = mkdtempSync(join(tmpdir(), "lr-agents-"));
  reviews = new Reviews(repo.dir);
  agents = new Agents(reviews);
});
afterEach(() => {
  repo.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

const create = (payload: unknown = { title: "Export CSV", autoApprove: true, manifest }): CreateResult => agents.create({ payload, baseDir: scratch, notify });
const ownerRef = (c: CreateResult) => agents.key(c.key);
const join_ = (c: CreateResult, name?: string) => agents.startReviewing(c.review.uid, { kind: "owner" }, name);
const fresh = (ref: KeyRef) => agents.key(ref.key);
/** The owner's publications here keep their manifest unless a test sends one (the rule has its own tests). */
const unchanged = (ref: KeyRef, payload: unknown) =>
  ref.participant.role === "owner" && payload && typeof payload === "object" && !("manifest" in payload) && !("manifestUnchanged" in payload) ? { ...payload, manifestUnchanged: true } : payload;
const publish = (ref: KeyRef, payload: unknown, opts: { branch?: string } = {}) => agents.publish(fresh(ref), unchanged(ref, payload), scratch, opts);
const summary = (ref: KeyRef) => reviews.summary(reviews.get(ref.review.id));

function issues(fn: () => unknown): { path: string; message: string }[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof PublishError) return e.errors;
    throw e;
  }
  throw new Error("publication accepted");
}

function refused(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof ReviewError) return e.message;
    throw e;
  }
  throw new Error("command accepted");
}

describe("keys and contacts", () => {
  it("gives keys in the right format, saved in local.json with the contact", () => {
    const c = create();
    expect(c.key).toMatch(KEY);
    expect(c.key.startsWith(`${c.review.uid}.${c.participant.pid}.`)).toBe(true);
    const local = JSON.parse(readFileSync(reviews.store.localFile, "utf8"));
    expect(local.keys[c.key]).toEqual({ review: c.review.uid, pid: c.participant.pid, notify, delivery: { lastOk: null, lastError: null } });
    expect(c.review.participants).toEqual([expect.objectContaining({ role: "owner", name: "owner", agent: true, pid: c.participant.pid })]);
    expect(readFileSync(join(reviews.store.reviewsDir, `${c.review.id}.json`), "utf8")).not.toContain(c.key.split(".")[2]);
    expect(readFileSync(join(reviews.store.reviewsDir, `${c.review.id}.json`), "utf8")).not.toContain("127.0.0.1:9");
  });

  it("refuses an invalid key, one unknown here, an inconsistent one or one of another review", () => {
    const c = create();
    expect(refused(() => agents.key(undefined))).toContain("--key is required");
    expect(refused(() => agents.key("abc"))).toContain("Invalid key");
    expect(refused(() => agents.key(`${c.review.uid}.${c.participant.pid}.aaaaaaaaaa`))).toBe(
      "Unknown key here: it was created on another machine or in another repository (run lr from inside the repository of the review).",
    );
    repo.git("checkout", "-q", "-b", "feat/b", "main");
    repo.write("b.ts", "b\n");
    repo.commit("b");
    const other = create({ title: "B", manifest });
    reviews.store.updateLocal((d) => {
      d.keys[`${c.review.uid}.${other.participant.pid}.bbbbbbbbbb`] = { review: c.review.uid, pid: other.participant.pid, notify, delivery: { lastOk: null, lastError: null } };
      d.keys[`${c.review.uid}.${c.participant.pid}.cccccccccc`] = { review: other.review.uid, pid: c.participant.pid, notify, delivery: { lastOk: null, lastError: null } };
    });
    expect(refused(() => agents.key(`${c.review.uid}.${other.participant.pid}.bbbbbbbbbb`))).toContain("Key of another review");
    expect(refused(() => agents.key(`${c.review.uid}.${c.participant.pid}.cccccccccc`))).toContain("Inconsistent key");
    expect(agents.key(other.key).review.id).toBe(other.review.id);
  });

  it("reads url:, cmd: and owner contacts, and refuses the rest", () => {
    expect(parseNotify("url:https://example.invalid/x", "owner")).toEqual({ kind: "url", url: "https://example.invalid/x" });
    expect(parseNotify(" cmd:notify-send {message} ", "reviewer")).toEqual({ kind: "cmd", command: "notify-send {message}" });
    expect(parseNotify("owner", "reviewer")).toEqual({ kind: "owner" });
    expect(() => parseNotify("owner", "owner")).toThrow(/for reviewers only/);
    expect(() => parseNotify(undefined, "owner")).toThrow(/--notify is required/);
    expect(() => parseNotify("none", "reviewer")).toThrow(/does not exist/);
    expect(() => parseNotify("url:ftp://x", "owner")).toThrow(/http/);
    expect(() => parseNotify("cmd:", "owner")).toThrow(/expects a command/);
    expect(() => parseNotify("mail:x", "owner")).toThrow(/Invalid --notify contact/);
  });

  it("infers the role from the key and refuses the other role's fields", () => {
    const c = create();
    const r = join_(c);
    expect(issues(() => publish(ownerRef(c), { verdict: "approve", publication: 1, message: "x" }))).toEqual([
      { path: "verdict", message: "reviewers only; this key is the owner's" },
      { path: "publication", message: "reviewers only; this key is the owner's" },
    ]);
    expect(issues(() => publish(r, { publication: 1, verdict: "approve", manifest, message: "x" }))).toEqual([
      { path: "manifest", message: "owner only; this key is a reviewer's" },
      { path: "message", message: "owner only; this key is a reviewer's" },
    ]);
    expect(issues(() => publish(ownerRef(c), { title: "x", bogus: 1 })).map((e) => e.path)).toEqual(["title", "bogus"]);
  });
});

describe("lr publish: creation", () => {
  it("creates the review of the current branch with the default base and the first publication", () => {
    const c = create({ title: " Export CSV ", description: "Why.", manifest });
    expect(c.baseDefaulted).toBe(true);
    const r = c.review;
    expect(r).toMatchObject({ title: "Export CSV", description: "Why.", head: "feat/csv", base: "main", author: { name: "owner", agent: true, pid: c.participant.pid } });
    expect(r.manifests).toHaveLength(1);
    expect(r.rounds).toEqual([expect.objectContaining({ role: "author", revision: 1, author: { name: "owner", agent: true, pid: c.participant.pid } })]);
    expect(summary(ownerRef(c))).toMatchObject({ round: 1, published: 1, unpublishedCommits: 0, readyForPr: false, owner: { name: "owner" } });
  });

  it("refuses a detached HEAD, the base branch and an already open review", () => {
    repo.git("checkout", "-q", "--detach");
    expect(refused(() => create())).toContain("HEAD is detached");
    repo.git("checkout", "-q", "main");
    expect(refused(() => create())).toContain("You are on main, which is the base");
    repo.git("checkout", "-q", "feat/csv");
    const c = create();
    const msg = refused(() => create());
    expect(msg).toContain(`A review is already open on feat/csv: #${c.review.id} (uid ${c.review.uid})`);
    expect(msg).toContain("Use its owner's key");
  });

  it("lists every error without saving anything", () => {
    const errs = issues(() => create({ base: "nope", manifest: { version: 1, summary: 3 }, replies: [], verdict: "approve" }));
    expect(errs.map((e) => e.path)).toEqual(["replies", "verdict", "title", "base", "manifest.review", "manifest.summary"]);
    expect(issues(() => create({ title: "x", autoApprove: "yes", manifest }))).toEqual([
      { path: "autoApprove", message: 'expected true or false (got: "yes"): true only when the user said they will not review' },
    ]);
    expect(reviews.list()).toEqual([]);
    expect(reviews.store.readLocal().keys).toEqual({});
  });
});

describe("review type", () => {
  it("refuses symbols in an architecture review and a code review with no commit", () => {
    expect(issues(() => create({ title: "x", manifest: { ...manifest, review: "architecture", symbols: [] } })).map((e) => e.path)).toEqual(["manifest.symbols"]);
    repo.git("checkout", "-q", "-b", "plan", "main");
    const errs = issues(() => create({ title: "Plan", manifest }));
    expect(errs).toEqual([{ path: "manifest.review", message: expect.stringContaining("the branch has no commit relative to main") }]);
    const c = create({ title: "Plan", manifest: { ...manifest, review: "architecture" } });
    expect(c.review.rounds[0]!.scope).toBe("architecture");
    expect(summary(ownerRef(c)).notReady).toContain("architecture review");
  });
});

describe("lr publish: owner", () => {
  it("refuses to publish nothing and publishes commits alone", () => {
    const c = create();
    const o = ownerRef(c);
    expect(refused(() => publish(o, {}))).toContain("Nothing to publish");
    repo.write("src/csv.ts", "// header\n" + lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    repo.commit("header");
    expect(summary(o).unpublishedCommits).toBe(1);
    const res = publish(o, {});
    expect(res.role).toBe("owner");
    expect(res.round).toMatchObject({ role: "author", revision: 2 });
    expect(summary(o)).toMatchObject({ round: 2, published: 2, unpublishedCommits: 0 });
  });

  it("asks for an updated manifest, or the owner's word that it still holds, once the code moved past it", () => {
    const c = create();
    const o = ownerRef(c);
    repo.write("src/csv.ts", "// header\n" + lines(20));
    repo.commit("header");
    const direct = (payload: unknown) => agents.publish(fresh(o), payload, scratch);
    const missing = issues(() => direct({ message: "Fix." }));
    expect(missing).toHaveLength(1);
    expect(missing[0]!.path).toBe("manifest");
    expect(missing[0]!.message).toMatch(/^the code changed since your manifest \(written for revision 1, [0-9a-f]{8}\)\. Send an updated "manifest"/);
    expect(missing[0]!.message).toContain('or "manifestUnchanged": true when its summary, components and symbols still describe the code you publish');
    expect(issues(() => direct({ manifestUnchanged: false }))).toContainEqual({ path: "manifestUnchanged", message: "expected true (got: false): leave it out otherwise" });
    expect(issues(() => direct({ manifest, manifestUnchanged: true })).map((x) => x.path)).toEqual(["manifestUnchanged"]);
    expect(direct({ manifestUnchanged: true }).round).toMatchObject({ role: "author", revision: 2 });
    // Replies alone, with no new commit, need neither.
    expect(refused(() => direct({}))).toContain("Nothing to publish");
    repo.write("src/csv.ts", "// header 2\n" + lines(20));
    repo.commit("header 2");
    expect(direct({ manifest }).round).toMatchObject({ role: "author", revision: 3 });
    // A reviewer cannot send it.
    const rev = join_(c);
    expect(issues(() => agents.publish(agents.key(rev.key), { publication: 3, verdict: "approve", manifestUnchanged: true }, scratch)).map((x) => x.path)).toContain("manifestUnchanged");
  });

  it("refuses another branch without --branch and links it with it", () => {
    const c = create();
    repo.git("checkout", "-q", "-b", "feat/b");
    repo.write("src/csv.ts", lines(21));
    repo.commit("b");
    expect(refused(() => publish(ownerRef(c), {}))).toBe("The review tracks feat/csv, you are on feat/b: run again with --branch feat/b to link it.");
    expect(refused(() => publish(ownerRef(c), {}, { branch: "feat/csv" }))).toContain("you are on feat/b");
    const res = publish(ownerRef(c), { message: "Branch renamed." }, { branch: "feat/b" });
    expect(res).toMatchObject({ role: "owner", linked: "feat/b" });
    expect(reviews.get(c.review.id)).toMatchObject({ head: "feat/b" });
    expect(res.round.revision).toBe(2);
  });

  it("lets the owner publish past the round limit, without asking the reviewers who used their rounds", () => {
    const c = create();
    reviews.store.update(c.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    const a = join_(c);
    const b = join_(c, "reviewer 2");
    publish(a, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }] });
    const t = reviews.get(c.review.id).threads.at(-1)!;
    publish(b, { publication: 1, verdict: "comment", body: "A question.", comments: [{ path: "src/csv.ts", line: 6, kind: "question", body: "Why?" }] });
    const q = reviews.get(c.review.id).threads.at(-1)!;
    expect(summary(ownerRef(c)).needsHuman).toBe("round limit reached: reviewer 1, reviewer 2 used their 1 round without approving");
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = escaped\n"));
    const fix = repo.commit("fix");
    const replies = [{ thread: `T${t.id}`, action: "fixed", commit: fix, body: "Escaped." }, { thread: `T${q.id}`, body: "Because." }];
    expect(publish(ownerRef(c), { replies }).round.role).toBe("author");
    expect(buildContext(reviews, ownerRef(c)).data.next.text).toMatch(/^Human decision needed: round limit reached/);
    const next = buildContext(reviews, fresh(a)).data.next;
    expect(next.text).toBe("No review is asked of you on publication 2 for now: send nothing and end your turn. The owner relaunches you if the human asks you to go on.");
    const seen = buildContext(reviews, fresh(a));
    expect(seen.data.summary.needsHuman).toBe("the human decides how the review goes on");
    expect(seen.markdown).toContain("- Human decision: the human decides how the review goes on");
    expect(seen.markdown).not.toMatch(/round limit|1 round/);
    expect(refused(() => publish(a, { publication: 2, verdict: "approve", replies: [{ thread: `T${t.id}`, action: "resolve" }] }))).toBe(
      "No review is asked of you for now: send nothing and end your turn. You will be notified if the human asks you to go on.",
    );
  });

  it("raising the round limit keeps the reviewers chosen by the human and removes the others", () => {
    const c = create();
    reviews.store.update(c.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    const a = join_(c);
    const b = join_(c, "reviewer 2");
    const done = join_(c, "reviewer 3");
    publish(a, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }] });
    const t = reviews.get(c.review.id).threads.at(-1)!;
    publish(b, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 6, kind: "fix", body: "Off by one." }] });
    publish(done, { publication: 1, verdict: "approve" });
    const id = c.review.id;
    expect(() => reviews.raiseRounds(id, 1, [a.participant.pid])).toThrow("The new round limit must be an integer above 1.");
    expect(() => reviews.raiseRounds(id, 2, [])).toThrow("Keep at least one reviewer, or relaunch the reviewers instead.");
    expect(() => reviews.raiseRounds(id, 2, [done.participant.pid])).toThrow(/no longer wait for a review/);
    expect(reviews.raiseRounds(id, 2, [a.participant.pid]).removed).toEqual([b.participant.pid]);
    const s = summary(ownerRef(c));
    expect(s.reviewers.map((x) => [x.name, x.state, x.counted])).toEqual([
      ["reviewer 1", "active", true],
      ["reviewer 2", "removed", false],
      ["reviewer 3", "active", true],
    ]);
    expect(s.needsHuman).toBeNull();
    expect(s.notReady).toMatch(/^reviewer 1 requests changes; 1 blocking thread/);
    expect(s.reviewers.find((x) => x.name === "reviewer 2")!.blocking).toHaveLength(1);
    expect(reviews.view(id, human).threads.map((x) => [x.author.name, x.authorRemoved ?? false])).toEqual([
      ["reviewer 1", false],
      ["reviewer 2", true],
    ]);
    expect(refused(() => publish(b, { publication: 1, verdict: "approve" }))).toContain("You are no longer reviewing this review (removed by the human)");
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = escaped\n"));
    const fix = repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: `T${t.id}`, action: "fixed", commit: fix, body: "Escaped." }] });
    expect(buildContext(reviews, fresh(a)).data.next.text).toMatch(/^Review publication 2/);
    publish(a, { publication: 2, verdict: "approve", replies: [{ thread: `T${t.id}`, action: "resolve", body: "OK." }] });
    expect(summary(ownerRef(c)).reviewers.find((x) => x.name === "reviewer 1")!.rounds).toBe(1);
    expect(summary(ownerRef(c)).approvedBy).toEqual(["reviewer 1"]);
    publish(done, { publication: 2, verdict: "approve" });
    expect(summary(ownerRef(c))).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 1", "reviewer 3"] });
    repo.write("src/csv.ts", lines(21));
    repo.commit("more");
    publish(ownerRef(c), { message: "More." });
    expect(summary(ownerRef(c))).toMatchObject({ readyForPr: false, approvedBy: [] });
    const ctx = buildContext(reviews, fresh(a));
    expect(ctx.data.next.text).toMatch(/^You approved publication 2; publication 3 changed the code: check it again/);
    expect(ctx.data.summary).not.toHaveProperty("maxRounds");
    expect(ctx.data.reviewers.every((x) => !("rounds" in x))).toBe(true);
    expect(ctx.data.summary.reviewers.every((x) => !("rounds" in x))).toBe(true);
    expect(buildContext(reviews, ownerRef(c)).data.summary.maxRounds).toBe(2);
  }, 30_000);

  it("replies to threads: fixed with the commit, dispute with the reason, plain reply", () => {
    const c = create();
    const r = join_(c);
    publish(r, {
      publication: 1,
      verdict: "changes",
      comments: [
        { path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." },
        { path: "src/csv.ts", line: 6, kind: "suggest", body: "Shorter." },
        { target: "@summary", kind: "question", body: "What about the encoding?" },
      ],
    });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix");
    const errs = issues(() =>
      publish(ownerRef(c), {
        replies: [
          { thread: "T1", action: "resolve" },
          { thread: "T9", body: "x" },
          { thread: "T2", action: "dispute" },
          { thread: "T3", commit: "abc" },
          { thread: "T2", action: "fixed", commit: "0000000" },
        ],
      }),
    );
    expect(errs.map((e) => e.path)).toEqual([
      "replies[0].action", "replies[0].body", "replies[1].thread", "replies[2].body", "replies[3].body", "replies[3].commit", "replies[4].thread", "replies[4].commit",
    ]);
    expect(errs[0]!.message).toContain("for reviewers only");

    const res = publish(ownerRef(c), {
      replies: [
        { thread: "T1", action: "fixed", commit: fix.slice(0, 7), body: "Escaped." },
        { thread: "T2", action: "dispute", body: "Readable as is." },
        { thread: "T3", body: "UTF-8." },
      ],
      message: "Fixes.",
    });
    expect(res).toMatchObject({ role: "owner", replies: 3 });
    const rv = reviews.get(c.review.id);
    expect(rv.threads.map((t) => [t.id, t.status])).toEqual([[1, "fixed"], [2, "disputed"], [3, "open"]]);
    const round = rv.rounds.at(-1)!;
    const sentAt = rv.rounds.find((x) => x.role === "reviewer")!.at;
    expect(rv.threads.map((t) => t.comments.at(-1)!.at)).toEqual([round.at, round.at, round.at]);
    expect(rv.threads.map((t) => t.createdAt)).toEqual([sentAt, sentAt, sentAt]);
    for (const uids of [rv.threads.map((t) => t.uid), rv.threads.map((t) => t.comments[0]!.uid), rv.threads.map((t) => t.comments.at(-1)!.uid)]) {
      expect([...uids].sort()).toEqual(uids);
    }
    expect(rv.threads[0]!.comments[1]).toMatchObject({ action: "fixed", fixedIn: fix, draft: false, author: { pid: c.participant.pid } });
    expect(rv.rounds.at(-1)).toMatchObject({ role: "author", body: "Fixes.", revision: 2 });
    expect(summary(ownerRef(c)).needsHuman).toBe("1 disputed thread to decide");
  });
});

describe("lr publish: reviewer", () => {
  it("anchors comments on the reviewed published revision and carries them over after a publication", () => {
    const c = create();
    const r = join_(c);
    repo.write("src/csv.ts", lines(10, "head") + lines(20).replace("line 5\n", "line 5 = join(',')\n"));
    repo.commit("head");
    publish(ownerRef(c), { message: "Header." });
    const res = publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }] });
    expect(res.role).toBe("reviewer");
    const t = reviews.get(c.review.id).threads[0]!;
    expect(t).toMatchObject({ revision: 1, start: 5, draft: false, author: { pid: r.participant.pid } });
    expect(t.snippet).toEqual([{ line: 5, text: "line 5 = join(',')" }]);
    const ctx = buildContext(reviews, fresh(r)).data;
    expect(ctx.threads[0]).toMatchObject({ id: "T1", path: "src/csv.ts", line: 15, endLine: 15, outdated: false });
    expect(summary(r).reviewers[0]).toMatchObject({ name: "reviewer 1", verdict: null });
  });

  it("refuses an unpublished revision and a stopped reviewer, and lists every error", () => {
    const c = create();
    const r = join_(c);
    repo.write("src/csv.ts", lines(21));
    repo.commit("not published yet");
    expect(reviews.get(c.review.id).revisions).toHaveLength(2);
    const errs = issues(() =>
      publish(r, {
        publication: 2,
        verdict: "maybe",
        comments: [
          { path: "src/csv.ts", line: 0, kind: "fix", body: "x" },
          { path: "src/nope.ts", line: 1, body: "x" },
          { target: "@file:x", kind: "suggest", body: "x" },
          { target: "@summary", line: 3, kind: "suggest", body: "x" },
          "x",
        ],
        replies: [{ thread: "T1", action: "fixed", body: "x" }],
      }),
    );
    expect(errs.map((e) => e.path)).toEqual([
      "publication", "verdict", "comments[4]", "comments[0].line", "comments[1].kind", "comments[2].target", "comments[3].line", "replies[0].thread", "replies[0].action",
    ]);
    expect(errs[0]!.message).toContain("unknown publication 2 (owner's publications: 1 to 1)");
    expect(issues(() => publish(r, { publication: 1, verdict: "comment", comments: [{ path: "src/nope.ts", line: 1, kind: "suggest", body: "x" }] }))).toEqual([
      { path: "comments[0]", message: "src/nope.ts does not exist in feat/csv" },
    ]);
    expect(reviews.get(c.review.id).threads).toEqual([]);
    expect(issues(() => publish(r, {}))).toEqual([
      { path: "publication", message: expect.stringContaining("required") },
      { path: "verdict", message: expect.stringContaining("required") },
    ]);

    agents.stopReviewing(fresh(r));
    expect(refused(() => publish(r, { publication: 1, verdict: "approve" }))).toContain("your key now only accepts lr resume");
    expect(refused(() => agents.stopReviewing(fresh(r)))).toContain("already stopped reviewing");
    expect(refused(() => agents.stopReviewing(ownerRef(c)))).toContain("for reviewers only");
  });

  it("resolves and reopens threads, and refuses a closed review", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }, { path: "src/csv.ts", line: 6, kind: "fix", body: "y" }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "ok" }, { thread: "T2", action: "fixed", body: "ok" }] });
    expect(issues(() => publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", action: "resolve" }, { thread: "T2", action: "reopen" }] }))).toEqual([
      { path: "replies[1].body", message: "expected a non-empty string (got: missing)" },
    ]);
    publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", action: "resolve" }, { thread: "T2", action: "reopen", body: "Still there." }] });
    expect(reviews.get(c.review.id).threads.map((t) => t.status)).toEqual(["resolved", "open"]);
    agents.close(ownerRef(c), false);
    expect(refused(() => publish(r, { publication: 2, verdict: "approve" }))).toContain("is closed");
    expect(refused(() => agents.startReviewing(c.review.uid, notify))).toContain("is closed");
    expect(refused(() => agents.close(r, false))).toContain("for the owner only");
    agents.close(ownerRef(c), true);
    expect(reviews.get(c.review.id).state).toBe("open");
  });

  it("stores what the reviewer checked, refuses invalid checks with their paths, and shows them to the owner and in snapshots", () => {
    const c = create();
    const r = join_(c);
    const errs = issues(() =>
      publish(r, { publication: 1, verdict: "approve", checks: [{ how: "clicked", what: "" }, { how: "ran", what: "tests", why: "x" }] }),
    );
    expect(errs.map((e) => e.path)).toEqual(["checks[0].how", "checks[0].what", "checks[1].why"]);
    expect(errs[0]!.message).toContain("expected one of: read (read the code or the docs), ran");
    expect(issues(() => publish(ownerRef(c), { checks: [] }))).toEqual([{ path: "checks", message: "reviewers only; this key is the owner's" }]);
    expect(reviews.get(c.review.id).rounds.filter((x) => x.role === "reviewer")).toEqual([]);

    const checks = [
      { how: "ran", what: "npm test", result: "12 pass" },
      { how: "browser", what: "the export at 390px" },
    ];
    publish(r, { publication: 1, verdict: "approve", body: "Ran it.", checks });
    const round = reviews.get(c.review.id).rounds.at(-1)!;
    expect(round.checks).toEqual(checks);
    const owner = buildContext(reviews, ownerRef(c)).markdown;
    expect(owner).toContain("Checked:\n\n- **ran**: npm test → 12 pass\n- **browser**: the export at 390px\n\nRan it.");

    const s = exportReview(reviews.get(c.review.id));
    expect(s.rounds.at(-1)!.checks).toEqual(checks);
    // Through the shared files, as another machine reads them; an entry it cannot read is dropped, not the round.
    const files = snapshotFiles(s);
    const path = [...files.keys()].find((p) => files.get(p)!.includes('"checks"'))!;
    const raw = JSON.parse(files.get(path)!);
    raw.checks.push({ how: "guessed", what: "x" });
    files.set(path, JSON.stringify(raw));
    const copy = reviewFromSnapshot(9, parseSnapshot(files, s.media));
    expect(copy.rounds.find((x) => x.uid === round.uid)!.checks).toEqual(checks);
  });

  it("lists the diagrams with their target and unproven parts, to check against the code", () => {
    const diagrams = [
      {
        id: "export", title: "Exporting", kind: "flow",
        nodes: [
          { id: "click", label: "User clicks Export", status: "unchanged", type: "human" },
          { id: "build", label: "Build rows", status: "added", proofs: ["e2e"] },
          { id: "write", status: "added" },
        ],
        edges: [
          { from: "click", to: "build", status: "unchanged" },
          { from: "build", to: "write", label: "rows", status: "added" },
        ],
      },
      { id: "model", title: "Rows", nodes: [{ id: "Row", status: "unchanged" }] },
    ];
    const proofs = [{ id: "e2e", kind: "command", title: "lr export runs end to end", command: "lr export --csv" }];
    const c = create({ title: "Export CSV", manifest: { ...manifest, proofs, diagrams } });
    const reviewer = buildContext(reviews, join_(c));
    expect(reviewer.markdown).toContain("## Diagrams (2)");
    expect(reviewer.markdown).toContain("Check each one against the code");
    expect(reviewer.markdown).toContain("- **export** (flow, comment on `@diagram:export`): Exporting · unproven: write; Build rows → write (rows)");
    expect(reviewer.markdown).toContain("- **model** (data, comment on `@diagram:model`): Rows\n");
    expect(reviewer.data.diagrams[1]!.unproven).toBeNull();
    expect(reviewer.data.diagrams[0]).toEqual({ id: "export", title: "Exporting", kind: "flow", target: "@diagram:export", unproven: ["write", "Build rows → write (rows)"] });
    expect(buildContext(reviews, ownerRef(c)).markdown).toContain("Give an unproven part its evidence");
  });

  it("stores the proofs a reviewer reproduced, refuses unknown ones, and lists them in the contexts and snapshots", () => {
    const proofs = [
      { id: "red-green", kind: "test", title: "The export keeps the accents", test: { path: "tests/csv.test.ts", name: "keeps accents" }, base: { result: "fail", output: "Expected é" }, head: { result: "pass" } },
      { id: "e2e", kind: "command", title: "lr export runs end to end", command: "lr export --csv", output: "12 rows" },
    ];
    const c = create({ title: "Export CSV", autoApprove: true, manifest: { ...manifest, proofs, checks: [{ name: "tests", result: "pass", summary: "12 tests" }] } });
    const r = join_(c);
    const before = buildContext(reviews, r);
    expect(before.markdown).toContain("## Proofs (2)");
    expect(before.markdown).toContain("- **red-green** (test, comment on `@proof:red-green`): The export keeps the accents · not reproduced · you: to reproduce");
    expect(before.markdown).toContain("Project checks reported by the owner: ✓ 12 tests");
    expect(before.data.next.example).toMatchObject({ reproduced: ["red-green", { proof: "e2e", result: "failed" }] });

    const errs = issues(() => publish(r, { publication: 1, verdict: "approve", reproduced: ["nope", { proof: "e2e", result: "failed" }, "red-green", "red-green"] }));
    expect(errs.map((e) => e.path)).toEqual(["reproduced[0]", "reproduced[1].note", "reproduced[3]"]);
    expect(errs[0]!.message).toBe('unknown proof "nope" (proofs of this publication: red-green, e2e)');
    expect(issues(() => publish(ownerRef(c), { reproduced: [] }))).toEqual([{ path: "reproduced", message: "reviewers only; this key is the owner's" }]);

    publish(r, { publication: 1, verdict: "approve", reproduced: ["red-green", { proof: "e2e", result: "failed", note: "lr export is not a command" }] });
    const round = reviews.get(c.review.id).rounds.at(-1)!;
    expect(round.reproduced).toEqual([
      { id: "red-green", title: "The export keeps the accents", result: "reproduced" },
      { id: "e2e", title: "lr export runs end to end", result: "failed", note: "lr export is not a command" },
    ]);
    const owner = buildContext(reviews, ownerRef(c)).markdown;
    expect(owner).toContain('Proofs:\n\n- **reproduced** proof red-green ("The export keeps the accents")\n- **failed to reproduce** proof e2e ("lr export runs end to end"): lr export is not a command');
    expect(owner).toContain("- **red-green** (test, comment on `@proof:red-green`): The export keeps the accents · reproduced by reviewer 1");
    expect(owner).toContain("- **e2e** (command, comment on `@proof:e2e`): lr export runs end to end · not reproduced · failed for reviewer 1");

    const s = exportReview(reviews.get(c.review.id));
    const files = snapshotFiles(s);
    const path = [...files.keys()].find((p) => files.get(p)!.includes('"reproduced"'))!;
    const raw = JSON.parse(files.get(path)!);
    raw.reproduced.push({ id: "x", result: "guessed" });
    files.set(path, JSON.stringify(raw));
    const copy = reviewFromSnapshot(9, parseSnapshot(files, s.media));
    expect(copy.rounds.find((x) => x.uid === round.uid)!.reproduced).toEqual(round.reproduced);
    expect(copy.manifests.at(-1)!.data.proofs).toEqual(proofs);
  });
});

describe("approval", () => {
  it("blocks on an unpublished commit, then asks for new approvals on the next publication", () => {
    const c = create();
    const r1 = join_(c);
    const r2 = join_(c, "checker");
    publish(r1, { publication: 1, verdict: "approve" });
    publish(r2, { publication: 1, verdict: "approve" });
    expect(summary(r1)).toMatchObject({ readyForPr: true, notReady: null, approvedBy: ["reviewer 1", "checker"] });

    repo.write("src/csv.ts", lines(21));
    repo.commit("more");
    expect(summary(r1)).toMatchObject({ readyForPr: false, unpublishedCommits: 1, notReady: "1 commit not yet published by the owner" });
    publish(ownerRef(c), {});
    expect(summary(r1)).toMatchObject({ readyForPr: false, approvedBy: [], notReady: "waiting for approval from reviewer 1, checker" });
    expect(issues(() => publish(r1, { publication: 1, verdict: "approve" }))).toEqual([
      { path: "publication", message: "publication 1 is stale: the latest is 2, read it with lr resume" },
    ]);
    expect(publish(r1, { publication: 1, verdict: "comment", body: "Seen." }).role).toBe("reviewer");
    publish(r1, { publication: 2, verdict: "approve" });
    expect(summary(r1).approvedBy).toEqual(["reviewer 1"]);
  });

  it("refuses an approval of a publication republished without a commit since the reviewer's context", () => {
    const c = create({ title: "x", autoApprove: true, manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    publish(ownerRef(c), { manifest });
    expect(reviews.get(c.review.id).rounds.filter((x) => x.role === "author").map((x) => [x.revision, x.scope ?? "code"])).toEqual([
      [1, "architecture"],
      [1, "code"],
    ]);
    expect(issues(() => publish(r, { publication: 1, verdict: "approve" }))[0]!.message).toContain("publication 1 is stale");
    publish(r, { publication: 2, verdict: "approve" });
    expect(summary(r)).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 1"] });
  });

  it("a human approve verdict does not count for an architecture publication", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve" });
    expect(summary(r).architecture.state).toBe("approved");
    reviews.submit(c.review.id, human, { verdict: "approve" });
    const s = summary(r);
    expect(s).toMatchObject({ readyForPr: false, approvedBy: ["reviewer 1"] });
    expect(s.notReady).toContain("the published version is up for an architecture review only");
  });

  it("asks the owner to hand the review to the user once the agents approve", () => {
    const c = create({ title: "Export CSV", manifest });
    const r = join_(c);
    expect(summary(r).notReady).toBe("waiting for approval from reviewer 1; no approval from the user yet");
    publish(r, { publication: 1, verdict: "approve", comments: [{ path: "src/csv.ts", line: 2, kind: "question", body: "Is this escaped?" }] });
    expect(summary(r)).toMatchObject({ readyForPr: false, awaitingUser: true, autoApprove: false, needsHuman: null });
    const context = buildContext(reviews, ownerRef(c));
    expect(context.data.review.url).toMatch(new RegExp(`^http://127\.0\.0\.1:4747/#/p/[0-9a-f]{10}/r/${c.review.id}$`));
    expect(context.markdown).toContain(`- Web UI: ${context.data.review.url} (needs lr serve running; use the port it prints)`);
    expect(context.markdown).toContain("- User's approval: required");
    expect(context.data.next.text).toContain("Send the user the Web UI link");
    expect(context.data.next.command).toBe(`lr auto-approve --key ${c.key}`);
    reviews.submit(c.review.id, human, { verdict: "comment", body: "Looks fine so far." });
    const commented = buildContext(reviews, ownerRef(c)).data.next.text;
    expect(commented).toMatch(/^The user commented in their last round \(under Rounds received\): answer them first/);
    expect(commented).toContain("Send the user the Web UI link");
    reviews.addThread(c.review.id, human, { path: "src/csv.ts", start: 1, kind: "question", body: "Why a new port constant?" });
    reviews.submit(c.review.id, human, { verdict: "comment" });
    expect(summary(r).awaitingUser).toBe(true);
    const asked = buildContext(reviews, ownerRef(c)).data.next;
    expect(asked.text).toContain("Handle each open thread");
    expect(asked.example).toMatchObject({ replies: [{ thread: "T1" }, { thread: "T2" }] });
    reviews.submit(c.review.id, human, { verdict: "approve" });
    const approved = buildContext(reviews, ownerRef(c));
    expect(approved.data.next.text).toMatch(/^The review is ready for the PR\. The user approved without asking you to create it: .*Do not create it unless they ask/);
    expect(approved.data.next.command).toBe(`lr create-pr --key ${c.key}`);
    expect(approved.markdown).toContain(`- User's approval: given (${human.name}) · they create the PR themselves, or ask you`);
    reviews.submit(c.review.id, human, { verdict: "approve", body: "Go.", createPrWhenReady: true });
    const asked2 = buildContext(reviews, ownerRef(c));
    expect(asked2.data.next.text).toMatch(/^The review is ready for the PR, and the user asked you to create it once ready/);
    expect(asked2.markdown).toContain(`- User's approval: given (${human.name}) · create the PR once ready`);
    // Once the PR is recorded, the user's open threads still come first, and nothing offers lr create-pr.
    reviews.setPr(c.review.id, "https://github.com/acme/app/pull/9");
    const created = buildContext(reviews, ownerRef(c));
    expect(created.data.next.text).toContain("Handle each open thread");
    expect(created.data.next.command).not.toContain("create-pr");
    expect(created.markdown).toContain("- Ready for PR: yes · PR created: https://github.com/acme/app/pull/9");
    // The user's approval stays given when something else holds the PR back.
    repo.write("src/csv.ts", lines(21));
    repo.commit("not published");
    const held = buildContext(reviews, ownerRef(c));
    expect(held.data.summary.readyForPr).toBe(false);
    expect(held.markdown).toContain(`- User's approval: given (${human.name})`);
  });

  it("keeps a fix nobody verified blocking after the human's approve, and asks for the human when its author stopped", () => {
    const c = create({ title: "Export CSV", manifest });
    const r = join_(c, "works");
    publish(r, { publication: 1, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "suggest", body: "Name it better." }] });
    const t = reviews.get(c.review.id).threads.at(-1)!;
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = better\n"));
    const fix = repo.commit("rename");
    publish(ownerRef(c), { replies: [{ thread: `T${t.id}`, action: "fixed", commit: fix, body: "Renamed." }] });
    agents.stopReviewing(fresh(r));
    reviews.approve(c.review.id, human, reviews.get(c.review.id).rounds.filter((x) => x.role === "author").at(-1)!.uid, "", true);
    const s = summary(ownerRef(c));
    expect(s).toMatchObject({ readyForPr: false, toVerify: 1, notReady: "1 fix to verify", createPrWhenReady: true });
    const next = buildContext(reviews, ownerRef(c)).data.next;
    expect(next.text).toMatch(new RegExp(`^T${t.id} \\(works stopped\\) is marked fixed, but no reviewer will verify it`));
    expect(next.text).toContain("Ask the user to verify it in the web UI");
    expect(next.command).toBe(`lr resume --key ${c.key}`);
    // The human resolves it from the UI: the review becomes ready, and the owner creates the PR.
    reviews.reply(c.review.id, t.id, human, { action: "resolve", body: "" });
    reviews.submit(c.review.id, human, { verdict: "approve", createPrWhenReady: true });
    expect(summary(ownerRef(c))).toMatchObject({ readyForPr: true, toVerify: 0, createPrWhenReady: true });
    expect(buildContext(reviews, ownerRef(c)).data.next.text).toMatch(/^The review is ready for the PR, and the user asked you to create it once ready/);
  });

  it("asks the user to verify a fix whose author used its rounds, without hiding the owner's other steps", () => {
    const c = create({ title: "Export CSV", manifest });
    reviews.store.update(c.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    const r = join_(c, "works");
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }] });
    const t = reviews.get(c.review.id).threads.at(-1)!;
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = escaped\n"));
    const fix = repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: `T${t.id}`, action: "fixed", commit: fix, body: "Escaped." }] });
    const pubs = reviews.get(c.review.id).rounds.filter((x) => x.role === "author");
    reviews.approve(c.review.id, human, pubs.at(-1)!.uid, "", true);
    expect(summary(ownerRef(c))).toMatchObject({ readyForPr: false, notReady: "1 fix to verify" });
    const asked = buildContext(reviews, ownerRef(c)).data.next.text;
    expect(asked).toMatch(new RegExp(`^T${t.id} \\(works used its rounds\\) is marked fixed`));
    // After a relaunch, the owner still starts new reviewers: the request comes before that step.
    reviews.relaunch(c.review.id);
    const relaunched = buildContext(reviews, ownerRef(c)).data.next;
    expect(relaunched.text).toMatch(new RegExp(`^T${t.id} \\(works was relaunched\\) is marked fixed`));
    expect(relaunched.text).toContain("reopen otherwise. Meanwhile: No active reviewer: start one or more");
    expect(relaunched.command).toBe(`lr start-reviewing ${c.review.uid} --notify owner`);
  });

  it("keeps relaunching the reviewers when another fix still waits for one, even approved", () => {
    const c = create({ title: "Export CSV", manifest });
    const a = join_(c, "active");
    const w = join_(c, "works");
    publish(a, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }] });
    const t1 = reviews.get(c.review.id).threads.at(-1)!;
    publish(w, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 6, kind: "fix", body: "Off by one." }] });
    const t2 = reviews.get(c.review.id).threads.at(-1)!;
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = escaped\n").replace("line 6\n", "line 6 = fixed\n"));
    const fix = repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: `T${t1.id}`, action: "fixed", commit: fix }, { thread: `T${t2.id}`, action: "fixed", commit: fix }] });
    const pubs = reviews.get(c.review.id).rounds.filter((x) => x.role === "author");
    reviews.approve(c.review.id, human, pubs.at(-1)!.uid, "", true);
    agents.stopReviewing(fresh(w));
    expect(summary(ownerRef(c))).toMatchObject({ readyForPr: false, toVerify: 2 });
    const next = buildContext(reviews, ownerRef(c)).data.next;
    // T1 still waits for "active": the owner keeps its step, and the request about T2 comes first.
    expect(next.text).toMatch(new RegExp(`^T${t2.id} \\(works stopped\\) is marked fixed`));
    expect(next.text).toContain("Meanwhile: ");
    expect(next.text).not.toContain("Do not start anything else");
    // Once "active" is relaunched, the owner waits for it, and still learns how to relaunch it if it stalls.
    agents.resume(a.key);
    const waiting = buildContext(reviews, ownerRef(c)).data.next;
    expect(waiting.text).toContain("Meanwhile: Wait for the reviewers' rounds");
    expect(waiting.text).toContain("relaunch it once more");
    expect(waiting.text).not.toContain("Do not start anything else");
  });

  it("tells a branch behind the published head from a lost published head", () => {
    const c = create();
    const r = join_(c);
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    publish(ownerRef(c), { message: "Fix." });
    publish(r, { publication: 2, verdict: "approve" });
    expect(summary(r).readyForPr).toBe(true);
    repo.git("reset", "-q", "--hard", "HEAD~1");
    let s = summary(r);
    expect(s).toMatchObject({ readyForPr: true, unpublishedCommits: 0, publishedHeadLost: false, branchBehind: true });
    const published = reviews.get(c.review.id).revisions.find((x) => x.n === s.published)!.head;
    expect(buildContext(reviews, ownerRef(c)).data.next.command).toBe(`git merge --ff-only ${published}`);
    expect(refused(() => publish(ownerRef(c), { message: "Going back." }))).toContain(`git merge --ff-only ${published}`);
    expect(refused(() => publish(ownerRef(c), { message: "Going back." }))).toContain("git revert <commit sha> and lr publish");
    expect(refused(() => publish(ownerRef(c), { message: "Going back." }))).toContain("is behind the published head");
    repo.write("src/csv.ts", lines(22));
    repo.commit("something else");
    s = summary(r);
    expect(s).toMatchObject({ readyForPr: false, unpublishedCommits: 1, publishedHeadLost: true, branchBehind: false });
    expect(s.notReady).toContain("the branch no longer contains the reviewed commit");
    expect(s.notReady).toContain("publish the current state");
    expect(buildContext(reviews, ownerRef(c)).data.next.command).toBe(`lr publish --key ${c.key} --file publication.json`);
    const res = publish(ownerRef(c), { message: "New version." });
    const head = repo.git("rev-parse", "HEAD").trim();
    expect(res.review.revisions.find((x) => x.n === res.round.revision)!.head).toBe(head);
    s = summary(r);
    expect(s).toMatchObject({ publishedHeadLost: false, round: 3, readyForPr: false, notReady: "waiting for approval from reviewer 1" });
  });

  it("asks for the human when a reviewer stops without approving", () => {
    const c = create();
    const r1 = join_(c);
    const r2 = join_(c);
    publish(r1, { publication: 1, verdict: "approve" });
    agents.stopReviewing(fresh(r2));
    const s = summary(r1);
    expect(s.needsHuman).toBe("no consensus: reviewer 2 stopped without approving");
    expect(s.notReady).toBe("reviewer 2 stopped without approving");
    expect(s.reviewers[1]).toMatchObject({ state: "stopped", counted: true, verdict: null });
  });

  it("gives priority to the human verdict on the last publication", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }] });
    reviews.submit(c.review.id, human, { verdict: "approve" });
    expect(summary(r)).toMatchObject({ readyForPr: true, approvedBy: ["Human Test"], blocking: 1 });
    publish(r, { publication: 1, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    reviews.submit(c.review.id, human, { verdict: "changes", body: "No." });
    expect(summary(r)).toMatchObject({ readyForPr: false, notReady: "Human Test (human) requested changes" });
  });

  it("clears the verdicts when the human relaunches the reviewers", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve" });
    expect(summary(r).readyForPr).toBe(true);
    const at = new Date(Date.now() + 5).toISOString();
    reviews.store.update(c.review.id, (rv) => {
      rv.relaunchedAt = at;
      for (const p of rv.participants) if (p.role === "reviewer") p.stopped = { at, reason: "relaunched" };
    });
    let s = summary(r);
    expect(s).toMatchObject({ readyForPr: false, approvedBy: [], needsHuman: null, notReady: "no reviewer" });
    expect(s.reviewers[0]).toMatchObject({ state: "relaunched", counted: false });
    while (Date.now() <= Date.parse(at)) {}
    const r2 = join_(c);
    publish(r2, { publication: 1, verdict: "approve" });
    s = summary(r);
    expect(s).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 2"] });
  });
});

describe("start-reviewing and resume", () => {
  it("gives the reviewer the full context, then gives the owner the rounds received", () => {
    const c = create();
    expect(refused(() => agents.startReviewing("zzzz", notify))).toContain("Review not found");
    const r = agents.startReviewing(String(c.review.id), { kind: "owner" });
    expect(r.participant).toMatchObject({ role: "reviewer", name: "reviewer 1" });
    expect(refused(() => agents.startReviewing(c.review.uid, notify, "Reviewer 1"))).toContain("is already taken");
    const rev = reviews.get(c.review.id).revisions[0]!;
    let ctx = buildContext(reviews, r);
    expect(ctx.data.you).toMatchObject({ role: "reviewer", name: "reviewer 1", key: r.key, notify: "owner" });
    expect(ctx.data.published).toMatchObject({ publication: 1, review: "code", revision: 1, head: rev.head, mergeBase: rev.base, lastReviewed: null });
    expect(ctx.markdown).toContain(`git diff ${rev.base}..${rev.head}`);
    expect(ctx.markdown).toContain('"summary": "Exports the list as CSV."');
    expect(ctx.markdown).toContain("## Owner publications since your last round (1)");
    expect(ctx.markdown).toContain(`lr publish --key ${r.key} --file round.json`);
    expect(ctx.data.next.example).toMatchObject({ publication: 1, verdict: "changes" });

    publish(r, { publication: 1, verdict: "changes", body: "One point.", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "No escaping." }] });
    expect(buildContext(reviews, fresh(r)).data.next.text).toContain("End your turn: you are an ephemeral reviewer (--notify owner)");
    const o = ownerRef(c);
    ctx = buildContext(reviews, o);
    expect(ctx.markdown).toContain("## Unresolved threads (1)");
    expect(ctx.markdown).toContain("### T1 · src/csv.ts L5 · To fix (blocking) · open");
    expect(ctx.markdown).toContain("- **reviewer 1**: No escaping.");
    expect(ctx.markdown).toContain("## Rounds received since your last publication (1)");
    expect(ctx.markdown).toContain("One point.");
    expect(ctx.data.next.command).toBe(`lr publish --key ${o.key} --file reply.json`);
    expect(ctx.data.next.example).toMatchObject({ replies: [{ thread: "T1", action: "fixed" }] });

    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    const fix = repo.commit("fix");
    publish(o, { replies: [{ thread: "T1", action: "fixed", body: "Escaped." }], message: "Fix." });
    ctx = buildContext(reviews, fresh(r));
    expect(ctx.data.published.lastReviewed).toEqual({ revision: 1, head: rev.head });
    expect(ctx.markdown).toContain(`git diff ${rev.head}..${fix}`);
    expect(ctx.markdown).toContain("Fix.");
    expect(ctx.data.rounds).toHaveLength(1);
  });

  it("updates the contact", () => {
    const c = create();
    const r = join_(c);
    const updated = agents.resume(r.key, { kind: "url", url: "https://example.invalid/new" });
    expect(updated.local.notify).toEqual({ kind: "url", url: "https://example.invalid/new" });
    expect(reviews.store.readLocal().keys[r.key]!.notify).toEqual({ kind: "url", url: "https://example.invalid/new" });
    expect(agents.resume(c.key).local.notify).toEqual(notify);
  });

  it("refuses to join a review with no owner (created from the web UI)", () => {
    const { review } = reviews.open({ base: "main", head: "feat/csv", author: human });
    expect(refused(() => agents.startReviewing(String(review.id), notify))).toContain("has no owner");
    expect(refused(() => create())).toContain("created from the web UI, with no owner");
  });
});

describe("reviewed publication, reviewer's threads and architecture", () => {
  it("resolves targets on the manifest of the reviewed publication", () => {
    const v1 = { ...manifest, attention: [{ level: "risk", text: "A" }, { level: "unsure", text: "B" }] };
    const c = create({ title: "x", manifest: v1 });
    const r = join_(c);
    publish(ownerRef(c), { manifest: { ...v1, attention: [v1.attention[1], v1.attention[0]] } });
    publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@attention:0", kind: "question", body: "About A." }] });
    const t = reviews.get(c.review.id).threads[0]!;
    expect(t.target).toEqual({ type: "attention", index: 0, text: "A" });
    expect(buildContext(reviews, fresh(r)).data.threads[0]).toMatchObject({ missing: true });
    expect(issues(() => publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@attention:5", kind: "suggest", body: "x" }] }))[0]!.message).toContain(
      "Target missing in the reviewed manifest (version 1)",
    );
  });

  it("lets a reviewer resolve or reopen only their own threads", () => {
    const c = create();
    const r1 = join_(c);
    const r2 = join_(c);
    publish(r1, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "x" }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "Fixed." }] });
    const errs = issues(() => publish(r2, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] }));
    expect(errs).toEqual([
      { path: "replies[0].action", message: "T1 was opened by reviewer 1, not by you: only whoever opened it resolves or reopens it (a plain reply is still possible)" },
    ]);
    expect(issues(() => publish(r2, { publication: 2, verdict: "comment", replies: [{ thread: "T1", action: "reopen", body: "No." }] }))[0]!.path).toBe("replies[0].action");
    expect(buildContext(reviews, fresh(r2)).data.next.example).not.toHaveProperty("replies");
    publish(r2, { publication: 2, verdict: "comment", replies: [{ thread: "T1", body: "Agreed with the fix." }] });
    expect(reviews.get(c.review.id).threads[0]!.status).toBe("fixed");
    expect(buildContext(reviews, fresh(r1)).data.next.example).toMatchObject({ publication: 2, replies: [{ thread: "T1", action: "resolve" }] });
    publish(r1, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    publish(r1, { publication: 2, verdict: "comment", comments: [{ path: "src/csv.ts", line: 6, kind: "fix", body: "y" }] });
    reviews.reply(c.review.id, 2, human, { action: "resolve", body: "Decided." });
    reviews.submit(c.review.id, human);
    expect(reviews.get(c.review.id).threads.map((t) => t.status)).toEqual(["resolved", "resolved"]);
  });

  it("tells the owner what to do after the architecture review", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    const next = () => buildContext(reviews, ownerRef(c)).data.next;
    expect(next().command).toBe(`lr resume --key ${c.key}`);
    expect(issues(() => publish(r, { publication: 1, verdict: "changes", body: "Split it differently." }))).toEqual([
      { path: "verdict", message: "changes needs at least one `fix` comment (or a reopened `fix` thread); otherwise use comment" },
    ]);
    publish(r, { publication: 1, verdict: "changes", comments: [{ target: "@component:csv", kind: "fix", body: "Too big." }] });
    expect(next().example).toMatchObject({ manifest: { review: "architecture" }, replies: [{ thread: "T1", action: "fixed" }] });
    publish(ownerRef(c), { manifest: { ...manifest, review: "architecture", summary: "v2" }, replies: [{ thread: "T1", action: "fixed", body: "Split." }] });
    publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    repo.write("src/csv.ts", lines(21));
    repo.commit("implementation");
    const n = next();
    expect(n.text).toContain("The architecture is approved");
    expect(n.command).toBe(`lr publish --key ${c.key} --file code.json`);
    expect(n.example).toMatchObject({ manifest: { review: "code" } });
    expect(JSON.stringify(n.example)).not.toContain('"architecture"');
  });
});

describe("round 2: reviewed publication, replies, changes, names", () => {
  function importFromOtherMachine(id: number, edit: (s: Snapshot) => void) {
    const s = exportReview(reviews.get(id));
    edit(s);
    reviews.store.modify(id, (rv) => (mergeInto(rv, s), true));
  }

  it("does not count a verdict on an older publication of the same revision", () => {
    const c = create();
    const r = join_(c);
    publish(ownerRef(c), { manifest: { ...manifest, summary: "v2" } });
    publish(r, { publication: 1, verdict: "comment", body: "Seen." });
    expect(summary(r).reviewers[0]).toMatchObject({ verdict: null });
    const next = buildContext(reviews, fresh(r)).data.next;
    expect(next.command).toBe(`lr publish --key ${r.key} --file round.json`);
    expect(next.example).toMatchObject({ publication: 2 });
    expect(reviews.get(c.review.id).rounds.at(-1)!.publication).toBe(reviews.get(c.review.id).rounds[0]!.uid);
  });

  it("does not count for the code an architecture verdict imported after the code publication", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    const pub1 = reviews.get(c.review.id).rounds[0]!;
    publish(ownerRef(c), { manifest });
    const later = new Date(Date.now() + 60_000).toISOString();
    const head = reviews.get(c.review.id).revisions[0]!.head;
    const round = (uid: string, publication?: string) => ({
      uid,
      author: { name: "reviewer 1", agent: true, pid: r.participant.pid },
      role: "reviewer" as const,
      verdict: "approve" as const,
      body: "",
      at: later,
      revision: head,
      threads: [],
      comments: [],
      scope: "architecture" as const,
      ...(publication ? { publication } : {}),
    });
    importFromOtherMachine(c.review.id, (s) => s.rounds.push(round("aaaaaaaaaa", pub1.uid)));
    expect(summary(r)).toMatchObject({ readyForPr: false, reviewers: [{ verdict: null }] });
    importFromOtherMachine(c.review.id, (s) => s.rounds.push(round("bbbbbbbbbb")));
    expect(summary(r)).toMatchObject({ readyForPr: false, reviewers: [{ verdict: null }] });
    expect(exportReview(reviews.get(c.review.id)).rounds.find((x) => x.uid === "aaaaaaaaaa")!.publication).toBe(pub1.uid);
  });

  it("asks the owner to relaunch only the ephemeral reviewers that wait for it", () => {
    const c = create();
    const eph = join_(c, "eph");
    const woken = agents.startReviewing(c.review.uid, notify, "woken");
    const next = () => buildContext(reviews, ownerRef(c)).data.next;
    expect(next().text).toContain("Wait for the reviewers' rounds");
    publish(eph, { publication: 1, verdict: "comment", comments: [{ path: "src/csv.ts", line: 5, kind: "question", body: "Why?" }] });
    publish(woken, { publication: 1, verdict: "approve" });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(';')\n"));
    repo.commit("tweak");
    publish(ownerRef(c), { replies: [{ thread: "T1", body: "Because." }] });
    expect(next().text).toContain('1 ephemeral reviewer has not reviewed publication 2 yet');
    expect(next().text).toContain('"eph"');
    expect(next().text).not.toContain('"woken"');
    expect(next().command).toBe(`lr resume --key ${eph.key}`);
    agents.resume(eph.key);
    expect(next().text).toContain("Wait for the reviewers' rounds");
    expect(next().text).toContain(`If the subagent of an ephemeral reviewer ended without sending its round on publication 2, relaunch it once more, with its mission: "eph": \`lr resume --key ${eph.key}\``);
    publish(eph, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    expect(next().text).toContain("Wait for the reviewers' rounds");
    expect(next().text).not.toContain("ended without sending its round");
  });

  it("asks the owner to relaunch an ephemeral reviewer after an architecture publication too", () => {
    const arch = { ...manifest, review: "architecture" };
    const c = create({ title: "x", manifest: arch });
    const eph = join_(c, "eph");
    const next = () => buildContext(reviews, ownerRef(c)).data.next;
    publish(eph, { publication: 1, verdict: "comment", comments: [{ target: "@summary", kind: "suggest", body: "Say more." }] });
    publish(ownerRef(c), { manifest: { ...arch, summary: "Exports the list as CSV, with a header row." }, replies: [{ thread: "T1", body: "Done." }] });
    expect(next().text).toContain('1 ephemeral reviewer has not reviewed publication 2 yet');
    expect(next().command).toBe(`lr resume --key ${eph.key}`);
    agents.resume(eph.key);
    expect(next().text).toContain("Architecture review in progress");
  });

  it("does not ask the owner again to handle a question they answered", () => {
    const c = create();
    const r = join_(c);
    publish(r, {
      publication: 1,
      verdict: "changes",
      comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }, { target: "@summary", kind: "question", body: "What about UTF-8?" }],
    });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "Escaped." }, { thread: "T2", body: "Yes, UTF-8." }] });
    const ctx = buildContext(reviews, ownerRef(c)).data;
    expect(ctx.threads.find((t) => t.id === "T2")).toMatchObject({ status: "open", answered: true });
    expect(ctx.next.text).toContain('1 ephemeral reviewer has not reviewed publication 2 yet, and nothing wakes them');
    expect(ctx.next.text).toContain("(mission: none, the whole branch)");
    expect(ctx.next.command).toBe(`lr resume --key ${r.key}`);
    publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T2", body: "What about the BOM?" }, { thread: "T1", action: "reopen", body: "Not all of it." }] });
    expect(buildContext(reviews, ownerRef(c)).data.next.example).toMatchObject({ replies: [{ thread: "T1" }, { thread: "T2" }] });
  });

  it("moves to the code review when the architecture is approved, even with a question answered or not", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r = join_(c);
    publish(r, { publication: 1, verdict: "approve", comments: [{ target: "@summary", kind: "question", body: "Why CSV?" }] });
    const next = buildContext(reviews, ownerRef(c)).data.next;
    expect(next.command).toBe(`lr publish --key ${c.key} --file code.json`);
    expect(next.example).toMatchObject({ manifest: { review: "code" }, replies: [{ thread: "T1" }] });
  });

  it("refuses changes with no blocking thread and says who requests changes", () => {
    const c = create();
    const r1 = join_(c);
    join_(c);
    expect(issues(() => publish(r1, { publication: 1, verdict: "changes", body: "Redo everything." }))[0]).toEqual({
      path: "verdict",
      message: "changes needs at least one `fix` comment (or a reopened `fix` thread); otherwise use comment",
    });
    expect(issues(() => publish(r1, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "suggest", body: "x" }] }))[0]!.path).toBe("verdict");
    publish(r1, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }] });
    expect(summary(r1).notReady).toBe("reviewer 1 requests changes; waiting for approval from reviewer 2; 1 blocking thread");
    expect(issues(() => publish(r1, { publication: 1, verdict: "changes", replies: [{ thread: "T1", action: "resolve" }] }))[0]!.path).toBe("verdict");
  });

  it("scenario A: a thread marked fixed needs a reaction, and approve leaves no blocking thread", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }] });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", body: "Escaped." }] });
    expect(issues(() => publish(r, { publication: 2, verdict: "approve" }))).toEqual([
      { path: "replies", message: "T1: the owner marked it fixed, reply to it: resolve, reopen or a reply" },
      { path: "verdict", message: "approve leaves T1 blocking: resolve if the fix is right, otherwise changes with reopen" },
    ]);
    expect(issues(() => publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", body: "Seen." }] })).map((e) => e.path)).toEqual(["verdict"]);
    expect(issues(() => publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", body: "Seen." }] })).map((e) => e.path)).toEqual(["verdict"]);
    publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    expect(summary(r).readyForPr).toBe(true);
  });

  it("scenario B: an owner's reply needs a reaction, and changes only counts what is left to handle", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ path: "src/csv.ts", line: 5, kind: "fix", body: "Escape it." }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", body: "Escape what exactly?" }] });
    expect(issues(() => publish(r, { publication: 2, verdict: "changes", body: "Still." }))).toEqual([
      { path: "replies", message: "T1: the owner replied to it, reply to it: resolve, reopen or a reply" },
      { path: "verdict", message: "changes needs at least one `fix` comment (or a reopened `fix` thread); otherwise use comment" },
    ]);
    publish(r, { publication: 2, verdict: "changes", replies: [{ thread: "T1", body: "The commas and the quotes." }] });
    const next = buildContext(reviews, ownerRef(c)).data.next;
    expect(next.example).toMatchObject({ replies: [{ thread: "T1" }] });
  });

  it("gives the reviewer a next-step example that publish accepts, with every thread waiting for them", () => {
    const c = create();
    const r = join_(c);
    const fix = (line: number, body: string) => ({ path: "src/csv.ts", line, kind: "fix", body });
    publish(r, { publication: 1, verdict: "changes", comments: [fix(5, "Escape it."), fix(6, "Quote it."), fix(7, "Trim it.")] });
    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = join(escape(','))\n"));
    repo.commit("fix");
    publish(ownerRef(c), {
      replies: [
        { thread: "T1", action: "fixed", body: "Escaped." },
        { thread: "T2", body: "Quote with which character?" },
        { thread: "T3", action: "dispute", body: "Trimming would lose data." },
      ],
    });
    const next = buildContext(reviews, fresh(r)).data.next;
    const example = next.example as { replies: { thread: string }[] };
    expect(example.replies.map((x) => x.thread)).toEqual(["T1", "T2", "T3"]);
    publish(r, { ...example, comments: [fix(8, "Also this one.")] });
    expect(reviews.get(c.review.id).rounds.at(-1)).toMatchObject({ role: "reviewer", verdict: "changes" });
  });

  it("refuses an empty round on the last publication", () => {
    const c = create();
    const r = join_(c);
    expect(issues(() => publish(r, { publication: 1, verdict: "comment", body: "Seen." }))).toEqual([
      { path: "verdict", message: "empty round: approve, or changes with a fix comment, or comment with at least one comment or attention answer" },
    ]);
    publish(r, { publication: 1, verdict: "comment", comments: [{ target: "@summary", kind: "question", body: "Why?" }] });
    expect(reviews.get(c.review.id).rounds.at(-1)!.verdict).toBe("comment");
  });

  it("shows the participant's name everywhere and groups verdicts by pid", () => {
    const c = create({ title: "x", manifest: { ...manifest, review: "architecture" } });
    const r1 = join_(c);
    publish(r1, { publication: 1, verdict: "changes", comments: [{ target: "@component:csv", kind: "fix", body: "Too big." }] });
    const pub1 = reviews.get(c.review.id).rounds[0]!;
    const other = "zzzzzzzzzz";
    importFromOtherMachine(c.review.id, (s) => {
      s.review.participants.push({ pid: other, role: "reviewer", name: "reviewer 1", agent: true, joinedAt: new Date(Date.now() + 1000).toISOString() });
      s.rounds.push({
        uid: "cccccccccc",
        author: { name: "reviewer 1", agent: true, pid: other },
        role: "reviewer",
        verdict: "approve",
        body: "Very good.",
        at: new Date(Date.now() + 2000).toISOString(),
        revision: s.review.revisions[0]!.head,
        threads: [],
        comments: [],
        scope: "architecture",
        publication: pub1.uid,
      });
    });
    const rv = reviews.get(c.review.id);
    expect(rv.participants.map((p) => p.name)).toEqual(["owner", "reviewer 1", "reviewer 1 (zzzz)"]);
    const s = reviews.summary(rv);
    expect(s.architecture).toEqual({ state: "changes", by: ["reviewer 1"] });
    expect(s.reviewers.map((x) => [x.name, x.verdict])).toEqual([["reviewer 1", "changes"], ["reviewer 1 (zzzz)", "approve"]]);
    expect(s.lastActivity).toBe("reviewer 1 (zzzz): architecture, approved");
    const md = buildContext(reviews, ownerRef(c)).markdown;
    expect(md).toContain("reviewer 1 (zzzz) (agent) · Approved");
    expect(md).toContain("- **reviewer 1**: Too big.");
    const view = reviews.view(c.review.id, human);
    expect(view.review.rounds.at(-1)!.author.name).toBe("reviewer 1 (zzzz)");
  });
});

describe("media", () => {
  it("copies the manifest's media, paths relative to the file", () => {
    writeFileSync(join(scratch, "a.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
    const c = create({ title: "x", manifest: { ...manifest, media: [{ id: "shot", title: "Screen", after: "a.png" }] } });
    const id = c.review.manifests[0]!.data.media![0]!.after!;
    expect(id).toMatch(/^[0-9a-f]{12}\.png$/);
    expect(reviews.mediaFile(c.review.id, id)).toContain(String(c.review.id));
  });
});

describe("general threads (@review)", () => {
  it("reads @review, and lists it among the accepted targets", () => {
    expect(parseTarget("@review")).toEqual({ type: "review" });
    expect(parseTarget(" @review ")).toEqual({ type: "review" });
    expect(parseTarget("@review:1")).toBeNull();
    expect(toTarget({ type: "review", id: "x" })).toEqual({ type: "review" });
    expect(formatTarget({ type: "review" })).toBe("@review");
    expect(targetExists(null, { type: "review" })).toBe(true);
    expect(targetLabel({ type: "review" }, null)).toBe("Whole review");
    expect(targetSection({ type: "review" })).toBe("General");

    const c = create();
    const r = join_(c);
    const errs = issues(() =>
      publish(r, {
        publication: 1,
        verdict: "changes",
        comments: [
          { target: "@reviews", kind: "fix", body: "x" },
          { target: "@review", path: "src/csv.ts", kind: "fix", body: "x" },
          { kind: "fix", body: "x" },
        ],
      }),
    );
    expect(errs).toEqual(expect.arrayContaining([
      {
        path: "comments[0].target",
        message: 'expected a target: @review (the whole review), @summary, @attention:<i>, @media:<id>, @proof:<id>, @component:<id>, @diagram:<id> or @node:<diagram>/<node> (got: "@reviews")',
      },
      { path: "comments[1].path", message: "not applicable to a comment with a target (whole review or manifest)" },
      { path: "comments[2]", message: "path and line (code) or target (@review for the whole review, or a manifest block) required" },
    ]));
  });

  it("a fix on @review blocks readiness until the reviewer resolves it", () => {
    const c = create();
    const r = join_(c);
    publish(r, {
      publication: 1,
      verdict: "changes",
      comments: [{ target: "@review", kind: "fix", body: "Measured: the export takes 4 s for 1000 rows." }],
    });
    const t = reviews.get(c.review.id).threads[0]!;
    expect(t).toMatchObject({ target: { type: "review" }, kind: "fix", status: "open", path: "", start: 0 });
    expect(summary(r)).toMatchObject({ readyForPr: false, blocking: 1 });

    const ctx = buildContext(reviews, ownerRef(c));
    expect(ctx.data.threads[0]).toMatchObject({ id: "T1", target: "@review", label: "Whole review", missing: false });
    expect(ctx.markdown).toContain("### T1 · Whole review · To fix (blocking) · open\nTarget: `@review`");
    expect(ctx.data.rounds[0]!.markdown).toContain("## General\n\n### T1 · Whole review · To fix (blocking)");

    repo.write("src/csv.ts", lines(20).replace("line 5\n", "line 5 = fastJoin(',')\n"));
    const fix = repo.commit("perf");
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "fixed", commit: fix, body: "Now 0.2 s." }] });
    expect(summary(r)).toMatchObject({ readyForPr: false, counts: { fixed: 1 } });
    publish(r, { publication: 2, verdict: "approve", replies: [{ thread: "T1", action: "resolve" }] });
    expect(summary(r)).toMatchObject({ readyForPr: true, blocking: 0, counts: { resolved: 1 } });
  });

  it("a dispute on @review needs a human decision", () => {
    const c = create();
    const r = join_(c);
    publish(r, { publication: 1, verdict: "changes", comments: [{ target: "@review", kind: "fix", body: "The UI flickers." }] });
    publish(ownerRef(c), { replies: [{ thread: "T1", action: "dispute", body: "Not reproducible." }] });
    expect(summary(r).needsHuman).toBe("1 disputed thread to decide");
  });
});

describe("reviewer missions (--mission)", () => {
  it("stores the mission once at join, and refuses an empty or too long one", () => {
    const c = create();
    expect(refused(() => agents.startReviewing(c.review.uid, notify, undefined, "  \n "))).toBe(
      "--mission expects a text: what this reviewer should focus on (leave the option out to review the whole branch).",
    );
    expect(refused(() => agents.startReviewing(c.review.uid, notify, undefined, "x".repeat(2001)))).toBe("--mission expects at most 2000 characters (got 2001).");
    expect(reviews.get(c.review.id).participants).toHaveLength(1);
    const r = agents.startReviewing(c.review.uid, notify, "ui", "  Test the whole UI.  ");
    expect(reviews.get(c.review.id).participants.find((p) => p.pid === r.participant.pid)).toMatchObject({ name: "ui", mission: "Test the whole UI." });
    expect(summary(r).reviewers[0]).toMatchObject({ name: "ui", mission: "Test the whole UI." });
    expect(reviews.view(c.review.id, human).participants.map((p) => p.mission)).toEqual([null, "Test the whole UI."]);
  });

  it("gives the reviewer its mission right after the header, or the default one", () => {
    const c = create();
    const ui = agents.startReviewing(c.review.uid, notify, "ui", "Test the whole UI.");
    const plain = join_(c);
    let ctx = buildContext(reviews, fresh(ui));
    expect(ctx.data.you.mission).toBe("Test the whole UI.");
    expect(ctx.markdown).toMatch(/\n- Unpublished commits: 0\n\n## Your mission\n\nTest the whole UI\.\n\n## Manifest\n/);
    expect(ctx.markdown).toContain(
      "- Reviewers: ui (active, no verdict on the latest publication; mission: Test the whole UI.); reviewer 2 (active, no verdict on the latest publication)",
    );
    expect(ctx.markdown).toMatch(/\n- Publications: 1 · latest: publication 1 /);
    expect(ctx.markdown).not.toContain("round limit");
    expect(buildContext(reviews, ownerRef(c)).markdown).toMatch(/\n- Publications: 1 · round limit: 3 per reviewer · latest: publication 1 /);
    ctx = buildContext(reviews, plain);
    expect(ctx.data.you.mission).toBeNull();
    expect(ctx.markdown).toContain("## Your mission\n\nNo mission given: review the whole branch (correctness, tests, the manifest's claims).\n");
  });

  it("lists the reviewers for the owner, with a relaunch command only for the local ephemeral ones", () => {
    const c = create();
    const eph = agents.startReviewing(c.review.uid, { kind: "owner" }, "regressions", "Check for code regressions.");
    const direct = agents.startReviewing(c.review.uid, notify, "perf", "Measure performance.");
    const stopped = agents.startReviewing(c.review.uid, { kind: "owner" }, "gone");
    agents.stopReviewing(stopped);
    const s = exportReview(reviews.get(c.review.id));
    s.review.participants.push({
      pid: "zzzzzzzzzz", role: "reviewer", name: "remote", agent: true, joinedAt: new Date(Date.now() + 1000).toISOString(), mission: "Test the UI.",
    });
    reviews.store.modify(c.review.id, (rv) => (mergeInto(rv, s), true));

    const ctx = buildContext(reviews, ownerRef(c));
    expect(ctx.data.reviewers.map((x) => [x.name, x.mission, x.relaunch])).toEqual([
      ["regressions", "Check for code regressions.", `lr resume --key ${eph.key}`],
      ["perf", "Measure performance.", null],
      ["gone", null, null],
      ["remote", "Test the UI.", null],
    ]);
    expect(ctx.markdown).toContain(
      "## Reviewers (4)\n\n" +
        "- **regressions** · active · no verdict on the latest publication · 0/3 rounds\n  Mission: Check for code regressions.\n" +
        `  Relaunch: \`lr resume --key ${eph.key}\`\n` +
        "- **perf** · active · no verdict on the latest publication · 0/3 rounds\n  Mission: Measure performance.\n" +
        "- **gone** · stop requested · no verdict on the latest publication · 0/3 rounds\n  Mission: none (the whole branch)\n" +
        "- **remote** · active · no verdict on the latest publication · 0/3 rounds\n  Mission: Test the UI.\n\n" +
        "Ephemeral reviewers (--notify owner): to relaunch one, start a new subagent with its relaunch command and give it its mission word for word.",
    );
    expect(ctx.markdown).not.toContain(direct.key);
    expect(ctx.markdown).not.toContain("- Reviewers:");
  });
});
