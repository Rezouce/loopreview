import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { parsePullRequest } from "../src/core/chunks.ts";
import { pullRequestRemote } from "../src/core/git.ts";
import { readPageData } from "../src/core/page.ts";
import { fakeResult, featureRepo, FIX_AT, MANIFEST, stateIn, verdictsAsked, type Repo } from "./helpers.ts";

const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
let scratch: string;
afterEach(() => {
  repo?.cleanup();
  for (const dir of [home, scratch]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const setUp = () => {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  scratch = mkdtempSync(join(tmpdir(), "lr-scratch-"));
};

/** The pull requests lr review asked gh about: gh is not called in tests, all are in acme/api and go into main. */
let basesAsked: string[] = [];

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const pullRequest = (_root: string, pr: string) => {
    basesAsked.push(pr);
    return { base: "main", url: `https://github.com/acme/api/pull/${/\d+$/.exec(pr)![0]}` };
  };
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, pullRequest });
  return { code, out, err };
}

const promptOf = (out: string) => readFileSync(/Read (.+?) and do what it says\./.exec(out)![1]!, "utf8");

/** Hands in a result with lr submit, as the reviewer does from its checkout. */
async function submit(id: number, agent: string, result: unknown) {
  const file = join(scratch, `${agent}.json`);
  writeFileSync(file, JSON.stringify(result));
  const r = await lr("submit", String(id), agent, file, "--other-branch");
  expect(r.err).toBe("");
  return r;
}

/** A security reviewer that finds the `eval` of the input. */
const securityResult = (prompt: string) => ({
  ...fakeResult(prompt, ["security"]),
  summary: [{ criterion: "security", score: 3, summary: "Any input runs as code." }],
  findings: [
    {
      criterion: "security",
      score: 3,
      title: "The input runs as code",
      detail: "Whatever the user passes is evaluated.",
      fix: "Parse the number instead.",
      locations: [{ path: "src/b.ts", line_start: 1, line_end: 1, side: "head", role: "problem", note: "The evaluation of the input." }],
    },
  ],
});

describe("lr review", () => {
  it("briefs one reviewer without an analysis: the changes against the base alone", async () => {
    setUp();
    expect((await lr("review")).err).toContain("Usage: lr review --criterion");
    expect((await lr("review", "--criterion", "bugs")).err).toContain("Name the reviewer's agent");
    expect((await lr("review", "--criterion", "verify", "--agent", "claude")).err).toContain("verify judges the analysis: lr verify.");
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude=bugs")).err).toContain("the criteria go in --criterion");

    const r = await lr("review", "--criterion", "bugs,regressions", "--agent", "claude:opus@high");
    expect(r.err).toBe("");
    expect(r.out).toContain("Evaluation #1, feature → main: new, without an analysis: the reviewer judges the changes against the base alone.");
    expect(r.out).toContain("a1  claude, opus, reasoning high: bugs, regressions");
    const e = new Evals(repo.dir).get(1);
    expect(e.manifest).toBeNull();
    expect(e.agents.map((a) => a.criteria)).toEqual([["bugs", "regressions"]]);
    const prompt = promptOf(r.out);
    expect(prompt).toContain(`git diff --no-ext-diff --no-textconv --submodule=short --ignore-submodules=none ${e.baseSha.slice(0, 10)} HEAD --`);
    expect(prompt).toContain("No analysis was written for this change");
    expect(prompt).toContain("A choice that looks wrong may have been intended");
    expect(prompt).not.toContain("## What the owner says of the change");
    expect(prompt).toContain("- src/a.ts (modified");

    await submit(1, "a1", fakeResult(prompt, ["bugs", "regressions"]));
    const remarks = new Evals(repo.dir).remarks(new Evals(repo.dir).get(1));
    expect(remarks.map((x) => [x.number, x.criterion, x.state])).toEqual([[1, "bugs", "new"]]);
    // lr show and the commands without an id take this evaluation.
    expect((await lr("show")).out).toContain("Wrong factor");
  });

  it("gives the reviewer the analysis when the branch has one, and keeps the evaluation", async () => {
    setUp();
    writeFileSync(join(scratch, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--manifest", join(scratch, "manifest.json"))).code).toBe(0);
    const r = await lr("review", "--criterion", "bugs", "--agent", "codex@high");
    expect(r.err).toBe("");
    expect(r.out).toContain("Evaluation #1, feature → main: kept, with its passes and remarks, with its analysis: the reviewer reads the intent and the decisions.");
    const prompt = promptOf(r.out);
    expect(prompt).toContain("## What the owner says of the change");
    expect(prompt).toContain("Double f.");
    expect(prompt).not.toContain("No analysis was written");
  });

  it("runs several reviewers on the branch, each with its own remarks, and a second pass judges the owner's answers", async () => {
    setUp();
    const bugs = await lr("review", "--criterion", "bugs", "--agent", "claude");
    await submit(1, "a1", fakeResult(promptOf(bugs.out), ["bugs"]));

    // Another reviewer, on another criterion, while the bugs remark has no answer: not refused, and it never sees that remark.
    const security = await lr("review", "--criterion", "security", "--agent", "codex");
    expect(security.err).toBe("");
    const securityPrompt = promptOf(security.out);
    expect(securityPrompt).not.toContain("## Your open remarks");
    expect(securityPrompt).not.toContain("Wrong factor");
    await submit(1, "a2", securityResult(securityPrompt));

    // The page's Review tab shows the remarks of both reviewers.
    const page = readPageData(readFileSync(new Evals(repo.dir).pageFile(1), "utf8"));
    expect(page.view.remarks.map((x) => [x.number, x.criterion, x.title])).toEqual([
      [1, "bugs", "Wrong factor"],
      [2, "security", "The input runs as code"],
    ]);

    // The owner answers the bugs remark; the next bugs pass judges the fix, and is given only its own remark.
    writeFileSync(join(scratch, "responses.json"), JSON.stringify([{ remark: 1, status: "fixed", text: "Multiplied by 3, as proposed.", locations: [FIX_AT] }]));
    expect((await lr("respond", "--file", join(scratch, "responses.json"))).code).toBe(0);
    const again = await lr("review", "--criterion", "bugs", "--agent", "claude");
    expect(again.out).toContain("kept, with its passes and remarks, without an analysis");
    const againPrompt = promptOf(again.out);
    expect(verdictsAsked(againPrompt)).toEqual([{ remark: 1, criterion: "bugs" }]);
    expect(stateIn(againPrompt, 1)).toBe("fixed, to verify");
    expect(againPrompt).toContain("Multiplied by 3, as proposed.");
    expect(againPrompt).not.toContain("The input runs as code");
    await submit(1, "a3", fakeResult(againPrompt, ["bugs"], undefined, false));
    const remarks = new Evals(repo.dir).remarks(new Evals(repo.dir).get(1));
    expect(remarks.map((x) => [x.number, x.state])).toEqual([
      [1, "verified"],
      [2, "new"],
    ]);
  });

  it("refuses a second pass on criteria a reviewer is still at work on, unless --replace", async () => {
    setUp();
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude")).code).toBe(0);
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude")).err).toContain("still at work on these criteria");
    const replaced = await lr("review", "--criterion", "bugs", "--agent", "claude", "--replace");
    expect(replaced.out).toContain("a2  claude");
  });

  it("reviews a pull request given by its number or its URL, in a branch of its own, from any checkout", async () => {
    setUp();
    withRemote();
    repo.git("checkout", "-q", "main");
    basesAsked = [];

    expect((await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "seven")).err).toContain("--pr takes a GitHub pull request: its number or its link");
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "https://gitlab.com/acme/api/-/merge_requests/7")).err).toContain("GitLab merge requests are not supported yet.");
    const byNumber = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(byNumber.err).toBe("");
    expect(byNumber.out).toContain("Evaluation #1 of pull request #7 (branch lr/pr-7), lr/pr-7 → origin/main: new, without an analysis");
    expect(basesAsked).toEqual(["7"]);
    const e = new Evals(repo.dir).get(1);
    expect(e.headSha).toBe(repo.git("rev-parse", "feature").trim());
    expect(repo.git("rev-parse", "--abbrev-ref", "HEAD").trim()).toBe("main");
    await submit(1, "a1", fakeResult(promptOf(byNumber.out), ["bugs"]));

    // The pull request moves on: the next review fetches it again, and keeps its evaluation.
    repo.git("checkout", "-q", "feature");
    repo.write("src/a.ts", "export const a = 2;\n\nexport function f(x: number) {\n  return x * 3;\n}\n");
    const moved = repo.commit("Triple f");
    repo.git("push", "-q", "-f", "origin", "feature:refs/pull/7/head");
    repo.git("checkout", "-q", "main");
    const byUrl = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "https://github.com/acme/api/pull/7");
    expect(byUrl.err).toBe("");
    expect(byUrl.out).toContain("Evaluation #1 of pull request #7 (branch lr/pr-7), lr/pr-7 → origin/main: kept, with its passes and remarks");
    expect(new Evals(repo.dir).get(1).agents.at(-1)!.headSha).toBe(moved);
    expect(stateIn(promptOf(byUrl.out), 1)).toBe("new");

    // With --base, a link needs no gh; a bare number still asks it for its repository.
    basesAsked = [];
    expect((await lr("review", "--criterion", "security", "--agent", "claude", "--pr", "https://github.com/acme/api/pull/7", "--base", "main")).code).toBe(0);
    expect(basesAsked).toEqual([]);
    expect((await lr("review", "--criterion", "regressions", "--agent", "claude", "--pr", "7", "--base", "main")).code).toBe(0);
    expect(basesAsked).toEqual(["7"]);
    // A URL of another repository names no remote.
    expect((await lr("review", "--criterion", "tests", "--agent", "claude", "--pr", "https://github.com/other/repo/pull/7")).err).toContain("No remote of this repository is other/repo");
  });
});

/** A bare remote at …/acme/api.git with main, and the feature branch as pull request 7. */
function withRemote(): void {
  const remote = join(scratch, "acme", "api.git");
  mkdirSync(remote, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", remote]);
  repo.git("remote", "add", "origin", remote);
  repo.git("push", "-q", "origin", "main", "feature:refs/pull/7/head");
}

describe("lr review, what it reviews and how", () => {
  it("lets the reviewer of a fetched pull request read its code only, unless --run", async () => {
    setUp();
    withRemote();
    repo.git("checkout", "-q", "main");
    const fetched = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(fetched.out).toContain("The reviewer reads the pull request's code and runs none of it (--run lets it).");
    expect(promptOf(fetched.out)).toContain("Do not run the branch's code: no install, no build, no test, no app.");
    expect(new Evals(repo.dir).get(1).agents[0]!.readOnly).toBe(true);
    const run = await lr("review", "--criterion", "tests", "--agent", "claude", "--pr", "7", "--run");
    expect(run.out).not.toContain("runs none of it");
    expect(promptOf(run.out)).toContain("You may run the branch's code in your checkout");
    // The pull request again, unchanged: its branch is no branch of the user's, and stays read-only.
    await submit(1, "a1", fakeResult(promptOf(fetched.out), ["bugs"]));
    expect(promptOf((await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7")).out)).toContain("Do not run the branch's code");
    // So does a pass lr brief adds on its evaluation.
    const briefed = await lr("brief", "1", "--other-branch", "--agent", "claude=security");
    expect(promptOf(briefed.out)).toContain("Do not run the branch's code");
    // On the user's own branch, the reviewer may run the code.
    repo.git("checkout", "-q", "feature");
    expect(promptOf((await lr("review", "--criterion", "bugs", "--agent", "claude")).out)).toContain("You may run the branch's code in your checkout");
  });

  it("fetches another pull request at the same commit into its own branch, read-only", async () => {
    setUp();
    withRemote();
    repo.git("push", "-q", "origin", "feature:refs/pull/8/head");
    repo.git("checkout", "-q", "main");
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7")).code).toBe(0);
    const eight = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "8");
    expect(eight.out).toContain("Evaluation #2 of pull request #8 (branch lr/pr-8), lr/pr-8 → origin/main: new");
    expect(promptOf(eight.out)).toContain("Do not run the branch's code");
  });

  it("refuses to fetch a pull request into its branch while a checkout has it, and says what to do", async () => {
    setUp();
    withRemote();
    repo.git("checkout", "-q", "main");
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7")).code).toBe(0);
    repo.git("checkout", "-q", "lr/pr-7");
    expect((await lr("review", "--criterion", "tests", "--agent", "claude", "--pr", "7")).err).toContain("lr/pr-7 is checked out: switch that checkout to another branch");
  });

  it("reviews the user's own branch with its analysis when it is at the pull request's commit", async () => {
    setUp();
    withRemote();
    writeFileSync(join(scratch, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--manifest", join(scratch, "manifest.json"))).code).toBe(0);
    const r = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(r.err).toBe("");
    expect(r.out).toContain("Evaluation #1 of pull request #7 (branch feature), feature → main: kept, with its passes and remarks, with its analysis");
    expect(r.out).not.toContain("runs none of it");
    expect(new Evals(repo.dir).list()).toHaveLength(1);
  });

  it("fetches the pull request when the user's branch at its commit is evaluated against another target", async () => {
    setUp();
    withRemote();
    repo.git("branch", "develop", "main");
    writeFileSync(join(scratch, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--manifest", join(scratch, "manifest.json"), "--base", "develop")).code).toBe(0);
    const r = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(r.out).toContain("Evaluation #2 of pull request #7 (branch lr/pr-7), lr/pr-7 → origin/main: new, without an analysis");
  });

  it("fetches the target --base names for a pull request, when it exists only on the remote", async () => {
    setUp();
    withRemote();
    repo.git("push", "-q", "origin", "main:develop");
    repo.git("checkout", "-q", "main");
    expect(repo.git("branch", "--list", "develop").trim()).toBe("");
    basesAsked = [];
    const r = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7", "--base", "develop");
    expect(r.err).toBe("");
    expect(r.out).toContain("lr/pr-7 → origin/develop");
    expect(basesAsked).toEqual(["7"]);
    // Without --base and without gh, lr asks for it.
    let err = "";
    const noGh = await main(["review", "--criterion", "tests", "--agent", "claude", "--pr", "7"], { cwd: repo.dir, env: {}, home, out: () => {}, err: (s) => (err += s), assets: ASSETS });
    expect(noGh).toBe(1);
    expect(err).toContain("Pass --base: the branch pull request 7 goes into.");
    // With --base, a gh that cannot answer leaves a bare number to origin.
    const failing = () => {
      throw new Error("gh could not tell.");
    };
    expect(await main(["review", "--criterion", "tests", "--agent", "claude", "--pr", "7", "--base", "main"], { cwd: repo.dir, env: {}, home, out: () => {}, err: () => {}, assets: ASSETS, pullRequest: failing })).toBe(0);
  });

  it("fetches a bare pull request number from the repository gh names, not origin, in a fork's clone", async () => {
    setUp();
    withRemote();
    repo.git("remote", "rename", "origin", "upstream");
    const fork = join(scratch, "me", "api.git");
    mkdirSync(fork, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", fork]);
    repo.git("remote", "add", "origin", fork);
    repo.git("push", "-q", "origin", "main");
    repo.git("checkout", "-q", "main");
    const r = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(r.err).toBe("");
    expect(r.out).toContain("Evaluation #1 of pull request #7 (branch lr/pr-7), lr/pr-7 → upstream/main: new");
    expect(new Evals(repo.dir).get(1).headSha).toBe(repo.git("rev-parse", "feature").trim());
  });

  it("reviews the current branch against --base, else the target it was last evaluated against", async () => {
    setUp();
    repo.git("branch", "develop", "main");
    // A branch analysed against develop: a review without --base keeps that target and its analysis.
    writeFileSync(join(scratch, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--manifest", join(scratch, "manifest.json"), "--base", "develop")).code).toBe(0);
    const kept = await lr("review", "--criterion", "bugs", "--agent", "claude");
    expect(kept.out).toContain("Evaluation #1, feature → develop: kept, with its passes and remarks, with its analysis");
    // --base names another target: a new evaluation, against it.
    const other = await lr("review", "--criterion", "bugs", "--agent", "claude", "--base", "main");
    expect(other.out).toContain("Evaluation #2, feature → main: new, without an analysis");
    expect(new Evals(repo.dir).get(2).base).toBe("main");
    // A review refused on #1 leaves the commands without a number on #2.
    expect((await lr("review", "--criterion", "perf", "--agent", "claude", "--base", "develop")).err).toContain("Unknown criterion: perf.");
    expect((await lr("show")).out).toContain("feature → main");
  });

  it("leaves no evaluation behind a criterion the branch does not have, and says verify has nothing to judge", async () => {
    setUp();
    expect((await lr("review", "--criterion", "perf", "--agent", "claude")).err).toContain("Unknown criterion: perf.");
    expect(new Evals(repo.dir).list()).toEqual([]);
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude")).code).toBe(0);
    const shown = (await lr("show")).out;
    expect(shown).toContain("Verify: no analysis to verify: lr prepare writes one.");
    expect(shown).not.toContain("lr brief --verify");
    const html = readFileSync(new Evals(repo.dir).pageFile(1), "utf8");
    expect(readPageData(html).view.evaluation.manifest).toBeNull();
  });

  it("keeps the analysis of an lr prepare that claims the branch while it starts the evaluation, and adds its pass there", () => {
    setUp();
    const evals = new Evals(repo.dir);
    const rival = new Evals(repo.dir);
    const claim = (evals as any).claim.bind(evals);
    (evals as any).claim = (file: string, id: number) => {
      rival.prepare({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
      return claim(file, id);
    };
    const { evaluation: e, created } = evals.forReview({ base: "main", head: "feature", createdBy: "me", agents: [{ runner: "claude", criteria: ["bugs"] }] });
    expect(created).toBe(false);
    expect(evals.list().map((x) => x.id)).toEqual([e.id]);
    expect(evals.get(e.id).manifest?.intent.request).toBe("Double f.");
    // Its pass goes to that evaluation, on its analysis.
    expect(evals.get(e.id).agents.map((a) => [a.id, a.criteria, a.analysis])).toEqual([["a1", ["bugs"], 1]]);
  });
});

describe("a pull request as lr review is given it", () => {
  it("is a number, with or without #, or a link, with or without a trailing path", () => {
    expect(parsePullRequest("7")).toEqual({ number: 7, repo: null });
    expect(parsePullRequest("#7")).toEqual({ number: 7, repo: null });
    expect(parsePullRequest("https://github.com/acme/api/pull/7")).toEqual({ number: 7, repo: "acme/api" });
    expect(parsePullRequest("https://github.com/acme/api/pull/7/files?w=1")).toEqual({ number: 7, repo: "acme/api" });
    expect(parsePullRequest("https://github.com/acme/api/issues/7")).toBeNull();
    expect(parsePullRequest("https://gitlab.com/acme/api/-/merge_requests/7")).toBeNull();
    expect(parsePullRequest("seven")).toBeNull();
  });

  it("is fetched from the remote whose address names its repository, an SSH one included", () => {
    setUp();
    repo.git("remote", "add", "origin", "https://github.com/someone/fork.git");
    repo.git("remote", "add", "upstream", "git@github.com:Acme/API.git");
    expect(pullRequestRemote(repo.dir, "acme/api")).toBe("upstream");
    expect(pullRequestRemote(repo.dir, null)).toBe("origin");
    expect(() => pullRequestRemote(repo.dir, "other/repo")).toThrow("No remote of this repository is other/repo");
  });
});
