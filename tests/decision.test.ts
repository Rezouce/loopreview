import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Agents, type CreateResult } from "../src/core/agents.ts";
import type { Notification } from "../src/core/notify.ts";
import type { GhRunner } from "../src/core/pr.ts";
import { Projects } from "../src/core/projects.ts";
import { Reviews } from "../src/core/reviews.ts";
import { createServer, listen, type LocalServer } from "../src/server/server.ts";
import { lines, makeRepo, TEST_DELIVERY, type Repo } from "./helpers.ts";

/*
 * Human decision, PR creation and vanished branch, from the web UI: server routes, expected
 * refusals and notifications to the owner.
 */

/* ---------- test http server that receives the notifications ---------- */

const received: { path: string; body: Notification }[] = [];
let hookServer: http.Server;
let hookPort = 0;
const hook = (path: string) => `http://127.0.0.1:${hookPort}${path}`;
const got = (path: string) => received.filter((x) => x.path === path).map((x) => x.body);

beforeAll(async () => {
  hookServer = http.createServer((rq, rs) => {
    const chunks: Buffer[] = [];
    rq.on("data", (c: Buffer) => chunks.push(c));
    rq.on("end", () => {
      received.push({ path: rq.url ?? "/", body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      rs.writeHead(200);
      rs.end();
    });
  });
  hookPort = await listen(hookServer, 0);
});
afterAll(
  () =>
    new Promise<void>((resolve) => {
      hookServer.close(() => resolve());
      hookServer.closeAllConnections();
    }),
);

/* ---------- an agent review, served to the web UI ---------- */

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
/** Fake gh: each test picks its reply; calls are recorded with the body read at that moment. */
let ghReply: ReturnType<GhRunner>;
let ghCalls: { args: string[]; body: string | null }[];

beforeEach(async () => {
  received.length = 0;
  repo = makeRepo();
  repo.write("a.ts", lines(10));
  repo.commit("init");
  repo.git("checkout", "-q", "-b", "feat");
  repo.write("a.ts", lines(10).replace("line 3\n", "line 3!\n"));
  repo.commit("feat");
  scratch = mkdtempSync(join(tmpdir(), "lr-decision-"));
  reviews = new Reviews(repo.dir);
  agents = new Agents(reviews);
  owner = agents.create({ payload: { title: "Export CSV", manifest }, baseDir: scratch, notify: { kind: "url", url: hook("/owner") } });
  reviewerKey = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/reviewer") }).key;
  configDir = mkdtempSync(join(tmpdir(), "lr-config-"));
  const projects = new Projects(configDir);
  P = `/api/p/${projects.add(repo.dir).project.id}`;
  ghCalls = [];
  ghReply = { status: 0, stdout: "https://github.com/acme/app/pull/7\n", stderr: "" };
  const gh: GhRunner = (args) => {
    const i = args.indexOf("--body-file");
    const file = i >= 0 ? args[i + 1]! : null;
    ghCalls.push({ args, body: file && existsSync(file) ? readFileSync(file, "utf8") : null });
    return ghReply;
  };
  local = createServer({ projects, webDir: null, pollMs: 0, delivery: TEST_DELIVERY, gh });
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
/** The human's name, taken from git like the server does (tests/helpers.ts sets it). */
const humanName = () => repo.git("config", "user.name").trim();
const view = () => ok("GET", `/reviews/${owner.review.id}`);
const R = () => `/reviews/${owner.review.id}`;
/** The body of "Approve": the publication the view shows, as the web UI does. */
const seen = async () => ({ publication: (await view()).publication.uid });
/** The reviewer approves the last publication, like lr publish --key. */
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

  it("approves without making ready a review that has unpublished commits", async () => {
    repo.write("b.ts", "b\n");
    repo.commit("not yet published");
    await ok("POST", `${R()}/approve`, await seen());
    const s = (await view()).summary;
    expect(s.readyForPr).toBe(false);
    expect(s.notReady).toBe("1 commit not yet published by the owner");
  });

  it("refuses to approve an outdated publication: the owner has published since, nothing is written", async () => {
    const shown = await seen();
    repo.write("b.ts", "b\n");
    repo.commit("new code");
    agents.publish(agents.key(owner.key), { message: "Second pass." }, scratch);
    const file = join(reviews.store.reviewsDir, `${owner.review.id}.json`);
    const before = readFileSync(file, "utf8");
    const stale = await call("POST", `${R()}/approve`, shown);
    expect(stale.status).toBe(409);
    expect(stale.json.error).toContain("The owner has published since: review publication 2 before approving (you saw publication 1).");
    expect(readFileSync(file, "utf8")).toBe(before);
    expect((await call("POST", `${R()}/approve`, { publication: "zzzzzzzzzz" })).status).toBe(409);
    expect((await call("POST", `${R()}/approve`, {})).status).toBe(400);
    await local.deliveries();
    expect(got("/owner")).toEqual([]);
    // With the publication now shown, the approval goes through.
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
    // The current head becomes a revision again: no more X in the view or in the commits.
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
    // Then the branch vanishes: no made-up unpublished commit, but no PR from here.
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-q", "-D", "feat");
    v = await view();
    expect(v.summary).toMatchObject({ branchMissing: true, unpublishedCommits: 0 });
    // The project list follows the same rule as the web UI: not "ready" without a branch.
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
    // Commits moved to another branch before the reset: the reflog of feat says it moved back.
    repo.git("branch", "-q", "next");
    repo.git("reset", "-q", "--hard", published);
    let v = await view();
    expect(v.review.revisions.at(-1)).toMatchObject({ n: 3, head: published });
    expect(v.summary.unpublishedCommits).toBe(0);

    // Reset after pushing Y: same thing, without waiting for a push --force.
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
    expect(arch.json.error).toContain("The last publication is an architecture review");

    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("c.ts", "c\n");
    repo.commit("other");
    const ui = await ok("POST", "/reviews", { base: "main", head: "other" });
    const none = await call("POST", `/reviews/${ui.id}/approve`, { publication: "aaaaaaaaaa" });
    expect(none.status).toBe(409);
    expect(none.json.error).toContain(`Review #${ui.id} has no owner publication`);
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
    // The relaunched reviewer no longer reviews: no notification and no new round.
    expect(got("/reviewer")).toEqual([]);
    expect(() => reviewerApproves()).toThrow(/You are no longer reviewing this review/);
    // A new reviewer does count.
    const fresh = agents.startReviewing(owner.review.uid, { kind: "url", url: hook("/reviewer2") });
    // It joined knowing the relaunch: no clock to compare.
    expect(fresh.participant.knownRelaunch).toBe(res.relaunchedAt);
    agents.publish(fresh, { publication: 1, verdict: "approve" }, scratch);
    expect((await view()).summary).toMatchObject({ readyForPr: true, approvedBy: ["reviewer 2"] });
  });

  it("at the round limit, relaunching gives the owner a new series of publications", async () => {
    await ok("PATCH", R(), { maxRounds: 1 });
    expect((await view()).summary.needsHuman).toBe("limit of 1 publication reached");
    const more = () => {
      repo.write("b.ts", `b ${Math.random()}\n`);
      repo.commit("more");
      return agents.publish(agents.key(owner.key), { message: "More." }, scratch);
    };
    expect(more).toThrow(/Limit of 1 publication reached/);
    await ok("POST", `${R()}/relaunch`);
    expect((await view()).summary.needsHuman).toBeNull();
    expect(more().round.role).toBe("author");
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
      const created = await ok("POST", `${R()}/pr`);
      expect(created).toEqual({ url: "https://github.com/acme/app/pull/7", share: { remote: "origin" } });
      expect(ghCalls).toHaveLength(1);
      expect(ghCalls[0]!.args.slice(0, 8)).toEqual(["pr", "create", "--base", "main", "--head", "feat", "--title", "Export CSV"]);
      expect(ghCalls[0]!.body).toBe(preview.body);
      expect(repo.git("ls-remote", bare, `refs/loopreview/${owner.review.uid}`)).toContain(owner.review.uid);

      // gh errors: missing, or refused by GitHub.
      ghReply = { status: null, stdout: "", stderr: "", error: Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" }) };
      const missing = await call("POST", `${R()}/pr`);
      expect(missing.status).toBe(503);
      expect(missing.json.error).toContain("gh (GitHub CLI) not found");
      ghReply = { status: 1, stdout: "", stderr: "a pull request for branch \"feat\" already exists" };
      const exists = await call("POST", `${R()}/pr`);
      expect(exists.status).toBe(502);
      expect(exists.json.error).toContain("already exists");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("refuses a local branch behind the published head, even when approved", async () => {
    const first = repo.git("rev-parse", "HEAD").trim();
    repo.write("b.ts", "b\n");
    repo.commit("second");
    agents.publish(agents.key(owner.key), { message: "Second pass." }, scratch);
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
    // Two branches contain the last revision: the review cannot guess which one to track.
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
