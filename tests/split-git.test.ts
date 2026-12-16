import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkPlan, createChunks, findSplit, listChanges, publishBranches, saveSplit, splitMarkdown, type Change, type Split } from "../src/core/split.ts";
import { hunkCoordinates } from "../src/core/diff.ts";
import { makeRepo } from "./helpers.ts";
import { repo, home, lr, setUp, writePlan, changes, treeOf, setRepo, setHome } from "./split-shared.ts";

describe("lr split", () => {
  it("refuses to publish a branch that moved while the plan was checked", async () => {
    setUp();
    repo.git("branch", "a", "main");
    const all = listChanges(repo.dir, "main", "feature");
    const plan = { head: all.headSha, chunks: [{ branch: "a", title: "A", changes: all.changes.map((c) => c.id) }] };
    const [checked] = checkPlan(repo.dir, all, plan, true, { branches: new Set(), checkedOut: new Set() });
    repo.git("branch", "-f", "a", "feature");
    const sha = repo.git("rev-parse", "feature").trim();
    expect(() => publishBranches(repo.dir, [{ branch: "a", sha, expectedBranchSha: checked!.expectedBranchSha }])).toThrow("Git refused the branches, so none moved");
  });

  it("reads a hunk header that leaves out a length of one", () => {
    expect(hunkCoordinates("@@ -3 +3,2 @@ f()")).toEqual({ oldStart: 3, oldCount: 1, newStart: 3, newCount: 2, header: "f()" });
    expect(hunkCoordinates("@@ -3,0 +4 @@")).toMatchObject({ oldCount: 0, newCount: 1 });
  });

  it("refuses a blank title and changes that are not text", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "a", title: "   ", changes: ids },
      { branch: "b", title: "B", changes: [ids[0], 7] },
    ]));
    expect(refused.err).toContain('Chunk a has no "title".');
    expect(refused.err).toContain('Chunk b has no "changes", or one that is not text.');
    expect(repo.git("branch", "--list", "a", "b")).toBe("");
  });

  it("finds the latest of two splits that hold the same chunk branch", () => {
    const common = mkdtempSync(join(tmpdir(), "lr-common-"));
    try {
      const made = (headSha: string, createdAt: string): Split => ({
        sourceBranch: headSha, base: "main", mergeBaseSha: "b", headSha, createdAt,
        chunks: [{ branch: "x", title: headSha, after: null, pullRequestBase: "main", sha: `${headSha}-x`, changes: [], sharedChangeIds: [], added: 0, removed: 0, pullRequestUrl: null, rating: null }],
      });
      saveSplit(common, made("newer", "2026-02-01T00:00:00.000Z"));
      saveSplit(common, made("older", "2026-01-01T00:00:00.000Z"));
      expect(findSplit(common, "elsewhere", "x")?.headSha).toBe("newer");
    } finally {
      rmSync(common, { recursive: true, force: true });
    }
  });

  it("refuses --chunk for a branch that is no chunk of the split", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", changes: all.map((c) => c.id) }]));
    expect((await lr("split", "--markdown", "--chunk", "nope")).err).toContain("No chunk on the branch nope: a.");
  });

  it("protects the branch an alias names, when the alias is given as the base", async () => {
    setUp();
    const mainSha = repo.git("rev-parse", "main").trim();
    repo.git("symbolic-ref", "refs/heads/trunk", "refs/heads/main");
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "trunk", "--plan", writePlan(headSha, [{ branch: "main", title: "All", changes: all.map((c) => c.id) }]), "--force");
    expect(refused.err).toContain("would replace main, the branch split or its base");
    expect(repo.git("rev-parse", "main").trim()).toBe(mainSha);
  });

  it("splits against the default branch when no base is given", async () => {
    setUp();
    const listed = JSON.parse((await lr("split", "--json")).out) as { base: string; changes: Change[] };
    expect(listed.base).toBe("main");
    expect(listed.changes.map((c) => c.id)).toEqual((await changes()).changes.map((c) => c.id));
  });

  it("protects the branch split when --head names it by its full ref, from a detached checkout", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    repo.git("checkout", "-q", "--detach", "feature");
    const refused = await lr("split", "--base", "main", "--head", "refs/heads/feature", "--plan", writePlan(headSha, [{ branch: "feature", title: "All", changes: all.map((c) => c.id) }]), "--force");
    expect(refused.err).toContain("would replace feature, the branch split or its base");
    expect(repo.git("rev-parse", "feature").trim()).toBe(headSha);
  });

  it("splits the same way whatever the user's diff settings", async () => {
    setUp();
    repo.git("config", "diff.noprefix", "true");
    repo.git("config", "diff.mnemonicPrefix", "true");
    const { changes: all, headSha } = await changes();
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "All", changes: all.map((c) => c.id) }]))).code).toBe(0);
    expect(treeOf("a")).toBe(treeOf("feature"));
  });

  it("keeps a submodule change whatever the repository or the user set to hide or expand it", async () => {
    setRepo(makeRepo());
    setHome(mkdtempSync(join(tmpdir(), "lr-home-")));
    repo.write(".gitmodules", '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n\tignore = all\n');
    repo.write("a.txt", "one\n");
    const first = repo.commit("Base");
    repo.git("update-index", "--add", "--cacheinfo", `160000,${first},lib`);
    repo.git("commit", "-q", "-m", "Add lib");
    repo.git("checkout", "-q", "-b", "feature");
    repo.git("update-index", "--cacheinfo", `160000,${repo.git("rev-parse", "HEAD").trim()},lib`);
    repo.write("a.txt", "two\n");
    repo.git("add", "a.txt");
    repo.git("commit", "-q", "-m", "Move lib");
    repo.git("config", "diff.ignoreSubmodules", "all");
    repo.git("config", "diff.submodule", "log");
    const { changes: all, headSha } = await changes();
    expect(all.map((c) => c.file).sort()).toEqual(["a.txt", "lib"]);
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "All", changes: all.map((c) => c.id) }]))).code).toBe(0);
    expect(treeOf("a")).toBe(treeOf("feature"));
  });

  it("refuses a branch name git does not allow, and leaves no index behind", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "bad..name", title: "Bad", changes: ids }]));
    expect(refused.err).toContain('"bad..name" is not a valid branch name.');
    // check-ref-format --branch alone reads @{-1} as the branch checked out before, and accepts it.
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "@{-1}", title: "Previous", changes: ids }]))).err).toContain('"@{-1}" is not a valid branch name.');
    expect(repo.git("for-each-ref", "--format=%(refname:short)", "refs/heads/").split("\n").filter(Boolean).sort()).toEqual(["feature", "main"]);

    const indexes = join(repo.dir, ".git", "loopreview", "split");
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", changes: ids }]))).code).toBe(0);
    expect(readdirSync(indexes)).toEqual([]);
    const all2 = listChanges(repo.dir, "main", "feature");
    const common = repo.git("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    const missingAFile = { ...all2, sections: all2.sections.slice(1) };
    expect(() => createChunks(repo.dir, common, missingAFile, { head: all2.headSha, chunks: [{ branch: "b", title: "B", changes: ids }] }, { sourceBranch: "feature", kept: { branches: new Set(), checkedOut: new Set() } })).toThrow();
    expect(readdirSync(indexes)).toEqual([]);
  });

  it("rewrites only the pages of the head it splits", async () => {
    setUp();
    const manifest = join(home, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ intent: { request: "Other.", why: "Users need it." }, acceptance_criteria: [{ id: "works", what: "It works" }], invariants: [], assumptions: [], decisions: [], evidence: [{ id: "t", proves: ["works"], how: "npm test", expect: "It passes", shows: "The test report" }] }));
    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("other.txt", "other\n");
    repo.commit("Other work");
    expect((await lr("analyze", "--base", "main", "--manifest", manifest)).code).toBe(0);
    const otherPage = (await lr("page", "1")).out.split("\n")[0]!;
    const before = readFileSync(otherPage, "utf8");

    repo.git("checkout", "-q", "feature");
    const { changes: all, headSha } = await changes();
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "All", changes: all.map((c) => c.id) }]));
    await lr("split", "--link", "a=https://github.com/o/r/pull/1");
    expect(readFileSync(otherPage, "utf8")).toBe(before);
  });

  it("writes an address that is not http or https as text in the description, never as a link", () => {
    const chunk = (branch: string, pullRequestUrl: string) => ({
      branch, title: branch.toUpperCase(), after: null, pullRequestBase: "main", sha: "s", changes: [], sharedChangeIds: [], added: 1, removed: 0, pullRequestUrl, rating: null,
    });
    const split: Split = { sourceBranch: "f", base: "main", mergeBaseSha: "b", headSha: "h", createdAt: "", chunks: [chunk("x", "javascript:alert(1)"), chunk("y", "https://github.com/o/r/pull/2")] };
    const md = splitMarkdown(split);
    expect(md).toContain("\n- X (`x` → `main`, +1 −0)");

    const odd = splitMarkdown({ ...split, sourceBranch: "a`b", chunks: [{ ...chunk("y", "https://github.com/o/r/pull/2"), sharedChangeIds: ["C1", "C2"] }] });
    expect(odd).toContain("`` a`b `` is split into 1 pull requests");
    expect(odd).toContain("+1 −0, shares 2 changes with another pull request)");
    expect(md).not.toContain("javascript:");
    expect(md).toContain("- [#2](https://github.com/o/r/pull/2) Y (`y` → `main`");
  });

  it("runs no hook of the repository when it moves the branches", async () => {
    setUp();
    const hook = join(repo.dir, ".git", "hooks", "reference-transaction");
    writeFileSync(hook, '#!/bin/sh\necho ran >> "$(git rev-parse --git-dir)/hook-ran"\n');
    chmodSync(hook, 0o755);
    const marker = join(repo.dir, ".git", "hook-ran");
    repo.git("branch", "hook-check", "main");
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const { changes: all, headSha } = await changes();
    expect((await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", changes: all.map((c) => c.id) }]))).code).toBe(0);
    expect(repo.git("branch", "--list", "a")).not.toBe("");
    expect(existsSync(marker)).toBe(false);
  });

  it("keeps a title on one line, and a file whose mode and text both change in one piece", async () => {
    setUp();
    repo.write("schema.sql", "select 1;\nselect 3;\n");
    repo.git("add", "-A");
    repo.git("update-index", "--chmod=+x", "schema.sql");
    repo.git("commit", "-q", "-m", "Mode and text");
    const { changes: all, headSha, byFile } = await changes();
    expect(byFile("schema.sql")).toHaveLength(1);
    expect(all.find((c) => c.file === "schema.sql")!.wholeFileReason).toBe("mode");

    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "First line\n- second line", changes: all.map((c) => c.id) }]));
    expect(made.code).toBe(0);
    expect(repo.git("log", "-1", "--format=%s", "a").trim()).toBe("First line - second line");
    expect(treeOf("a")).toBe(treeOf("feature"));
  });

  it("finds the split from a detached checkout of a chunk, or from the branch named with --head", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    repo.git("checkout", "-q", "--detach", "split/all");
    expect((await lr("split", "--link", "split/all=https://github.com/o/r/pull/5")).code).toBe(0);
    repo.git("checkout", "-q", "main");
    expect((await lr("split", "--head", "split/all", "--markdown")).out).toContain("[#5](https://github.com/o/r/pull/5) All (`split/all` → `main`");

    // Once the chunk moves on (a fix after review), its name still finds the split.
    repo.git("checkout", "-q", "split/all");
    repo.write("later.txt", "a fix\n");
    repo.commit("Fix after review");
    expect((await lr("split", "--markdown", "--chunk", "split/all")).out).toContain("All (`split/all` → `main`, +");
  });
});
