import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { featureRepo, FIX_AT, MANIFEST, review, type Repo } from "./helpers.ts";

const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
let remote: string;
/** The pull requests lr asked gh about: gh is not called in tests, all are in acme/app and go into main. */
const asked: string[] = [];

afterEach(() => {
  repo?.cleanup();
  for (const dir of [home, remote]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  asked.length = 0;
});

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const pullRequest = (_root: string, pr: string) => {
    asked.push(pr);
    return { base: "main", url: `${URL}/pull/${/\d+$/.exec(pr)![0]}` };
  };
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, pullRequest });
  return { code, out, err };
}

const URL = "https://github.com/acme/app";

/**
 * featureRepo with a remote at …/acme/app.git holding main and the head of pull request 7, a
 * commit no local branch has, as GitHub keeps it under refs/pull/7/head.
 */
function setUp(): string {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  remote = join(mkdtempSync(join(tmpdir(), "lr-remote-")), "acme", "app.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  repo.git("remote", "add", "origin", remote);
  repo.git("push", "-q", "origin", "main");
  const sha = pushCommit("main", "src/c.ts", "export const c = 3;\n", "refs/pull/7/head");
  repo.write("manifest.json", JSON.stringify(MANIFEST));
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

  it("adds the analysis to the evaluation lr review started on the branch, against its target", async () => {
    setUp();
    repo.git("branch", "develop", "main");
    await lr("review", "--criterion", "bugs", "--agent", "claude", "--base", "develop");
    const r = await lr("analyze", "--manifest", "manifest.json");
    expect(r.out).toContain("Analysis of feature recorded: evaluation #1, feature → develop at");
    expect(new Evals(repo.dir).list()).toHaveLength(1);
    // From another branch, --head takes the same target.
    repo.git("checkout", "-q", "main");
    expect((await lr("analyze", "--manifest", "manifest.json", "--head", "feature")).out).toContain("evaluation #1, feature → develop at");
    expect(new Evals(repo.dir).list()).toHaveLength(1);
    // A detached HEAD names what it analyzes.
    repo.git("checkout", "-q", "--detach");
    expect((await lr("analyze", "--manifest", "manifest.json")).err).toContain("No current branch (detached HEAD): run lr analyze from the branch to analyze, or give --head or --pr.");
  });

  it("analyzes a pull request by its number or link: fetched into lr/pr-N, the same evaluation each time", async () => {
    const sha = setUp();
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Analysis of pull request #7 recorded: evaluation #1, lr/pr-7 → origin/main at ${sha.slice(0, 10)}.`);
    // From the feature branch, the pull request's evaluation is another branch's: commands name it.
    expect(r.out).toContain("lr brief 1 --other-branch --agent");
    expect(r.out).toContain("lr verify --pr 7   (one pass of verify");
    expect(repo.git("rev-parse", "lr/pr-7").trim()).toBe(sha);
    const evals = new Evals(repo.dir);
    expect(evals.get(1).headSha).toBe(sha);

    // The pull request moves on: the next analysis fetches it again, in the same evaluation.
    const moved = pushCommit(sha, "src/c.ts", "export const c = 4;\n", "refs/pull/7/head");
    const byUrl = await lr("analyze", "--manifest", "manifest.json", "--pr", `${URL}/pull/7`, "--json");
    expect(byUrl.err).toBe("");
    expect(JSON.parse(byUrl.out)).toMatchObject({ id: 1, head: "lr/pr-7", base: "origin/main", headSha: moved, pullRequest: 7 });
    expect(evals.list().map((e) => e.id)).toEqual([1]);
  });

  it("shares a pull request's evaluation with lr review: the reviewer gets the analysis", async () => {
    setUp();
    await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    const r = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(r.out).toContain("Evaluation #1 of pull request #7 (branch lr/pr-7), lr/pr-7 → origin/main: kept, with its passes and remarks, with its analysis");
    expect(new Evals(repo.dir).list()).toHaveLength(1);
  });

  it("records the analysis on your own branch when it is evaluated and at the pull request's commit", async () => {
    setUp();
    repo.git("push", "-q", "origin", "feature:refs/pull/8/head");
    await lr("analyze", "--manifest", "manifest.json", "--base", "origin/main");
    const r = JSON.parse((await lr("analyze", "--manifest", "manifest.json", "--pr", "#8", "--json")).out);
    expect(r).toMatchObject({ id: 1, head: "feature", pullRequest: 8 });
    expect(new Evals(repo.dir).list()).toHaveLength(1);
  });

  it("refuses what it cannot place, and checks the manifest before it asks gh or fetches", async () => {
    setUp();
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "seven")).err).toContain("--pr takes a GitHub pull request");
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "7", "--head", "x")).err).toContain("--pr takes the pull request's head: leave out --head.");
    expect((await lr("analyze", "--manifest", "nope.json", "--pr", "7")).err).toContain("Cannot read the manifest");
    repo.write("bad.json", JSON.stringify({ ...MANIFEST, acceptance_criteria: [] }));
    expect((await lr("analyze", "--manifest", "bad.json", "--pr", "7")).err).toContain("The manifest is not valid");
    expect(asked).toEqual([]);
    expect(repo.git("branch", "--list", "lr/pr-7").trim()).toBe("");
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
