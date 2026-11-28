import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agents, type CreateResult } from "../src/core/agents.ts";
import type { GhRunner } from "../src/core/pr.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen, type LocalServer } from "../src/server/server.ts";
import { lines, recorder, repoFixture, type Recorder, type Repo } from "./helpers.ts";

let hooks: Recorder;
const hook = (path: string) => hooks.url(path);
const got = (path: string) => hooks.got(path);

const featRepo = repoFixture((r) => {
  r.write("a.ts", lines(10));
  r.commit("init");
  r.git("checkout", "-q", "-b", "feat");
  r.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
  r.commit("feat");
});

const manifest = { version: 1, review: "code", summary: "Exports the list as CSV." };

let repo: Repo;
let reviews: Reviews;
let agents: Agents;
let local: LocalServer;
let configDir: string;
let scratch: string;
let base: string;
let P: string;
let owner: CreateResult;
let reviewerKey: string;
let ghReply: ReturnType<GhRunner>;
let ghView: ReturnType<GhRunner>;
let ghCalls: { args: string[]; body: string | null }[];

beforeEach(async () => {
  hooks = recorder();
  repo = featRepo();
  scratch = mkdtempSync(join(tmpdir(), "lr-decision-"));
  reviews = new Reviews(repo.dir);
  agents = new Agents(reviews);
  owner = agents.create({ payload: { title: "Export CSV", autoApprove: true, manifest }, baseDir: scratch, notify: { kind: "url", url: hook("/owner") } });
  reviewerKey = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/reviewer") }).key;
  configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
  const projects = new Projects(configDir);
  P = `/api/p/${projects.add(repo.dir).project.id}`;
  ghCalls = [];
  ghReply = { status: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" };
  ghView = { status: 1, stdout: "", stderr: "no pull requests found" };
  const gh: GhRunner = (args) => {
    const i = args.indexOf("--body-file");
    const file = i >= 0 ? args[i + 1]! : null;
    ghCalls.push({ args, body: file && existsSync(file) ? readFileSync(file, "utf8") : null });
    if (args[1] === "view") return ghView;
    return ghReply;
  };
  local = createServer({ projects, webDir: null, pollMs: 0, delivery: hooks.delivery, gh });
  base = `http://127.0.0.1:${await listen(local.server, 0)}`;
});
afterEach(async () => {
  await local.close();
  repo.cleanup();
  rmSync(configDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "x-loopreview": "1" }) => {
  const res = await fetch(base + P + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  return { status: res.status, json: (await res.json()) as any };
};
const ok = async (method: string, path: string, body?: unknown) => {
  const res = await call(method, path, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json;
};
const humanName = () => repo.git("config", "user.name").trim();
const view = () => ok("GET", `/reviews/${owner.review.id}`);
const R = () => `/reviews/${owner.review.id}`;
const seen = async () => ({ publication: (await view()).publication.uid });
const reviewerApproves = () => {
  const ref = agents.key(reviewerKey);
  const n = ref.review.rounds.filter((x) => x.role === "author").length;
  agents.publish(ref, { publication: n, verdict: "approve" }, scratch);
};

describe("participants panel", () => {
  it("gives the owner then the reviewers, their state, their verdict, without key or contact", async () => {
    reviewerApproves();
    const v = await view();
    expect(v.participants.map((p: any) => [p.role, p.name, p.state, p.verdict, p.here, p.counted])).toEqual([
      ["owner", "owner", "active", null, true, true],
      ["reviewer", "reviewer 1", "active", "approve", true, true],
    ]);
    expect(v.publication).toMatchObject({ n: 1, revision: 1, review: "code" });
    const text = JSON.stringify(v.participants);
    expect(text).not.toContain(owner.key);
    expect(text).not.toContain(hook("/owner"));
  });
});

describe("human decision: more rounds", () => {
  it("raises the limit for the reviewers kept, removes the others, and asks the kept ones to review the latest publication", async () => {
    const second = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/second") }, "second");
    const ask = { publication: 1, verdict: "comment", body: "A question.", comments: [{ target: "@review", kind: "question", body: "Why?" }] };
    agents.publish(agents.key(reviewerKey), ask, scratch);
    agents.publish(second, ask, scratch);
    reviews.store.update(owner.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    expect((await view()).summary.needsHuman).toBe("round limit reached: reviewer 1, second used their 1 round without approving");
    repo.write("a.ts", lines(10).replace("line 4\n", "line 4!\n"));
    repo.commit("more");
    agents.publish(agents.key(owner.key), { manifestUnchanged: true, message: "More.", replies: [{ thread: "T1", body: "Because." }, { thread: "T2", body: "Because." }] }, scratch);
    await local.deliveries();
    expect(got("/reviewer").filter((n) => n.event === "publication")).toEqual([]);
    const before = got("/owner").length;
    const r1 = (await view()).participants.find((p: { name: string }) => p.name === "reviewer 1").pid;
    expect((await call("POST", `${R()}/rounds`, { maxRounds: 1, reviewers: [r1] })).status).toBe(400);
    expect((await call("POST", `${R()}/rounds`, { maxRounds: 3, reviewers: "all" })).status).toBe(400);
    expect(await ok("POST", `${R()}/rounds`, { maxRounds: 3, reviewers: [r1] })).toEqual({ maxRounds: 3 });
    const v = await view();
    expect(v.summary).toMatchObject({ needsHuman: null, maxRounds: 3 });
    expect(v.participants.filter((p: { role: string }) => p.role === "reviewer").map((p: { name: string; state: string; rounds: number }) => [p.name, p.state, p.rounds])).toEqual([
      ["reviewer 1", "active", 1],
      ["second", "removed", 1],
    ]);
    await local.deliveries();
    const raised = got("/owner").slice(before);
    expect(raised.map((n) => n.event)).toEqual(["rounds"]);
    expect(raised[0]!.message).toContain(`${humanName()} (human) raised the round limit to 3 rounds per reviewer and removed second from the review: the review goes on`);
    const asked = got("/reviewer").filter((n) => n.event === "rounds");
    expect(asked.map((n) => n.message)).toEqual([expect.stringContaining(`${humanName()} (human) asks you to review publication 2. Resume with: lr resume --key ${reviewerKey}`)]);
    expect(got("/second").filter((n) => n.event === "rounds").map((n) => n.message)).toEqual([expect.stringContaining(`${humanName()} (human) removed you from the review: stop reviewing`)]);
    await ok("PATCH", R(), { maxRounds: 4 });
    await local.deliveries();
    expect(got("/owner").slice(before).map((n) => n.event)).toEqual(["rounds", "rounds"]);
    expect(got("/reviewer").filter((n) => n.event === "rounds")).toHaveLength(1);
    const lower = await call("PATCH", R(), { maxRounds: 2 });
    expect([lower.status, lower.json.error]).toEqual([400, "The round limit never goes down: it is 4, enter 4 or more."]);
  });
});

describe("human decision: approve", () => {
  it("records a human approve round on the last publication, makes the review ready and notifies the owner", async () => {
    expect((await view()).summary).toMatchObject({ readyForPr: false, notReady: "waiting for approval from reviewer 1" });
    const round = await ok("POST", `${R()}/approve`, await seen());
    expect(round).toMatchObject({ verdict: "approve", role: "reviewer", author: { name: humanName(), agent: false } });
    const s = (await view()).summary;
    expect(s).toMatchObject({ readyForPr: true, approvedBy: [humanName()] });
    await local.deliveries();
    expect(got("/owner").map((n) => n.event)).toEqual(["approved"]);
    expect(got("/owner")[0]!.message).toContain(`${humanName()} (human) approved the review`);
    expect(got("/reviewer")).toEqual([]);
  });

  it("stores the human's 'Create the PR once ready' choice on the approval, false when not sent", async () => {
    const plain = await ok("POST", `${R()}/approve`, await seen());
    expect(plain.createPrWhenReady).toBeUndefined();
    expect((await view()).summary.createPrWhenReady).toBe(false);
    const round = await ok("POST", `${R()}/submit`, { verdict: "approve", body: "Go.", createPrWhenReady: true });
    expect(round.createPrWhenReady).toBe(true);
    expect((await view()).summary.createPrWhenReady).toBe(true);
    // A comment never carries it.
    const comment = await ok("POST", `${R()}/submit`, { verdict: "comment", body: "Note.", createPrWhenReady: true });
    expect(comment.createPrWhenReady).toBeUndefined();
  });

  it("after an approval, still sends an approve round that carries a message or a draft", async () => {
    await ok("POST", `${R()}/approve`, await seen());
    expect((await call("POST", `${R()}/submit`, { verdict: "approve" })).status).toBe(409);
    expect(await ok("POST", `${R()}/submit`, { verdict: "approve", body: "Still fine." })).toMatchObject({ verdict: "approve", body: "Still fine." });
    await ok("POST", `${R()}/threads`, { path: "a.ts", start: 3, kind: "question", body: "Why?" });
    const round = await ok("POST", `${R()}/submit`, { verdict: "approve" });
    expect(round.threadIds).toHaveLength(1);
  });

  it("approves with unpublished commits without making ready, then refuses an outdated publication, writing nothing", async () => {
    const shown = await seen();
    repo.write("b.ts", "b\n");
    repo.commit("new code");
    await ok("POST", `${R()}/approve`, shown);
    expect((await view()).summary).toMatchObject({ readyForPr: false, notReady: "1 commit not yet published by the owner", humanApprover: humanName() });
    await local.deliveries();
    const notified = got("/owner").length;
    const file = join(reviews.store.reviewsDir, `${owner.review.id}.json`);
    const once = readFileSync(file, "utf8");
    const again = await call("POST", `${R()}/approve`, shown);
    expect(again.status).toBe(409);
    expect(again.json.error).toContain("You have already approved the published version.");
    const submitted = await call("POST", `${R()}/submit`, { verdict: "approve" });
    expect(submitted.status).toBe(409);
    expect(submitted.json.error).toContain("You have already approved the published version.");
    expect(readFileSync(file, "utf8")).toBe(once);
    await local.deliveries();
    expect(got("/owner")).toHaveLength(notified);
    agents.publish(agents.key(owner.key), { message: "Second pass.", manifestUnchanged: true }, scratch);
    const before = readFileSync(file, "utf8");
    const stale = await call("POST", `${R()}/approve`, shown);
    expect(stale.status).toBe(409);
    expect(stale.json.error).toContain("The owner has published a new version since you loaded the page");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect((await call("POST", `${R()}/approve`, { publication: "zzzzzzzzzz" })).status).toBe(409);
    expect((await call("POST", `${R()}/approve`, {})).status).toBe(400);
    await local.deliveries();
    expect(got("/owner")).toHaveLength(notified);
    await ok("POST", `${R()}/approve`, await seen());
    expect((await view()).summary.readyForPr).toBe(true);
  });

  it("after a reset that drops unpublished commits, shows and approves the current head", async () => {
    const published = repo.git("rev-parse", "HEAD").trim();
    repo.write("x.ts", "x\n");
    const x = repo.commit("X, never published");
    let v = await view();
    expect(v.review.revisions.at(-1).head).toBe(x);
    expect(v.summary.unpublishedCommits).toBe(1);
    repo.git("reset", "-q", "--hard", published);
    v = await view();
    const last = v.review.revisions.at(-1);
    expect(last).toMatchObject({ n: 3, head: published });
    expect(v.commits.map((c: any) => c.sha)).toEqual([published]);
    expect(v.files.map((f: any) => f.path)).toEqual(["a.ts"]);
    expect(v.summary).toMatchObject({ unpublishedCommits: 0, revision: 3, published: 1 });
    const round = await ok("POST", `${R()}/approve`, await seen());
    expect(round.revision).toBe(3);
    expect((await view()).summary.readyForPr).toBe(true);
    const readyCount = async () => ((await (await fetch(base + "/api/projects")).json()) as any[])[0].ready;
    expect(await readyCount()).toBe(1);
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-q", "-D", "feat");
    v = await view();
    expect(v.summary).toMatchObject({ branchMissing: true, unpublishedCommits: 0 });
    expect(await readyCount()).toBe(0);
    expect(v.summary.notReady ?? "").not.toContain("not yet published");
    const preview = await call("POST", `${R()}/pr/preview`);
    expect(preview.status).toBe(409);
    expect(preview.json.error).toContain("The branch feat no longer exists here: link the review to a local branch");
  });

  it("also creates the revision when the dropped commits stay on another branch or were pushed", async () => {
    const published = repo.git("rev-parse", "HEAD").trim();
    repo.write("x.ts", "x\n");
    repo.commit("X");
    await view();
    repo.git("branch", "-q", "next");
    repo.git("reset", "-q", "--hard", published);
    let v = await view();
    expect(v.review.revisions.at(-1)).toMatchObject({ n: 3, head: published });
    expect(v.summary.unpublishedCommits).toBe(0);

    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.write("y.ts", "y\n");
      repo.commit("Y");
      repo.git("push", "-q", "-u", "origin", "feat");
      expect((await view()).review.revisions).toHaveLength(4);
      repo.git("reset", "-q", "--hard", published);
      v = await view();
      expect(v.review.revisions.at(-1)).toMatchObject({ n: 5, head: published });
      expect(v.commits.map((c: any) => c.sha)).toEqual([published]);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("refuses without the header, with drafts, on a closed review, an architecture review or one without owner", async () => {
    expect((await call("POST", `${R()}/approve`, {}, {})).status).toBe(403);

    await ok("POST", `${R()}/threads`, { path: "a.ts", start: 3, kind: "question", body: "Why?" });
    const drafts = await call("POST", `${R()}/approve`, await seen());
    expect(drafts.status).toBe(409);
    expect(drafts.json.error).toContain("You have 1 draft: send it with your round");
    await ok("DELETE", `${R()}/threads/1`);

    await ok("PATCH", R(), { state: "closed" });
    const closed = await call("POST", `${R()}/approve`, await seen());
    expect(closed.status).toBe(409);
    expect(closed.json.error).toContain("Review #1 is closed.");
    await ok("PATCH", R(), { state: "open" });

    agents.publish(agents.key(owner.key), { manifest: { version: 1, review: "architecture", summary: "Outline." } }, scratch);
    const arch = await call("POST", `${R()}/approve`, await seen());
    expect(arch.status).toBe(409);
    expect(arch.json.error).toContain("The published version is up for an architecture review only");

    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("c.ts", "c\n");
    repo.commit("other");
    const ui = await ok("POST", "/reviews", { base: "main", head: "other" });
    const none = await call("POST", `/reviews/${ui.id}/approve`, { publication: "aaaaaaaaaa" });
    expect(none.status).toBe(409);
    expect(none.json.error).toContain(`The owner has not published anything to review in #${ui.id} yet`);
  });
});

describe("human decision: relaunch reviewers", () => {
  it("stops the reviewers (relaunched), clears the verdicts and notifies the owner", async () => {
    reviewerApproves();
    await ok("POST", `${R()}/approve`, await seen());
    expect((await view()).summary.readyForPr).toBe(true);
    const res = await ok("POST", `${R()}/relaunch`);
    expect(typeof res.relaunchedAt).toBe("string");
    const v = await view();
    expect(v.summary).toMatchObject({ readyForPr: false, approvedBy: [], notReady: "no reviewer" });
    expect(v.participants[1]).toMatchObject({ state: "relaunched", counted: false, verdict: null });
    await local.deliveries();
    const events = got("/owner").map((n) => n.event);
    expect(events).toEqual(["approved", "relaunched"]);
    expect(got("/owner")[1]!.message).toContain(`${humanName()} (human) relaunched the reviewers`);
    expect(got("/owner")[1]!.message).toContain(`lr resume --key ${owner.key}`);
    expect(got("/reviewer")).toEqual([]);
    expect(() => reviewerApproves()).toThrow(/You are no longer reviewing this review/);
    const fresh = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/reviewer2") });
    expect(fresh.participant.knownRelaunch).toBe(res.relaunchedAt);
    agents.publish(fresh, { publication: 1, verdict: "approve" }, scratch);
    expect((await view()).summary).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 2"] });
  });

  it("at the round limit, relaunching gives the owner new reviewers with their own rounds", async () => {
    agents.publish(agents.key(reviewerKey), { publication: 1, verdict: "comment", body: "A question.", comments: [{ target: "@review", kind: "question", body: "Why?" }] }, scratch);
    reviews.store.update(owner.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    expect((await view()).summary.needsHuman).toBe("round limit reached: reviewer 1 used its 1 round without approving");
    await ok("POST", `${R()}/relaunch`);
    expect((await view()).summary.needsHuman).toBeNull();
    const next = agents.startReviewing(owner.review.uid, { kind: "owner" });
    expect(agents.publish(next, { publication: 1, verdict: "approve" }, scratch).round.verdict).toBe("approve");
  });

  it("refuses a closed review or one without owner", async () => {
    expect((await call("POST", `${R()}/relaunch`, {}, {})).status).toBe(403);
    await ok("PATCH", R(), { state: "closed" });
    expect((await call("POST", `${R()}/relaunch`)).status).toBe(409);
    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("c.ts", "c\n");
    repo.commit("other");
    const ui = await ok("POST", "/reviews", { base: "main", head: "other" });
    const none = await call("POST", `/reviews/${ui.id}/relaunch`);
    expect(none.status).toBe(409);
    expect(none.json.error).toContain(`Review #${ui.id} has no owner`);
  });
});

describe("fixes left to the human after their approval", () => {
  it("resolves them as drafts, then a second approve round sends them and makes the review ready", async () => {
    reviews.store.update(owner.review.id, (r) => Object.assign(r, { maxRounds: 1 }));
    agents.publish(agents.key(reviewerKey), { publication: 1, verdict: "changes", comments: [{ target: "@review", kind: "fix", body: "Broken." }] }, scratch);
    repo.write("a.ts", lines(10).replace("line 2\n", "line 2!\n"));
    repo.commit("fix");
    const fix = repo.git("rev-parse", "HEAD").trim();
    agents.publish(agents.key(owner.key), { manifestUnchanged: true, replies: [{ thread: "T1", action: "fixed", commit: fix, body: "Fixed." }] }, scratch);
    await ok("POST", `${R()}/approve`, { ...(await seen()), createPrWhenReady: true });
    // The reviewer used its round: nobody but the human verifies T1, and it keeps the review waiting.
    expect((await view()).summary).toMatchObject({ readyForPr: false, toVerify: 1, humanApprover: humanName() });
    await ok("POST", `${R()}/threads/1/comments`, { action: "resolve", body: "" });
    await ok("POST", `${R()}/submit`, { verdict: "approve", body: "", createPrWhenReady: true });
    expect((await view()).summary).toMatchObject({ readyForPr: true, toVerify: 0, createPrWhenReady: true });
  });
});

describe("the PR created by lr", () => {
  it("pushes the branch and creates the PR as soon as the human's approval makes the review ready, when they asked for it", async () => {
    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.git("push", "-q", "origin", "main");
      // Not asked: the review is ready, nothing is created.
      await ok("POST", `${R()}/approve`, await seen());
      await local.deliveries();
      expect((await view()).summary).toMatchObject({ readyForPr: true, pr: null });
      expect(ghCalls).toEqual([]);
      // Asked, on the next publication: lr pushes the branch, creates the PR and records it.
      repo.write("b.ts", "b\n");
      repo.commit("more");
      agents.publish(agents.key(owner.key), { manifestUnchanged: true, message: "More." }, scratch);
      await ok("POST", `${R()}/approve`, { ...(await seen()), createPrWhenReady: true });
      await local.deliveries();
      expect(ghCalls.map((c) => c.args.slice(0, 2))).toEqual([["pr", "create"]]);
      expect(repo.git("ls-remote", bare, "refs/heads/feat")).toContain(repo.git("rev-parse", "feat").trim());
      expect((await view()).summary.pr).toMatchObject({ url: "https://github.com/acme/app/pull/7" });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("leaves the PR to the owner when it cannot push, and the page pushes then creates on request", async () => {
    await ok("POST", `${R()}/approve`, { ...(await seen()), createPrWhenReady: true });
    await local.deliveries();
    // No origin remote: nothing pushed, nothing created, the review stays ready for the owner.
    expect((await view()).summary).toMatchObject({ readyForPr: true, pr: null });
    expect(ghCalls).toEqual([]);
    const none = await call("POST", `${R()}/pr`, { push: true });
    expect(none.status).toBe(409);
    expect(none.json.error).toContain("No origin remote to push feat to");
    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.git("push", "-q", "origin", "main");
      expect((await call("POST", `${R()}/pr`)).status).toBe(409);
      const created = await ok("POST", `${R()}/pr`, { push: true });
      expect(created).toMatchObject({ url: "https://github.com/acme/app/pull/7" });
      expect(repo.git("ls-remote", bare, "refs/heads/feat")).toContain(repo.git("rev-parse", "feat").trim());
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });
});

describe("create the PR", () => {
  it("refuses a review that is not ready, shows the preview, requires the pushed branch, then creates the PR and shares the review", async () => {
    const early = await call("POST", `${R()}/pr/preview`);
    expect(early.status).toBe(409);
    expect(early.json.error).toContain("Review #1 is not ready for PR: waiting for approval from reviewer 1.");

    await ok("POST", `${R()}/approve`, await seen());
    const preview = await ok("POST", `${R()}/pr/preview`);
    expect(preview.command).toBe('gh pr create --base main --head feat --title "Export CSV" --body-file <body>');
    expect(preview.body).toContain("Exports the list as CSV.");
    expect(preview.body).toContain(`approved by ${humanName()}`);
    expect(preview.notPushed).toBe("the branch feat is not pushed: git push -u origin feat");
    const refused = await call("POST", `${R()}/pr`);
    expect(refused.status).toBe(409);
    expect(refused.json.error).toContain("git push -u origin feat");
    expect(ghCalls).toEqual([]);

    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.git("push", "-q", "-u", "origin", "main", "feat");
      expect((await ok("POST", `${R()}/pr/preview`)).notPushed).toBeNull();

      const reply = ghReply;
      ghReply = { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) };
      const missing = await call("POST", `${R()}/pr`);
      expect(missing.status).toBe(503);
      expect(missing.json.error).toContain("gh (GitHub CLI) not found");
      ghReply = { status: 1, stdout: "", stderr: "a pull request for branch \"feat\" already exists" };
      const exists = await call("POST", `${R()}/pr`);
      expect(exists.status).toBe(502);
      expect(exists.json.error).toContain("already exists");
      expect((await view()).summary.pr).toBeNull();
      ghCalls = [];
      ghReply = reply;

      const created = await ok("POST", `${R()}/pr`);
      expect(created).toEqual({ url: "https://github.com/acme/app/pull/7", share: { remote: "origin" } });
      expect(ghCalls).toHaveLength(1);
      expect(ghCalls[0]!.args.slice(0, 8)).toEqual(["pr", "create", "--base", "main", "--head", "feat", "--title", "Export CSV"]);
      expect(ghCalls[0]!.body).toBe(preview.body);
      expect(repo.git("ls-remote", bare, `refs/loopreview/${owner.review.uid}`)).toContain(owner.review.uid);
      // The review keeps its PR: the page shows its link and offers no second one.
      expect((await view()).summary.pr).toMatchObject({ url: "https://github.com/acme/app/pull/7" });
      const again = await call("POST", `${R()}/pr/preview`);
      expect(again.status).toBe(409);
      expect(again.json.error).toContain("already has its pull request: https://github.com/acme/app/pull/7");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("records the pull request gh says is already open for the branch", async () => {
    await ok("POST", `${R()}/approve`, await seen());
    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.git("push", "-q", "-u", "origin", "main", "feat");
      ghReply = { status: 1, stdout: "", stderr: 'a pull request for branch "feat" into branch "main" already exists:\nhttps://github.com/acme/app/pull/3\n' };
      const found = await ok("POST", `${R()}/pr`);
      expect(found).toEqual({ url: "https://github.com/acme/app/pull/3", existing: true, share: { remote: "origin" } });
      expect((await view()).summary.pr).toMatchObject({ url: "https://github.com/acme/app/pull/3" });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("records the merged pull request of the branch, not a closed one", async () => {
    await ok("POST", `${R()}/approve`, await seen());
    const bare = mkdtempSync(join(tmpdir(), "lr-bare-"));
    try {
      repo.git("init", "-q", "--bare", bare);
      repo.git("remote", "add", "origin", bare);
      repo.git("push", "-q", "-u", "origin", "main", "feat");
      ghReply = { status: 1, stdout: "", stderr: "pull request create failed: GraphQL: No commits between main and feat (createPullRequest)" };
      ghView = { status: 0, stdout: '{"state":"CLOSED","url":"https://github.com/acme/app/pull/4"}', stderr: "" };
      const closed = await call("POST", `${R()}/pr`);
      expect(closed.status).toBe(502);
      expect(closed.json.error).toContain("No commits between main and feat");
      expect(ghCalls.at(-1)!.args).toEqual(["pr", "view", "feat", "--json", "url,state"]);
      expect((await view()).summary.pr).toBeNull();
      ghView = { status: 0, stdout: '{"state":"MERGED","url":"https://github.com/acme/app/pull/5"}', stderr: "" };
      const merged = await ok("POST", `${R()}/pr`);
      expect(merged).toEqual({ url: "https://github.com/acme/app/pull/5", existing: true, share: { remote: "origin" } });
      expect((await view()).summary.pr).toMatchObject({ url: "https://github.com/acme/app/pull/5" });
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("refuses a local branch behind the published head, even when approved", async () => {
    const first = repo.git("rev-parse", "HEAD").trim();
    repo.write("b.ts", "b\n");
    repo.commit("second");
    agents.publish(agents.key(owner.key), { message: "Second pass.", manifestUnchanged: true }, scratch);
    await ok("POST", `${R()}/approve`, await seen());
    repo.git("reset", "-q", "--hard", first);
    const v = await view();
    expect(v.summary).toMatchObject({ branchBehind: true, readyForPr: true });
    const preview = await call("POST", `${R()}/pr/preview`);
    expect(preview.status).toBe(409);
    expect(preview.json.error).toContain("The local branch feat is behind the published head");
  });

  it("the preview writes nothing and reports no change", async () => {
    await ok("POST", `${R()}/approve`, await seen());
    const before = readFileSync(join(reviews.store.reviewsDir, `${owner.review.id}.json`), "utf8");
    await ok("POST", `${R()}/pr/preview`);
    expect(readFileSync(join(reviews.store.reviewsDir, `${owner.review.id}.json`), "utf8")).toBe(before);
  });
});

describe("vanished branch", () => {
  it("offers the local branches and links the review to the chosen one", async () => {
    repo.git("branch", "copy");
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-m", "feat", "feat-v2");
    expect((await view()).summary.branchMissing).toBe(true);

    const { branches } = await ok("GET", `${R()}/branches`);
    expect(branches.slice(0, 2).map((b: any) => [b.name, b.contains, b.takenBy]).sort()).toEqual([
      ["copy", true, null],
      ["feat-v2", true, null],
    ]);
    expect(branches.map((b: any) => b.name)).not.toContain("main");

    expect((await call("POST", `${R()}/link`, { branch: "nope" })).status).toBe(404);
    expect((await call("POST", `${R()}/link`, { branch: "main" })).status).toBe(400);
    expect((await call("POST", `${R()}/link`, {})).status).toBe(400);
    expect((await call("POST", `${R()}/link`, { branch: "feat-v2" }, {})).status).toBe(403);
    const other = await ok("POST", "/reviews", { base: "main", head: "copy" });
    const taken = await call("POST", `${R()}/link`, { branch: "copy" });
    expect(taken.status).toBe(409);
    expect(taken.json.error).toContain(`copy is already tracked by review #${other.id}`);
    expect((await ok("GET", `${R()}/branches`)).branches.find((b: any) => b.name === "copy").takenBy).toBe(other.id);

    expect(await ok("POST", `${R()}/link`, { branch: "feat-v2" })).toEqual({ head: "feat-v2" });
    const v = await view();
    expect(v.summary.branchMissing).toBe(false);
    expect(v.review.head).toBe("feat-v2");
  });
});
