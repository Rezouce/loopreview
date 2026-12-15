import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPageData } from "../src/core/page.ts";
import { publishBranches } from "../src/core/split.ts";
import { repo, home, lr, setUp, writePlan, changes, treeOf } from "./split-shared.ts";

describe("lr split", () => {
  it("keeps the split for the evaluation's page and for the pull requests' descriptions, from a chunk's branch too", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify({ intent: { request: "Parser and UI.", why: "Users need both." }, acceptance_criteria: [{ id: "parses", what: "The parser parses" }], invariants: [], assumptions: [], decisions: [], evidence: [{ id: "t", proves: ["parses"], how: "npm test", expect: "It passes", shows: "The test report" }] }));
    expect((await lr("analyze", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const pageFile = (await lr("page", "1")).out.split("\n")[0]!;
    expect(readPageData(readFileSync(pageFile, "utf8")).split).toBeNull();
    expect((await lr("split", "--markdown")).err).toContain("was not split at its current commit");

    const { changes: all, headSha, byFile } = await changes();
    const [parserHunk, uiHunk] = byFile("src/shared.ts");
    const rest = all.map((c) => c.id).filter((id) => id !== parserHunk && id !== uiHunk);
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "split/parser", title: "Add the [parser](https://evil.example) for @team, #3, ops@corp.example, www.evil.example and https://bare.example", changes: [parserHunk, ...rest] },
      { branch: "split/ui", title: "Change the UI line", changes: [uiHunk], after: "split/parser" },
    ]));
    const split = readPageData(readFileSync(pageFile, "utf8")).split!;
    expect(split.chunks.map((c) => [c.branch, c.pullRequestBase, c.pullRequestUrl])).toEqual([
      ["split/parser", "main", null],
      ["split/ui", "split/parser", null],
    ]);

    // The owner checks each chunk on its branch, then records the pull requests from there.
    repo.git("checkout", "-q", "split/ui");
    expect((await lr("split", "--link", "nope=https://x.example")).err).toContain("No chunk on the branch nope");
    const pasted = await lr("split", "--link", "https://me:s3cret@github.com/o/r/pull/12");
    expect(pasted.err).toContain("Invalid --link: expected BRANCH=URL");
    expect(pasted.err).not.toContain("s3cret");
    const linked = await lr("split", "--link", "  split/parser=https://github.com/o/r/pull/12 ", "--link", "split/ui=https://github.com/o/r/pull/13");
    expect(linked.out).toContain("split/ui  https://github.com/o/r/pull/13");
    expect(readPageData(readFileSync(pageFile, "utf8")).split!.chunks[1]!.pullRequestUrl).toBe("https://github.com/o/r/pull/13");

    for (const bad of ["split/ui=", "split/ui=javascript:alert(1)", "split/ui=file:///etc/passwd", "split/ui=https://me:s3cret@github.com/o/r/pull/13"]) {
      const refused = await lr("split", "--link", "split/parser=https://github.com/o/r/pull/99", "--link", bad);
      expect(refused.err).toContain("must be an http or https address, with no user name or password in it");
      expect(refused.err).not.toContain("s3cret");
    }
    expect(readPageData(readFileSync(pageFile, "utf8")).split!.chunks.map((c) => c.pullRequestUrl)).toEqual(["https://github.com/o/r/pull/12", "https://github.com/o/r/pull/13"]);

    const md = (await lr("split", "--markdown", "--chunk", "split/ui")).out;
    expect(md).toContain("### Split\n\n`feature` is split into 2 pull requests, each reviewable on its own. One under another comes after it");
    expect(md).toContain("- [#12](https://github.com/o/r/pull/12) Add the \\[parser\\]\\(https\\://evil.example\\) for \\@\u2060team, \\#\u20603, ops\\@\u2060corp.example, www\\.evil.example and https\\://bare.example (`split/parser` → `main`, +");
    expect(md).toContain("  - [#13](https://github.com/o/r/pull/13) Change the UI line (`split/ui` → `split/parser`, +1 −1) **← this pull request**");
  });

  it("says independent chunks merge in any order", async () => {
    setUp();
    const { headSha, byFile, changes: all } = await changes();
    const [parserHunk] = byFile("src/shared.ts");
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "x", title: "X", changes: [parserHunk] },
      { branch: "y", title: "Y", changes: all.map((c) => c.id).filter((id) => id !== parserHunk) },
    ]));
    const md = (await lr("split", "--markdown")).out;
    expect(md).toContain("Each one can be merged on its own, in any order.");
    expect(md).toContain("\n- X (`x` → `main`");
    expect(md).toContain("\n- Y (`y` → `main`");

    await lr("split", "--link", "x=https://example.com/a_(b)");
    expect((await lr("split", "--markdown")).out).toContain("- [pull request](https://example.com/a_%28b%29) X (`x` → `main`");
  });

  it("refuses a plan with a doubled branch, an unknown after, a short head, a branch git cannot hold, or no JSON", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const refusal = async (head: string, chunks: unknown[]) => (await lr("split", "--base", "main", "--plan", writePlan(head, chunks))).err;
    expect(await refusal(headSha, [
      { branch: "a", title: "A", changes: ids.slice(0, 2) },
      { branch: "a", title: "A again", changes: ids.slice(2) },
    ])).toContain("Two chunks use the branch a.");
    expect(await refusal(headSha, [{ branch: "a", title: "A", changes: ids, after: "ghost" }])).toContain("Chunk a comes after ghost, which is no chunk of the plan.");
    expect(await refusal(headSha.slice(0, 6), [{ branch: "a", title: "A", changes: ids }])).toContain("run lr split again");
    repo.git("branch", "s/a", "main");
    expect(await refusal(headSha, [{ branch: "s", title: "S", changes: ids }])).toContain("git cannot hold both s and s/a");
    expect(await refusal(headSha, [
      { branch: "t", title: "T", changes: ids.slice(0, 2) },
      { branch: "t/u", title: "U", changes: ids.slice(2) },
    ])).toContain("git cannot hold both");
    writeFileSync(join(home, "broken.json"), '{ "head": ');
    expect((await lr("split", "--base", "main", "--plan", join(home, "broken.json"))).err).toContain("The plan is not valid JSON");
    expect(repo.git("branch", "--list", "a", "s", "t", "t/u")).toBe("");
  });

  it("moves no branch when git refuses one of them", () => {
    setUp();
    repo.git("branch", "s/a", "main");
    const sha = repo.git("rev-parse", "feature").trim();
    expect(() => publishBranches(repo.dir, [{ branch: "t", sha, expectedBranchSha: null }, { branch: "s", sha, expectedBranchSha: null }])).toThrow("Git refused the branches, so none moved");
    expect(repo.git("branch", "--list", "t", "s")).toBe("");
  });

  it("moves no branch that changed since the plan was checked", () => {
    setUp();
    const sha = repo.git("rev-parse", "feature").trim();
    const mainSha = repo.git("rev-parse", "main").trim();
    repo.git("branch", "late", "main");
    // Created after the check, which saw no branch "late".
    expect(() => publishBranches(repo.dir, [{ branch: "fresh", sha, expectedBranchSha: null }, { branch: "late", sha, expectedBranchSha: null }])).toThrow("Git refused the branches, so none moved");
    // Moved after the check, which saw it at another commit.
    expect(() => publishBranches(repo.dir, [{ branch: "late", sha, expectedBranchSha: sha }])).toThrow("Git refused the branches, so none moved");
    expect(repo.git("rev-parse", "late").trim()).toBe(mainSha);
    expect(repo.git("branch", "--list", "fresh")).toBe("");
  });

  it("never moves the branch a symbolic ref names", async () => {
    setUp();
    const mainSha = repo.git("rev-parse", "main").trim();
    repo.git("symbolic-ref", "refs/heads/alias", "refs/heads/main");
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "alias", title: "All", changes: all.map((c) => c.id) }]), "--force");
    expect(refused.err).toContain("alias is a symbolic ref to refs/heads/main");

    const sha = repo.git("rev-parse", "feature").trim();
    publishBranches(repo.dir, [{ branch: "alias", sha, expectedBranchSha: mainSha }]);
    expect(repo.git("rev-parse", "main").trim()).toBe(mainSha);
    expect(repo.git("rev-parse", "alias").trim()).toBe(sha);
  });

  it("protects the local branch behind origin/HEAD, and a protected branch written in another case", async () => {
    setUp();
    const mainSha = repo.git("rev-parse", "main").trim();
    repo.git("remote", "add", "origin", repo.dir);
    repo.git("update-ref", "refs/remotes/origin/main", "main");
    repo.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const viaRemote = await lr("split", "--base", "origin/HEAD", "--plan", writePlan(headSha, [{ branch: "main", title: "All", changes: ids }]), "--force");
    expect(viaRemote.err).toContain("would replace main, the branch split or its base");
    const otherCase = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "MAIN", title: "All", changes: ids }]), "--force");
    expect(otherCase.err).toContain("Chunk MAIN would replace main, the branch split or its base");
    expect(repo.git("rev-parse", "main").trim()).toBe(mainSha);
  });

  it("protects the base named by an abbreviated ref", async () => {
    setUp();
    const mainSha = repo.git("rev-parse", "main").trim();
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "heads/main", "--plan", writePlan(headSha, [{ branch: "main", title: "All", changes: all.map((c) => c.id) }]), "--force");
    expect(refused.err).toContain("would replace main, the branch split or its base");
    expect(repo.git("rev-parse", "main").trim()).toBe(mainSha);
  });

  it("starts the chunks from the merge base when the base has moved on", async () => {
    setUp();
    const mergeBase = repo.git("merge-base", "main", "feature").trim();
    repo.git("checkout", "-q", "main");
    repo.write("later-on-main.txt", "main moved on\n");
    repo.commit("Main moves on");
    repo.git("checkout", "-q", "feature");
    const { changes: all, headSha } = await changes();
    expect(all.some((c) => c.file === "later-on-main.txt")).toBe(false);
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "All", changes: all.map((c) => c.id) }]))).code).toBe(0);
    expect(repo.git("rev-parse", "a^").trim()).toBe(mergeBase);
    expect(treeOf("a")).toBe(treeOf("feature"));
  });

  it("runs none of the user's diff programs or text conversions", async () => {
    setUp();
    const program = join(home, "diff-program.sh");
    const marker = join(home, "diff-ran").replace(/\\/g, "/");
    writeFileSync(program, `#!/bin/sh\necho ran >> "${marker}"\ncat "$1"\n`);
    chmodSync(program, 0o755);
    repo.git("config", "diff.external", program.replace(/\\/g, "/"));
    repo.git("config", "diff.shout.textconv", program.replace(/\\/g, "/"));
    writeFileSync(join(repo.dir, ".git", "info", "attributes"), "*.ts diff=shout\n");
    repo.git("diff", "main", "feature", "--", "src/shared.ts");
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const { changes: all, headSha } = await changes();
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "All", changes: all.map((c) => c.id) }]))).code).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(treeOf("a")).toBe(treeOf("feature"));
  });

  it("runs no file system monitor of the repository on its own index", async () => {
    setUp();
    const monitor = join(home, "monitor.sh");
    const marker = join(home, "monitor-ran").replace(/\\/g, "/");
    writeFileSync(monitor, `#!/bin/sh\necho ran >> "${marker}"\n`);
    chmodSync(monitor, 0o755);
    repo.git("config", "core.fsmonitor", monitor.replace(/\\/g, "/"));
    repo.git("status", "--short");
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const { changes: all, headSha } = await changes();
    rmSync(marker, { force: true });
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", changes: all.map((c) => c.id) }]))).code).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses an after that is not text, before making any branch", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", changes: all.map((c) => c.id), after: 5 }]));
    expect(refused.err).toContain('Chunk a: "after" is not a branch name.');
    expect(repo.git("branch", "--list", "a")).toBe("");
  });

  it("lists a chain of three chunks whole and in order", async () => {
    setUp();
    const { changes: all, headSha, byFile } = await changes();
    const [parserHunk, uiHunk] = byFile("src/shared.ts");
    const rest = all.map((c) => c.id).filter((id) => id !== parserHunk && id !== uiHunk);
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "c", title: "Third", changes: rest, after: "b" },
      { branch: "a", title: "First", changes: [parserHunk] },
      { branch: "b", title: "Second", changes: [uiHunk], after: "a" },
    ]));
    const md = (await lr("split", "--markdown")).out;
    expect(md).toMatch(/\n- First \(`a` → `main`[^\n]*\n {2}- Second \(`b` → `a`[^\n]*\n {4}- Third \(`c` → `b`/);
  });
});
