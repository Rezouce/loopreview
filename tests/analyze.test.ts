import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { headLabel } from "../src/core/model.ts";
import { readPageData } from "../src/core/page.ts";
import { ghLookUp, pullArg, remoteRepository, type PullRequest } from "../src/core/pull.ts";
import { featureRepo, FIX_AT, MANIFEST, review, type Repo } from "./helpers.ts";

const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
let remote: string;
/** The pull requests the forge knows, by number: what gh would answer. */
let forge: Map<number, PullRequest>;
const looked: string[] = [];

afterEach(() => {
  repo?.cleanup();
  for (const dir of [home, remote]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  looked.length = 0;
});

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const pull = (_root: string, ref: string) => {
    looked.push(ref);
    const pr = forge.get(Number(/(\d+)$/.exec(ref)![1]));
    if (!pr) throw new Error(`no pull request ${ref}`);
    return pr;
  };
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, pull });
  return { code, out, err };
}

const URL = "https://github.com/acme/app";

/**
 * featureRepo with a remote that git reaches as https://github.com/acme/app, holding main and the
 * head of pull request 7 (a fork's branch, unknown here), as GitHub keeps it under refs/pull/7/head.
 */
function setUp(remoteUrl = `${URL}.git`): string {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  remote = mkdtempSync(join(tmpdir(), "lr-remote-"));
  execFileSync("git", ["init", "-q", "--bare", remote]);
  repo.git("config", `url.${remote.replace(/\\/g, "/")}.insteadOf`, remoteUrl);
  repo.git("remote", "add", "origin", remoteUrl);
  repo.git("push", "-q", "origin", "main");
  const sha = pushCommit("main", "src/c.ts", "export const c = 3;\n", "refs/pull/7/head");
  repo.write("manifest.json", JSON.stringify(MANIFEST));
  forge = new Map([[7, { number: 7, url: `${URL}/pull/7`, baseRefName: "main", headRefName: "contrib", headRefOid: sha, isCrossRepository: true }]]);
  return sha;
}

/**
 * Makes a commit on top of `from` that writes one file, without touching the working tree or a
 * branch, and pushes it to the remote's ref `to`: as a commit made on GitHub alone.
 */
function pushCommit(from: string, path: string, content: string, to: string): string {
  const env = { ...process.env, GIT_INDEX_FILE: join(repo.dir, ".git", "lr-test-index") };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo.dir, env, encoding: "utf8", input: args[0] === "hash-object" ? content : undefined }).trim();
  const blob = git("hash-object", "-w", "--stdin");
  git("read-tree", from);
  git("update-index", "--add", "--cacheinfo", `100644,${blob},${path}`);
  const sha = git("commit-tree", git("write-tree"), "-p", from, "-m", `Write ${path}`);
  rmSync(env.GIT_INDEX_FILE, { force: true });
  repo.git("push", "-q", "origin", `${sha}:${to}`);
  return sha;
}

const pagePath = (out: string) => /^Page: (.+)$/m.exec(out)![1]!.trim();
const branchNames = () => repo.git("branch", "--format=%(refname:short)").split("\n").filter(Boolean).sort();

describe("lr analyze", () => {
  it("records the analysis of the current branch and prints the page's link; the Analysis tab shows it", async () => {
    setUp();
    expect((await lr("analyze")).err).toContain("Pass --manifest");
    const r = await lr("analyze", "--manifest", "manifest.json");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^Analysis of feature recorded: evaluation #1, feature → main at [0-9a-f]{10}\.\nPage: .+\n {6}file:\/\/\//);
    // It runs no agent and briefs none: verify and the reviewers are separate calls.
    expect(r.out).toContain("Verify and the reviewers are separate calls");
    const e = new Evals(repo.dir).get(1);
    expect(e.agents).toEqual([]);
    expect(e.manifest?.intent.request).toBe("Double f.");
    // The page the Analysis tab is drawn from holds the analysis.
    const data = readPageData(readFileSync(pagePath(r.out), "utf8"));
    expect(data.view.evaluation.manifest?.acceptance_criteria).toEqual([{ id: "doubles", what: "f of 2 gives 4" }]);
    const json = JSON.parse((await lr("analyze", "--manifest", "manifest.json", "--json")).out);
    expect(json).toMatchObject({ id: 1, head: "feature", base: "main", pullRequest: null, page: pagePath(r.out) });
    expect(json.link).toMatch(/^file:\/\/\//);
  });

  it("replaces the analysis when run again, and keeps every remark and response", async () => {
    setUp();
    await lr("analyze", "--manifest", "manifest.json");
    const evals = new Evals(repo.dir);
    evals.setAgents(1, [{ runner: "claude", model: null, effort: null, criteria: ["bugs"] }]);
    review(evals, 1);
    const [remark] = evals.remarks(evals.get(1));
    expect(remark).toBeDefined();
    evals.respond(1, [{ remark: remark!.number, status: "fixed", text: "Fixed: f triples, a test covers it.", locations: [FIX_AT] }]);
    const before = evals.remarks(evals.get(1));

    repo.write("manifest.json", JSON.stringify({ ...MANIFEST, intent: { ...MANIFEST.intent, request: "Double f, for every caller." } }));
    const again = await lr("analyze", "--manifest", "manifest.json");
    expect(again.out).toContain("Analysis of feature replaced: every remark and response is kept: evaluation #1,");
    const e = evals.get(1);
    expect(e.manifest?.intent.request).toBe("Double f, for every caller.");
    expect(evals.remarks(e)).toEqual(before);
    expect(evals.remarks(e).find((r) => r.number === remark!.number)?.state).toBe("fixed");
    expect(evals.list().map((x) => x.id)).toEqual([1]);
    expect((await lr("analyze", "--manifest", "manifest.json")).out).toContain("Analysis of feature unchanged: the same analysis was given: evaluation #1,");
  });

  it("analyzes a pull request by its number or address: fetched with no branch made, the same evaluation each time", async () => {
    const sha = setUp();
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Analysis of ${URL}/pull/7 recorded: evaluation #1, pull request 7 of origin → main at ${sha.slice(0, 10)}.`);
    // From the feature branch, the pull request's evaluation is another branch's: commands name it.
    expect(r.out).toContain("lr brief 1 --other-branch --verify");
    expect(repo.git("rev-parse", "refs/loopreview/pull/origin/7").trim()).toBe(sha);
    expect(branchNames()).toEqual(["feature", "main"]);
    const evals = new Evals(repo.dir);
    expect(evals.get(1).headSha).toBe(sha);
    // The page, lr show and lr list name the pull request, not lr's ref.
    expect(readFileSync(pagePath(r.out), "utf8")).toContain("<title>#1 pull request 7 of origin · ");
    expect((await lr("show", "1", "--other-branch")).out).toContain("Evaluation #1: pull request 7 of origin → main at");
    expect((await lr("list")).out).toContain("#1  pull request 7 of origin → main");

    // The pull request moves on: the next analysis fetches it again, in the same evaluation.
    const moved = pushCommit(sha, "src/c.ts", "export const c = 4;\n", "refs/pull/7/head");
    forge.set(7, { ...forge.get(7)!, headRefOid: moved });
    const byUrl = await lr("analyze", "--manifest", "manifest.json", "--pr", `${URL}/pull/7/files`);
    expect(byUrl.err).toBe("");
    expect(byUrl.out).toContain(`Analysis of ${URL}/pull/7 unchanged: the same analysis was given: evaluation #1, pull request 7 of origin → main at ${moved.slice(0, 10)}.`);
    expect(looked).toEqual(["7", `${URL}/pull/7`]);
    expect(evals.list().map((e) => e.id)).toEqual([1]);
    expect(evals.get(1).headSha).toBe(moved);
  });

  it("keeps the reviewers' checkouts of a fetched pull request while its ref lasts", async () => {
    setUp();
    await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    const evals = new Evals(repo.dir);
    evals.setAgents(1, [{ runner: "claude", model: null, effort: null, criteria: ["bugs"] }]);
    const { checkouts } = review(evals, 1);
    expect(existsSync(checkouts[0]!)).toBe(true);
    evals.sweep();
    expect(existsSync(checkouts[0]!)).toBe(true);
    repo.git("update-ref", "-d", "refs/loopreview/pull/origin/7");
    evals.sweep();
    expect(existsSync(checkouts[0]!)).toBe(false);
  });

  it("takes the base from the remote when it has no local branch", async () => {
    setUp();
    repo.git("push", "-q", "origin", "main:release");
    // Pushing made a tracking ref of the new branch: without it, as for a branch someone else made.
    repo.git("update-ref", "-d", "refs/remotes/origin/release");
    const sha = pushCommit("main", "src/d.ts", "export const d = 1;\n", "refs/pull/11/head");
    forge.set(11, { number: 11, url: `${URL}/pull/11`, baseRefName: "release", headRefName: "d", headRefOid: sha, isCrossRepository: true });
    const r = JSON.parse((await lr("analyze", "--manifest", "manifest.json", "--pr", "11", "--json")).out);
    expect(r).toMatchObject({ head: "refs/loopreview/pull/origin/11", base: "origin/release", headSha: sha });
    expect(repo.git("rev-parse", "origin/release").trim()).toBe(repo.git("rev-parse", "main").trim());
    expect(branchNames()).toEqual(["feature", "main"]);
  });

  it("takes a pull request's own local branch when it has its commits: the branch's evaluation is the pull request's", async () => {
    setUp();
    const head = repo.git("rev-parse", "feature").trim();
    forge.set(8, { number: 8, url: `${URL}/pull/8`, baseRefName: "main", headRefName: "feature", headRefOid: head, isCrossRepository: false });
    await lr("analyze", "--manifest", "manifest.json");
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "#8", "--json");
    expect(JSON.parse(r.out)).toMatchObject({ id: 1, head: "feature", base: "main", pullRequest: `${URL}/pull/8` });
    expect(repo.git("for-each-ref", "refs/loopreview").trim()).toBe("");
    // A fork's contributor has the pull request's commits on their branch: the same.
    forge.set(8, { ...forge.get(8)!, isCrossRepository: true });
    expect(JSON.parse((await lr("analyze", "--manifest", "manifest.json", "--pr", "8", "--json")).out)).toMatchObject({ id: 1, head: "feature" });
  });

  it("refuses a local branch that lacks commits of its pull request, made on GitHub alone, so the pull request keeps one evaluation", async () => {
    setUp();
    const local = repo.git("rev-parse", "feature").trim();
    const ahead = pushCommit("feature", "src/e.ts", "export const e = 1;\n", "refs/pull/8/head");
    forge.set(8, { number: 8, url: `${URL}/pull/8`, baseRefName: "main", headRefName: "feature", headRefOid: ahead, isCrossRepository: false });
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "8");
    expect(r.code).toBe(1);
    expect(r.err).toContain(`Branch feature lacks commits of pull request ${URL}/pull/8 (its head is ${ahead.slice(0, 10)}): bring it up to date (git pull)`);
    expect(repo.git("rev-parse", "feature").trim()).toBe(local);
    expect(new Evals(repo.dir).list()).toEqual([]);
    // A fork's branch of the same name is another branch: the pull request is fetched instead.
    forge.set(8, { ...forge.get(8)!, isCrossRepository: true });
    const fork = JSON.parse((await lr("analyze", "--manifest", "manifest.json", "--pr", "8", "--json")).out);
    expect(fork).toMatchObject({ head: "refs/loopreview/pull/origin/8", headSha: ahead });
    expect(repo.git("rev-parse", "feature").trim()).toBe(local);
  });

  it("refuses a fork contributor's branch that lacks commits of its pull request once it has an evaluation", async () => {
    setUp();
    await lr("analyze", "--manifest", "manifest.json");
    const ahead = pushCommit("feature", "src/e.ts", "export const e = 1;\n", "refs/pull/8/head");
    forge.set(8, { number: 8, url: `${URL}/pull/8`, baseRefName: "main", headRefName: "feature", headRefOid: ahead, isCrossRepository: true });
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "8");
    expect(r.err).toContain("Branch feature lacks commits of pull request");
    expect(new Evals(repo.dir).list().map((e) => e.id)).toEqual([1]);
    expect(repo.git("for-each-ref", "refs/loopreview").trim()).toBe("");
  });

  it("moves a fetched pull request's evaluation to its branch once it is checked out, with its remarks and responses", async () => {
    const sha = setUp();
    forge.set(7, { ...forge.get(7)!, isCrossRepository: false });
    await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    const evals = new Evals(repo.dir);
    evals.setAgents(1, [{ runner: "claude", model: null, effort: null, criteria: ["bugs"] }]);
    review(evals, 1);
    const before = evals.remarks(evals.get(1));
    expect(before.length).toBeGreaterThan(0);
    // As gh pr checkout does: the pull request's branch, made from its head.
    repo.git("branch", "contrib", sha);
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "7", "--json");
    expect(JSON.parse(r.out)).toMatchObject({ id: 1, head: "contrib", headSha: sha });
    expect(evals.list().map((e) => e.id)).toEqual([1]);
    expect(evals.remarks(evals.get(1))).toEqual(before);
    expect(repo.git("for-each-ref", "refs/loopreview/pull").trim()).toBe("");
    // The branch gets its mark: one deleted and made again under its name gets a new evaluation.
    expect(repo.git("config", "--get", "branch.contrib.loopreview").trim()).toMatch(/^[0-9a-f-]{36}$/);
    // The branch's commands without an id now take it.
    repo.git("checkout", "-q", "contrib");
    expect((await lr("show")).out).toContain("Evaluation #1: contrib → main at");
  });

  it("moves a fetched pull request's evaluation to its branch whatever command analyzes the branch first", async () => {
    const sha = setUp();
    await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    const evals = new Evals(repo.dir);
    evals.setAgents(1, [{ runner: "claude", model: null, effort: null, criteria: ["bugs"] }]);
    review(evals, 1);
    const before = evals.remarks(evals.get(1));
    // Checked out, then a commit of the owner's: the branch has the pull request's commits.
    repo.git("checkout", "-q", "-b", "contrib", sha);
    repo.write("src/c.ts", "export const c = 5;\n");
    repo.git("commit", "-q", "-am", "Five");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    const r = await lr("prepare", "--manifest", "manifest.json");
    expect(r.out).toContain("Evaluation #1 updated");
    expect(evals.get(1).head).toBe("contrib");
    expect(evals.remarks(evals.get(1)).map((x) => x.number)).toEqual(before.map((x) => x.number));
    expect(repo.git("for-each-ref", "refs/loopreview/pull").trim()).toBe("");
  });

  it("leaves a fetched pull request's evaluation to its branch alone: another name, or without its commits, takes nothing", async () => {
    const other = setUp();
    await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    repo.git("checkout", "-q", "-b", "elsewhere", other);
    expect((await lr("analyze", "--manifest", "manifest.json")).out).toContain("Analysis of elsewhere recorded: evaluation #2,");
    repo.git("checkout", "-q", "-b", "contrib", "main");
    repo.write("src/z.ts", "export const z = 1;\n");
    repo.git("add", "src/z.ts");
    repo.git("commit", "-q", "-m", "Z");
    expect((await lr("analyze", "--manifest", "manifest.json")).out).toContain("Analysis of contrib recorded: evaluation #3,");
    expect(new Evals(repo.dir).get(1).head).toBe("refs/loopreview/pull/origin/7");
  });

  it("refuses a pull request it cannot place", async () => {
    setUp();
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "seven")).err).toContain("--pr takes a pull request's number or address");
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "7", "--head", "x")).err).toContain("leave out --head and --base");
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "7", "--base", "main")).err).toContain("leave out --head and --base");
    // The manifest is read before the forge is asked.
    expect((await lr("analyze", "--manifest", "nope.json", "--pr", "7")).err).toContain("Cannot read the manifest");
    repo.write("bad.json", JSON.stringify({ ...MANIFEST, acceptance_criteria: [] }));
    expect((await lr("analyze", "--manifest", "bad.json", "--pr", "7")).err).toContain("The manifest is not valid");
    expect(looked).toEqual([]);
    forge.set(9, { number: 9, url: "https://github.com/other/app/pull/9", baseRefName: "main", headRefName: "x", headRefOid: "0".repeat(40), isCrossRepository: true });
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "9")).err).toContain("is of github.com/other/app, which no remote of this repository points at");
    // The forge knows it, the remote does not have it.
    forge.set(12, { number: 12, url: `${URL}/pull/12`, baseRefName: "main", headRefName: "y", headRefOid: "1".repeat(40), isCrossRepository: true });
    const missing = await lr("analyze", "--manifest", "manifest.json", "--pr", "12");
    expect(missing.code).toBe(1);
    expect(missing.err).toContain(`Could not fetch pull request ${URL}/pull/12 from origin:`);
    expect(new Evals(repo.dir).list()).toEqual([]);
  });

  it("finds the pull request's remote in any spelling git takes, whatever its case", async () => {
    setUp("git@GitHub.com:Acme/App.git");
    // gh gives the address in the repository's own case.
    forge.set(7, { ...forge.get(7)!, url: "https://github.com/ACME/App/pull/7" });
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "7", "--json");
    expect(JSON.parse(r.out)).toMatchObject({ head: "refs/loopreview/pull/origin/7" });
    const at = { host: "github.com", path: "acme/app" };
    expect(remoteRepository("https://github.com/acme/app.git")).toEqual(at);
    expect(remoteRepository("https://user@GitHub.com/Acme/App/\n")).toEqual(at);
    expect(remoteRepository("ssh://git@github.com:22/acme/app.git")).toEqual(at);
    expect(remoteRepository("git@github.com:acme/app.git")).toEqual(at);
    expect(remoteRepository("git@github.com:acme/other.git")).not.toEqual(at);
  });

  it("asks gh for the pull request's fields, and says why when it cannot", () => {
    const ran: string[][] = [];
    const answer = { number: 7, url: `${URL}/pull/7`, baseRefName: "main", headRefName: "x", headRefOid: "a".repeat(40), isCrossRepository: false };
    const ok = ghLookUp((_cwd, cmd, args) => (ran.push([cmd, ...args]), { status: 0, stdout: JSON.stringify(answer), stderr: "" }));
    expect(ok("/repo", "7")).toEqual(answer);
    expect(ran).toEqual([["gh", "pr", "view", "7", "--json", "number,url,baseRefName,headRefName,headRefOid,isCrossRepository"]]);
    const missing = ghLookUp(() => ({ status: null, stdout: "", stderr: "", error: new Error("spawn gh ENOENT") }));
    expect(() => missing("/repo", "7")).toThrow("with the GitHub CLI (gh), which could not run: spawn gh ENOENT. Install it and log in (gh auth login).");
    const refused = ghLookUp(() => ({ status: 1, stdout: "", stderr: "no pull requests found for branch \"x\"\n" }));
    expect(() => refused("/repo", "7")).toThrow('gh could not find pull request 7: no pull requests found for branch "x"');
    // Each field lr fetches and names refs from is checked.
    const wrong = { number: "7", url: "", baseRefName: "", headRefName: "", headRefOid: "", isCrossRepository: "no" };
    for (const [field, bad] of Object.entries(wrong)) {
      const partial = ghLookUp(() => ({ status: 0, stdout: JSON.stringify({ ...answer, [field]: bad }), stderr: "" }));
      expect(() => partial("/repo", "7"), field).toThrow("gh gave an incomplete pull request for 7");
    }
    const garbage = ghLookUp(() => ({ status: 0, stdout: "not json", stderr: "" }));
    expect(() => garbage("/repo", "7")).toThrow("gh gave no pull request for 7: not json");
  });

  it("reads a pull request's number or address, from any of its tabs", () => {
    expect(pullArg("12")).toBe("12");
    expect(pullArg("#12")).toBe("12");
    expect(pullArg("https://github.com/acme/app/pull/12")).toBe("https://github.com/acme/app/pull/12");
    expect(pullArg("https://github.com/acme/app/pull/12/files")).toBe("https://github.com/acme/app/pull/12");
    expect(pullArg("https://github.com/acme/app/pull/12/commits?w=1")).toBe("https://github.com/acme/app/pull/12");
    expect(pullArg("https://github.com/acme/app/issues/12")).toBeNull();
    expect(pullArg("0")).toBeNull();
    expect(pullArg("main")).toBeNull();
  });

  it("names a fetched pull request by its number and remote", () => {
    expect(headLabel("refs/loopreview/pull/origin/136")).toBe("pull request 136 of origin");
    expect(headLabel("feature/x")).toBe("feature/x");
  });

  it("describes analyze in lr help, and lr help analyze gives its options and the manifest it takes", async () => {
    setUp();
    expect((await lr("help")).out).toContain("lr analyze --manifest FILE [--pr NUMBER|URL");
    const help = (await lr("help", "analyze")).out;
    expect(help).toMatch(/^ {2}lr analyze --manifest FILE/);
    expect(help).toContain("--json     the evaluation's id");
    expect(help).toContain("The manifest: what the owner of a branch provides");
  });
});
