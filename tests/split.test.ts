import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { readPageData } from "../src/core/page.ts";
import { checkPlan, createChunks, findSplit, listChanges, publishBranches, saveSplit, splitMarkdown, type Change, type Split } from "../src/core/split.ts";
import { hunkCoordinates } from "../src/core/diff.ts";
import { CRITERIA_DIR } from "../src/core/criteria.ts";
import { Evals } from "../src/core/evals.ts";
import { defaultTab } from "../web/shell.ts";
import { makeRepo, type Repo } from "./helpers.ts";

let repo: Repo;
let home: string;
afterEach(() => {
  repo?.cleanup();
  rmSync(home, { recursive: true, force: true });
});

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: { js: "", css: "" } });
  return { code, out, err };
}

const numberedLines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

function branchWithEveryKindOfChange(): Repo {
  const r = makeRepo();
  r.write("src/shared.ts", numberedLines(40));
  r.write("old.txt", "going away\n");
  writeFileSync(join(r.dir, "latin.txt"), Buffer.from("caf\xe9\n", "latin1"));
  r.write("tail.txt", "no end");
  r.write("schema.sql", "select 1;\n-- a comment to drop\nselect 2;\n");
  r.commit("Base");
  r.git("checkout", "-q", "-b", "feature");
  const shared = numberedLines(40).split("\n");
  shared[2] = "parser change";
  shared[35] = "ui change";
  r.write("src/shared.ts", shared.join("\n"));
  r.write("src/parser.ts", "export const parse = 1;\n");
  rmSync(join(r.dir, "old.txt"));
  writeFileSync(join(r.dir, "logo.bin"), Buffer.from([0, 1, 2, 255, 0, 3]));
  writeFileSync(join(r.dir, "latin.txt"), Buffer.from("caf\xe9 cr\xe8me\n", "latin1"));
  r.write("tail.txt", "still no end");
  r.write("schema.sql", "select 1;\nselect 2;\n");
  r.commit("Parser and UI");
  return r;
}

const setUp = () => {
  repo = branchWithEveryKindOfChange();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
};

const writePlan = (head: string, chunks: unknown[]) => {
  const file = join(home, "plan.json");
  writeFileSync(file, JSON.stringify({ head, chunks }));
  return file;
};

async function changes(): Promise<{ changes: Change[]; headSha: string; byFile: (file: string) => string[] }> {
  const listed = JSON.parse((await lr("split", "--base", "main", "--json")).out) as { changes: Change[]; headSha: string };
  return { ...listed, byFile: (file) => listed.changes.filter((c) => c.file === file).map((c) => c.id) };
}

const MANIFEST = {
  intent: { request: "Parse dates, then show them.", why: "Users need both." },
  acceptance_criteria: [{ id: "parses", what: "The parser parses" }],
  invariants: [],
  decisions: [{ id: "d1", what: "The parser comes first, the UI after it.", why: "The UI reads its output." }],
  evidence: [{ id: "t", proves: ["parses"], how: "npm test", expect: "It passes" }],
};

const treeOf = (ref: string) => repo.git("rev-parse", `${ref}^{tree}`).trim();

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
    repo = makeRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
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

  it("keeps the split for the evaluation's page and for the pull requests' descriptions, from a chunk's branch too", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify({ intent: { request: "Parser and UI.", why: "Users need both." }, acceptance_criteria: [{ id: "parses", what: "The parser parses" }], invariants: [], decisions: [], evidence: [{ id: "t", proves: ["parses"], how: "npm test", expect: "It passes" }] }));
    expect((await lr("prepare", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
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
        chunks: [{ branch: "x", title: headSha, after: null, pullRequestBase: "main", sha: `${headSha}-x`, changes: [], sharedChangeIds: [], added: 0, removed: 0, pullRequestUrl: null }],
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
    repo = makeRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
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
    writeFileSync(manifest, JSON.stringify({ intent: { request: "Other.", why: "Users need it." }, acceptance_criteria: [{ id: "works", what: "It works" }], invariants: [], decisions: [], evidence: [{ id: "t", proves: ["works"], how: "npm test", expect: "It passes" }] }));
    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("other.txt", "other\n");
    repo.commit("Other work");
    expect((await lr("prepare", "--base", "main", "--manifest", manifest)).code).toBe(0);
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
      branch, title: branch.toUpperCase(), after: null, pullRequestBase: "main", sha: "s", changes: [], sharedChangeIds: [], added: 1, removed: 0, pullRequestUrl,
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

  it("refuses to replace a base whose name holds a slash", async () => {
    setUp();
    repo.git("branch", "team/base", "main");
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "team/base", "--plan", writePlan(headSha, [{ branch: "team/base", title: "All", changes: all.map((c) => c.id) }]), "--force");
    expect(refused.err).toContain("would replace team/base");
  });

  it("refuses a body that is not text before making any branch", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "a", title: "A", body: 42, changes: all.map((c) => c.id) }]));
    expect(refused.err).toContain('Chunk a: "body" is not text.');
    expect(repo.git("branch", "--list", "a")).toBe("");
  });

  it("names the chunk that needs another chunk's change, such as a file replaced by a folder, and makes no branch", async () => {
    setUp();
    repo.git("rm", "-q", "tail.txt");
    repo.write("tail.txt/inside.txt", "now a folder\n");
    repo.commit("File to folder");
    const { changes: all, headSha, byFile } = await changes();
    const [removal] = byFile("tail.txt");
    const refused = await lr("split", "--base", "main", "--plan", writePlan(headSha, [
      { branch: "folder", title: "Folder", changes: ["tail.txt/inside.txt"] },
      { branch: "rest", title: "Rest", changes: all.map((c) => c.id).filter((id) => !byFile("tail.txt/inside.txt").includes(id)) },
    ]));
    expect(removal).toBeDefined();
    expect(refused.err).toContain("The changes of chunk folder do not apply, so no branch was made. It needs a change held by another chunk");
    expect(repo.git("branch", "--list", "folder", "rest")).toBe("");
  });

  it("splits a branch with no analysis and no review, and shows the split in the branch's page", async () => {
    setUp();
    expect(JSON.parse((await lr("list", "--json")).out)).toEqual([]);
    const listed = await lr("split", "--base", "main");
    expect(listed.code).toBe(0);
    expect(listed.out).not.toContain("analysis");
    expect(JSON.parse((await lr("split", "--base", "main", "--json")).out).analysis).toBeNull();

    const { changes: all, headSha } = await changes();
    const plan = writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]);
    const made = await lr("split", "--base", "main", "--plan", plan);
    expect(made.code).toBe(0);
    expect(made.out).toContain("The branch's page shows it in its Split tab:");
    const [e] = JSON.parse((await lr("list", "--json")).out) as { id: number; head: string }[];
    expect(e).toMatchObject({ id: 1, head: "feature" });
    const pageFile = (await lr("page", "1")).out.split("\n")[0]!;
    const data = readPageData(readFileSync(pageFile, "utf8"));
    expect(data.split!.chunks.map((c) => c.branch)).toEqual(["split/all"]);
    expect(data.view.evaluation.manifest).toBeNull();
    expect(defaultTab(data)).toBe("split");

    // Split again, then analysed: one page for the branch, which keeps the split.
    const again = JSON.parse((await lr("split", "--base", "main", "--plan", plan, "--force", "--json")).out) as { page: string };
    expect(again.page).toBe(pageFile);
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--base", "main", "--manifest", join(home, "manifest.json"))).out).toContain("Evaluation #1 updated");
    const analysed = readPageData(readFileSync(pageFile, "utf8"));
    expect(analysed.split).not.toBeNull();
    expect(defaultTab(analysed)).toBe("analysis");
  });

  it("moves the branch's page to a new commit before it shows the split", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const pageFile = (await lr("page", "1")).out.split("\n")[0]!;
    repo.write("later.txt", "after the analysis\n");
    repo.commit("Later work");

    const { changes: all, headSha } = await changes();
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(made.out).toContain(`The branch's page shows it in its Split tab: ${pageFile}`);
    const data = readPageData(readFileSync(pageFile, "utf8"));
    expect(data.view.evaluation.headSha).toBe(headSha);
    expect(data.split!.chunks.map((c) => c.branch)).toEqual(["split/all"]);
  });

  it("sends verify nowhere on a page lr split made alone: there is no analysis to check yet", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    const shown = await lr("show");
    expect(shown.out).toContain("Verify: no analysis to check yet: write a manifest (lr help manifest) and record it with lr prepare --manifest.");
    expect(shown.out).not.toContain("--verify");
    const briefed = await lr("brief", "--agent", "claude=verify");
    expect(briefed.code).toBe(1);
    expect(briefed.err).toContain("Verify checks the branch's analysis, and this branch has none yet");
    // A reviewer of the code needs no analysis.
    expect((await lr("brief", "--agent", "claude=bugs")).code).toBe(0);
  });

  it("finds the analysis whichever way --head names the branch, and prints no empty decisions", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify({ ...MANIFEST, decisions: [] }));
    expect((await lr("prepare", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const text = (await lr("split", "--base", "main", "--head", "refs/heads/feature")).out;
    expect(text).toContain("The branch's analysis, to group the changes by subject:\nIntent: Parse dates, then show them.\n");
    expect(text).not.toContain("Decisions:");
  });

  it("takes the page another command made first, when both make it at once", async () => {
    setUp();
    const first = new Evals(repo.dir).openBranch({ base: "main", head: "feature", createdBy: "me" })!;
    // The second one looked before the first claimed the branch: it makes its own, loses the claim, and takes the first.
    const second = new Evals(repo.dir);
    const ofBranch = second.ofBranch.bind(second);
    let looked = false;
    second.ofBranch = (head, base) => (looked ? ofBranch(head, base) : ((looked = true), null));
    expect(second.openBranch({ base: "main", head: "feature", createdBy: "me" })!.id).toBe(first.id);
    expect(second.list().map((e) => e.id)).toEqual([first.id]);
  });

  it("warns and still prints the split when the branch's page cannot be made", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    // A file where lr keeps the branches' claims: no new evaluation can be claimed.
    mkdirSync(join(repo.dir, ".git", "loopreview"), { recursive: true });
    writeFileSync(join(repo.dir, ".git", "loopreview", "branches"), "");
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(made.code).toBe(0);
    expect(made.out).toContain("1 branches made");
    expect(made.err).toContain("The branches are made, but the branch's page could not be:");
    expect(made.out).not.toContain("Split tab");
  });

  it("still makes the branch's page and prints the split when the criteria cannot be read", async () => {
    setUp();
    mkdirSync(join(home, CRITERIA_DIR), { recursive: true });
    const { changes: all, headSha } = await changes();
    const made = await lr("split", "--base", "main", "--plan", writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(made.code).toBe(0);
    expect(made.out).toContain("1 branches made");
    expect(made.out).toContain("The branch's page shows it in its Split tab:");
    expect(JSON.parse((await lr("list", "--json")).out)).toHaveLength(1);
  });

  it("finds the branch's page whichever way --head names the branch, and makes none for a commit", async () => {
    setUp();
    const { changes: all, headSha } = await changes();
    const plan = writePlan(headSha, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]);
    for (const head of ["refs/heads/feature", "heads/feature"]) {
      const made = JSON.parse((await lr("split", "--base", "main", "--head", head, "--plan", plan, "--force", "--json")).out) as { page?: string };
      expect(made.page).toBeDefined();
    }
    expect(JSON.parse((await lr("list", "--json")).out)).toHaveLength(1);
    const detached = JSON.parse((await lr("split", "--base", "main", "--head", headSha, "--plan", plan, "--force", "--json")).out) as { page?: string };
    expect(detached.page).toBeUndefined();
    expect(JSON.parse((await lr("list", "--json")).out)).toHaveLength(1);
  });

  it("gives the intent and the decisions of the branch's analysis, to group the changes by subject", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("prepare", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    const text = (await lr("split", "--base", "main")).out;
    expect(text).toContain("The branch's analysis, to group the changes by subject:\nIntent: Parse dates, then show them.\nDecisions:\n  d1: The parser comes first, the UI after it.\n");
    expect(JSON.parse((await lr("split", "--base", "main", "--json")).out).analysis).toEqual({
      intent: "Parse dates, then show them.",
      decisions: [{ id: "d1", what: "The parser comes first, the UI after it." }],
    });
  });

  it("explains the plan with lr help split", async () => {
    setUp();
    const help = await lr("help", "split");
    expect(help.code).toBe(0);
    expect(help.out).toContain("The split plan: how a branch's changes become several pull requests.");
  });
});
