import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { fakeResult, MANIFEST } from "./helpers.ts";
import { ASSETS, repo, home, scratch, setUp, basesAsked, lr, promptOf, submit, withRemote, setBasesAsked } from "./review-shared.ts";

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
    const bugs = promptOf((await lr("review", "--criterion", "bugs", "--agent", "claude")).out);
    expect(bugs).toContain("You may run the branch's code in your checkout");
    // Only a criterion whose guide asks for it runs the whole suite: the others run the tests they pick.
    expect(bugs).toContain("Run the whole test suite only when the guide of one of your criteria");
    expect(bugs).toContain("Build only when");
    // No regressions' guide asks for it: its reviewer still runs the whole suite and the build.
    const regressions = promptOf((await lr("review", "--criterion", "regressions", "--agent", "claude")).out);
    expect(regressions).toContain("Run the whole test suite and the build.");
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
    expect((await lr("analyze", "--manifest", join(scratch, "manifest.json"))).code).toBe(0);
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
    expect((await lr("analyze", "--manifest", join(scratch, "manifest.json"), "--base", "develop")).code).toBe(0);
    const r = await lr("review", "--criterion", "bugs", "--agent", "claude", "--pr", "7");
    expect(r.out).toContain("Evaluation #2 of pull request #7 (branch lr/pr-7), lr/pr-7 → origin/main: new, without an analysis");
  });

  it("fetches the target --base names for a pull request, when it exists only on the remote", async () => {
    setUp();
    withRemote();
    repo.git("push", "-q", "origin", "main:develop");
    repo.git("checkout", "-q", "main");
    expect(repo.git("branch", "--list", "develop").trim()).toBe("");
    setBasesAsked([]);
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
    expect((await lr("analyze", "--manifest", join(scratch, "manifest.json"), "--base", "develop")).code).toBe(0);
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
    expect(shown).toContain("Verify: no analysis to verify: lr analyze writes one.");
    expect(shown).not.toContain("lr verify");
    const html = readFileSync(new Evals(repo.dir).pageFile(1), "utf8");
    expect(readPageData(html).view.evaluation.manifest).toBeNull();
  });

  it("keeps the analysis of an lr analyze that claims the branch while it starts the evaluation, and adds its pass there", () => {
    setUp();
    const evals = new Evals(repo.dir);
    const rival = new Evals(repo.dir);
    const claim = (evals as any).claim.bind(evals);
    (evals as any).claim = (file: string, id: number) => {
      rival.analyze({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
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
