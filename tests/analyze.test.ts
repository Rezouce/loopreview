import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { pullArg, type PullRequest } from "../src/core/pull.ts";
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
function setUp(): string {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  remote = mkdtempSync(join(tmpdir(), "lr-remote-"));
  execFileSync("git", ["init", "-q", "--bare", remote]);
  repo.git("config", `url.${remote.replace(/\\/g, "/")}.insteadOf`, `${URL}.git`);
  repo.git("remote", "add", "origin", `${URL}.git`);
  repo.git("push", "-q", "origin", "main");
  repo.git("checkout", "-q", "-b", "contrib", "main");
  repo.write("src/c.ts", "export const c = 3;\n");
  const sha = repo.commit("Add c");
  repo.git("push", "-q", "origin", "contrib:refs/pull/7/head");
  repo.git("checkout", "-q", "feature");
  repo.git("branch", "-q", "-D", "contrib");
  repo.write("manifest.json", JSON.stringify(MANIFEST));
  forge = new Map([[7, { number: 7, url: `${URL}/pull/7`, baseRefName: "main", headRefName: "contrib", headRefOid: sha, isCrossRepository: true }]]);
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

  it("analyzes a pull request by its number or address: fetched once, the same evaluation each time", async () => {
    const sha = setUp();
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "7");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toContain(`Analysis of ${URL}/pull/7 recorded: evaluation #1, refs/loopreview/pull/origin/7 → main at ${sha.slice(0, 10)}.`);
    // From the feature branch, the pull request's evaluation is another branch's: commands name it.
    expect(r.out).toContain("lr brief 1 --other-branch --verify");
    expect(repo.git("rev-parse", "refs/loopreview/pull/origin/7").trim()).toBe(sha);
    // No branch of the user is made or moved.
    expect(repo.git("branch", "--format=%(refname:short)").split("\n").filter(Boolean).sort()).toEqual(["feature", "main"]);
    const evals = new Evals(repo.dir);
    expect(evals.get(1).headSha).toBe(sha);

    // The pull request moves on: the next analysis fetches it again, in the same evaluation.
    repo.git("checkout", "-q", "-b", "contrib", sha);
    repo.write("src/c.ts", "export const c = 4;\n");
    const moved = repo.commit("Four");
    repo.git("push", "-q", "origin", "contrib:refs/pull/7/head");
    repo.git("checkout", "-q", "feature");
    repo.git("branch", "-q", "-D", "contrib");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    forge.set(7, { ...forge.get(7)!, headRefOid: moved });
    const byUrl = await lr("analyze", "--manifest", "manifest.json", "--pr", `${URL}/pull/7`);
    expect(byUrl.err).toBe("");
    expect(byUrl.out).toContain(`Analysis of ${URL}/pull/7 unchanged: the same analysis was given: evaluation #1, refs/loopreview/pull/origin/7 → main at ${moved.slice(0, 10)}.`);
    expect(looked).toEqual(["7", `${URL}/pull/7`]);
    expect(evals.list().map((e) => e.id)).toEqual([1]);
    expect(evals.get(1).headSha).toBe(moved);
  });

  it("takes a pull request's own local branch when it has its commits: the branch's evaluation is the pull request's", async () => {
    setUp();
    const head = repo.git("rev-parse", "feature").trim();
    forge.set(8, { number: 8, url: `${URL}/pull/8`, baseRefName: "main", headRefName: "feature", headRefOid: head, isCrossRepository: false });
    await lr("analyze", "--manifest", "manifest.json");
    const r = await lr("analyze", "--manifest", "manifest.json", "--pr", "#8", "--json");
    expect(JSON.parse(r.out)).toMatchObject({ id: 1, head: "feature", base: "main", pullRequest: `${URL}/pull/8` });
    expect(repo.git("for-each-ref", "refs/loopreview").trim()).toBe("");
  });

  it("refuses a pull request it cannot place", async () => {
    setUp();
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "seven")).err).toContain("--pr takes a pull request's number or address");
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "7", "--head", "x")).err).toContain("leave out --head and --base");
    // The manifest is read before the forge is asked.
    expect((await lr("analyze", "--manifest", "nope.json", "--pr", "7")).err).toContain("Cannot read the manifest");
    expect(looked).toEqual([]);
    forge.set(9, { number: 9, url: "https://github.com/other/app/pull/9", baseRefName: "main", headRefName: "x", headRefOid: "0".repeat(40), isCrossRepository: true });
    expect((await lr("analyze", "--manifest", "manifest.json", "--pr", "9")).err).toContain("is of github.com/other/app, which no remote of this repository points at");
  });

  it("reads a pull request's number or address", () => {
    expect(pullArg("12")).toBe("12");
    expect(pullArg("#12")).toBe("12");
    expect(pullArg("https://github.com/acme/app/pull/12")).toBe("https://github.com/acme/app/pull/12");
    expect(pullArg("https://github.com/acme/app/pull/12/files")).toBeNull();
    expect(pullArg("0")).toBeNull();
    expect(pullArg("main")).toBeNull();
  });

  it("describes analyze in lr help, and the manifest it takes", async () => {
    setUp();
    expect((await lr("help")).out).toContain("lr analyze --manifest FILE [--pr NUMBER|URL");
    expect((await lr("help", "analyze")).out).toContain("The manifest");
  });
});
