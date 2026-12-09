import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createChunks, listChanges, type Split } from "../src/core/split.ts";
import { makeRepo } from "./helpers.ts";
import { repo, lr, setUp, writePlan, changes, treeOf, setRepo, setHome } from "./split-shared.ts";

describe("lr split", () => {
  it("lists the branch's changes, a hunk each, or a whole file when it cannot be cut", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    expect(headSha).toBe(repo.git("rev-parse", "HEAD").trim());
    expect(all.filter((c) => c.file === "src/shared.ts").map((c) => c.headLines)).toEqual([
      { start: 1, end: 6 },
      { start: 33, end: 39 },
    ]);
    // The lines of the base each change replaces: none for an added file.
    expect(all.find((c) => c.file === "src/parser.ts")!.baseLines).toBeNull();
    expect(all.find((c) => c.file === "schema.sql")!.baseLines).not.toBeNull();
    const reason = (file: string) => all.find((c) => c.file === file)!.wholeFileReason;
    expect([reason("src/parser.ts"), reason("old.txt"), reason("logo.bin")]).toEqual(["added", "deleted", "binary"]);
    // A removed SQL comment starts with "---" in the diff, like a file header: it is still a removed line.
    expect(all.find((c) => c.file === "schema.sql")).toMatchObject({ added: 0, removed: 1, firstChangedLine: "-- a comment to drop" });
    const text = (await lr("split", "--base", "main")).out;
    expect(text).toMatch(/^src\/shared\.ts\n {2}C\d+ +\+1 -1 {2}lines 1-6 {2}parser change$/m);
    expect(text).toContain(`"head": "${headSha.slice(0, 12)}"`);
  });

  it("names a renamed file the way git quotes it, decoded", async () => {
    setRepo(makeRepo());
    setHome(mkdtempSync(join(tmpdir(), "lr-home-")));
    repo.write("plain.txt", "same content\n");
    repo.commit("Base");
    repo.git("checkout", "-q", "-b", "feature");
    // A double quote makes git quote the path; Windows cannot hold one in a file name, so the index makes it.
    const blob = repo.git("rev-parse", "HEAD:plain.txt").trim();
    repo.git("rm", "-q", "--cached", "plain.txt");
    repo.git("-c", "core.protectNTFS=false", "update-index", "--add", "--cacheinfo", `100644,${blob},say "hi".txt`);
    repo.git("commit", "-q", "-m", "Rename");
    const { changes: all } = await changes();
    expect(all.map((c) => [c.file, c.wholeFileReason])).toEqual([['say "hi".txt', "renamed"]]);
  });

  it("makes one branch per chunk, independent or after another, and leaves the branch as it is", async () => {
    setUp();
    const { headSha, byFile } = await changes();
    const [parserHunk, uiHunk] = byFile("src/shared.ts");
    const plan = writePlan(headSha.slice(0, 10), [
      { branch: "split/ui", title: "Change the UI line", changes: [uiHunk, "logo.bin"], after: "split/parser" },
      { branch: "split/parser", title: "Add the parser", body: "With its shared line.", changes: [parserHunk, "src/parser.ts"] },
      { branch: "split/cleanup", title: "Clean up", changes: ["old.txt", "latin.txt", "tail.txt", "schema.sql"] },
    ]);
    const made = await lr("split", "--base", "main", "--plan", plan, "--json");
    expect(made.err).toBe("");
    const split = JSON.parse(made.out) as Split;
    expect(split.chunks.map((c) => [c.branch, c.pullRequestBase, c.sha === repo.git("rev-parse", c.branch).trim()])).toEqual([
      ["split/parser", "main", true],
      ["split/cleanup", "main", true],
      ["split/ui", "split/parser", true],
    ]);
    expect(split).toMatchObject({ sourceBranch: "feature", headSha });

    const base = repo.git("rev-parse", "main").trim();
    expect(repo.git("rev-parse", "split/parser~1").trim()).toBe(base);
    expect(repo.git("rev-parse", "split/cleanup~1").trim()).toBe(base);
    expect(repo.git("rev-parse", "split/ui~1").trim()).toBe(repo.git("rev-parse", "split/parser").trim());
    expect(repo.git("log", "-1", "--format=%B", "split/parser").trim()).toBe("Add the parser\n\nWith its shared line.");
    expect(repo.git("diff", "--name-only", "main", "split/parser").split("\n").filter(Boolean)).toEqual(["src/parser.ts", "src/shared.ts"]);
    expect(repo.git("show", "split/parser:src/shared.ts")).toContain("parser change");
    expect(repo.git("show", "split/parser:src/shared.ts")).not.toContain("ui change");
    const bytesKeptAsIs = ["latin.txt", "tail.txt", "old.txt", "schema.sql"];
    expect(repo.git("diff", "feature", "split/cleanup", "--", ...bytesKeptAsIs)).toBe("");

    repo.git("checkout", "-q", "-b", "all-chunks-merged", "split/ui");
    repo.git("merge", "-q", "--no-edit", "split/cleanup");
    expect(treeOf("HEAD")).toBe(treeOf("feature"));
    expect(repo.git("rev-parse", "feature").trim()).toBe(headSha);
  });

  it("puts a change in two independent chunks, which merge together without conflict", async () => {
    setUp();
    const { changes: all, headSha, byFile } = await changes();
    const [parserHunk, uiHunk] = byFile("src/shared.ts");
    const rest = all.map((c) => c.id).filter((id) => id !== parserHunk && id !== uiHunk);
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "one", title: "One", changes: [parserHunk, ...rest] },
      { branch: "two", title: "Two", changes: [parserHunk, uiHunk] },
    ]));
    expect(made.err).toBe("");
    expect(made.out).toContain(`In several chunks: ${parserHunk}.`);
    repo.git("checkout", "-q", "-b", "all-chunks-merged", "one");
    repo.git("merge", "-q", "--no-edit", "two");
    expect(treeOf("HEAD")).toBe(treeOf("feature"));
  });

  it("refuses a plan that leaves a change out, names an unknown file, loops or is for another head, and makes no branch", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "a", title: "A", changes: [ids[0], ids[1]] },
      { branch: "b", title: "B", changes: [ids[1], "nowhere.ts"] },
    ]));
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('"nowhere.ts" is neither a change id nor a changed file.');
    expect(refused.err).toMatch(/In no chunk: C3 \(/);

    const loop = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "a", title: "A", changes: ids.slice(0, 2), after: "b" },
      { branch: "b", title: "B", changes: ids.slice(2), after: "a" },
    ]));
    expect(loop.err).toContain("in a circle: a, b");

    expect((await lr("split", "--base", "main", "--plan", writePlan("0123456789", [{ branch: "a", title: "A", changes: ids }]))).err).toContain("run lr split again");
    const nullChunk = await lr("split", "--base", "main", "--plan", writePlan(headSha, [null, { branch: "a", title: "A", changes: ids }]));
    expect(nullChunk.err).toContain("Chunk 1 is not an object.");
    expect(repo.git("branch", "--list", "a", "b")).toBe("");
  });

  it("refuses a change repeated in any chunk it comes after, however far up", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const repeated = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "a", title: "A", changes: ids.slice(0, 2) },
      { branch: "b", title: "B", changes: [ids[2]], after: "a" },
      { branch: "c", title: "C", changes: [ids[0], ...ids.slice(3)], after: "b" },
    ]));
    expect(repeated.err).toContain(`${ids[0]} is in c and in a, which it comes after: keep it in a only.`);
    expect(repo.git("branch", "--list", "a", "b", "c")).toBe("");
  });

  it("replaces an existing chunk branch only with --force, and never the branch split, its base or a checked-out branch", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const ids = all.map((c) => c.id);
    const one = (branch: string) => writePlan(headSha, [{ branch, title: "All", changes: ids }]);
    repo.git("branch", "a", "main");
    expect((await lr("split", "--base", "main", "--plan", one("a"))).err).toContain("already exists (pass --force");
    expect((await lr("split", "--base", "main", "--plan", one("a"), "--force")).code).toBe(0);
    expect(treeOf("a")).toBe(treeOf("feature"));

    repo.git("checkout", "-q", "main");
    expect((await lr("split", "--base", "main", "--head", "feature", "--plan", one("feature"), "--force")).err).toContain("would replace feature, the branch split or its base");
    expect((await lr("split", "--base", "main", "--head", "feature", "--plan", one("main"), "--force")).err).toContain("would replace main");
    expect(repo.git("rev-parse", "feature").trim()).toBe(headSha);

    const elsewhere = mkdtempSync(join(tmpdir(), "lr-wt-"));
    rmSync(elsewhere, { recursive: true });
    repo.git("worktree", "add", "-q", elsewhere, "a");
    const before = repo.git("rev-parse", "a").trim();
    const busy = await lr("split", "--base", "main", "--head", "feature", "--plan", one("a"), "--force");
    expect(busy.err).toContain("a is in use in a worktree");
    expect(repo.git("rev-parse", "a").trim()).toBe(before);
    repo.git("worktree", "remove", "--force", elsewhere);

    // A branch being rebased in a worktree, which git shows as detached there, and one the rebase
    // moves at its end with --update-refs.
    repo.git("branch", "b", "main");
    repo.git("worktree", "add", "-q", elsewhere, "b");
    for (const name of ["mid", "b"]) {
      writeFileSync(join(elsewhere, `${name}.txt`), `${name}\n`);
      repo.git("-C", elsewhere, "add", `${name}.txt`);
      repo.git("-C", elsewhere, "commit", "-q", "-m", name);
    }
    repo.git("-C", elsewhere, "branch", "mid", "HEAD~1");
    expect(() => repo.git("-C", elsewhere, "rebase", "-q", "--update-refs", "--exec", "exit 1", "HEAD~2")).toThrow();
    for (const busyBranch of ["b", "mid"]) {
      const sha = repo.git("rev-parse", busyBranch).trim();
      expect((await lr("split", "--base", "main", "--head", "feature", "--plan", one(busyBranch), "--force")).err).toContain(`${busyBranch} is in use in a worktree`);
      expect(repo.git("rev-parse", busyBranch).trim()).toBe(sha);
    }
    repo.git("-C", elsewhere, "rebase", "--abort");
    repo.git("worktree", "remove", "--force", elsewhere);
  });

  it("makes no branch when the changes do not give the head back", () => {
    setUp();
    const all = listChanges(repo.dir, "main", "feature");
    const missingAFile = { ...all, sections: all.sections.slice(1) };
    const common = repo.git("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
    const plan = { head: all.headSha, chunks: [{ branch: "a", title: "A", changes: all.changes.map((c) => c.id) }] };
    expect(() => createChunks(repo.dir, common, missingAFile, plan, { sourceBranch: "feature", kept: { branches: new Set(), checkedOut: new Set() } })).toThrow(
      "do not give the head back",
    );
    expect(repo.git("branch", "--list", "a")).toBe("");
  });
});
