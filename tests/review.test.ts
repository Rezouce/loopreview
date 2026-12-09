import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { parsePullRequest } from "../src/core/chunks.ts";
import { pullRequestRemote } from "../src/core/git.ts";
import { readPageData } from "../src/core/page.ts";
import { fakeResult, FIX_AT, MANIFEST, stateIn, verdictsAsked } from "./helpers.ts";
import { repo, scratch, setUp, basesAsked, lr, promptOf, submit, securityResult, withRemote, setBasesAsked } from "./review-shared.ts";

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
    setBasesAsked([]);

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
    setBasesAsked([]);
    expect((await lr("review", "--criterion", "security", "--agent", "claude", "--pr", "https://github.com/acme/api/pull/7", "--base", "main")).code).toBe(0);
    expect(basesAsked).toEqual([]);
    expect((await lr("review", "--criterion", "regressions", "--agent", "claude", "--pr", "7", "--base", "main")).code).toBe(0);
    expect(basesAsked).toEqual(["7"]);
    // A URL of another repository names no remote.
    expect((await lr("review", "--criterion", "tests", "--agent", "claude", "--pr", "https://github.com/other/repo/pull/7")).err).toContain("No remote of this repository is other/repo");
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
