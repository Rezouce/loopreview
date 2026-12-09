import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPageData } from "../src/core/page.ts";
import { repo, home, lr, setUp, writePlan, changes } from "./split-shared.ts";

/** Splits the branch into the parser, then the rest after it, and returns the split's head. */
async function splitInTwo(): Promise<string> {
  const { changes: all, headSha, byFile } = await changes();
  const parser = byFile("src/parser.ts");
  const plan = writePlan(headSha, [
    { branch: "split/parser", title: "Add the parser", changes: parser },
    { branch: "split/rest", title: "The rest", changes: all.map((c) => c.id).filter((id) => !parser.includes(id)), after: "split/parser" },
  ]);
  expect((await lr("split", "--base", "main", "--plan", plan)).code).toBe(0);
  return headSha;
}

const axis = (level: string, why: string, code: unknown[]) => ({ level, why, code });
const at = (path: string, line_start: number, line_end: number, side = "head") => ({ path, line_start, line_end, side, note: "The code this level is based on." });

/** Ratings of both chunks, with every axis of each. */
const goodRatings = (head: string) => ({
  head: head.slice(0, 12),
  chunks: [
    {
      branch: "split/parser",
      blast_radius: axis("low", "Nothing calls the parser yet.", [at("src/parser.ts", 1, 1)]),
      complexity: axis("low", "One constant, with no case to get wrong.", [at("src/parser.ts", 1, 1)]),
      damage: axis("medium", "A wrong value breaks every date the page shows.", [at("src/parser.ts", 1, 1)]),
    },
    {
      branch: "split/rest",
      blast_radius: axis("high", "The shared module is read by every screen.", [at("src/shared.ts", 30, 38)]),
      complexity: axis("medium", "Two edits in one file must stay in step.", [at("src/shared.ts", 1, 5)]),
      damage: axis("high", "Removing the old file loses what it held.", [at("old.txt", 1, 1, "base")]),
    },
  ],
});

const writeRatings = (ratings: unknown) => {
  const file = join(home, "ratings.json");
  writeFileSync(file, JSON.stringify(ratings));
  return file;
};

const splitOnPage = async () => readPageData(readFileSync((await lr("page", "1")).out.split("\n")[0]!, "utf8")).split!;

describe("lr split --rate", () => {
  it("writes a prompt that rates every pull request of the split on the three axes", async () => {
    setUp();
    const head = await splitInTwo();
    const briefed = await lr("split", "--rate");
    expect(briefed.code).toBe(0);
    const prompt = /Read (.+\.md) and do what it says\./.exec(briefed.out)![1]!;
    expect(briefed.out).toContain("Launch one new subagent (not a fork of you");
    const text = readFileSync(prompt, "utf8");
    for (const words of ["**Blast radius** (`blast_radius`)", "**Behavioral complexity** (`complexity`)", "**Potential damage** (`damage`)", "### split/parser", "### split/rest", `"${head.slice(0, 12)}"`, "split --ratings"])
      expect(text).toContain(words);
    // The rest is read against the parser it comes after, not against the base.
    const parserSha = repo.git("rev-parse", "split/parser").trim();
    const restSha = repo.git("rev-parse", "split/rest").trim();
    expect(text).toContain(`diff --no-ext-diff --no-textconv --submodule=short --ignore-submodules=none ${parserSha.slice(0, 12)} ${restSha.slice(0, 12)} --`);
  });

  it("refuses a branch that was not split", async () => {
    setUp();
    const refused = await lr("split", "--rate");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("was not split at its current commit");
  });
});

describe("lr split --ratings", () => {
  it("records the three levels of each pull request, with why and the code, and shows them on the page and in the description", async () => {
    setUp();
    const head = await splitInTwo();
    expect((await splitOnPage()).chunks.map((c) => c.rating)).toEqual([null, null]);
    const taken = await lr("split", "--ratings", writeRatings(goodRatings(head)));
    expect(taken.err).toBe("");
    expect(taken.out).toContain("split/rest: blast radius high, behavioral complexity medium, potential damage high");

    const [parser, rest] = (await splitOnPage()).chunks;
    expect(parser!.rating).toMatchObject({ blast_radius: { level: "low", why: "Nothing calls the parser yet." }, damage: { level: "medium" } });
    expect(rest!.rating!.blast_radius.code).toEqual([
      { path: "src/shared.ts", lineStart: 30, lineEnd: 38, side: "head", commit: repo.git("rev-parse", "split/rest").trim(), note: "The code this level is based on." },
    ]);
    // A line before the change is read at the commit the chunk starts from: the parser's, which still has the old file.
    expect(rest!.rating!.damage.code[0]).toMatchObject({ path: "old.txt", side: "base", commit: repo.git("rev-parse", "split/parser").trim() });

    const md = (await lr("split", "--markdown", "--chunk", "split/rest")).out;
    expect(md).toContain("blast radius low, behavioral complexity low, potential damage medium)");
    expect(md).toContain("blast radius high, behavioral complexity medium, potential damage high) **← this pull request**");
  });

  it("refuses ratings that miss a pull request, an axis, a level, why or the code, and records none of them", async () => {
    setUp();
    const head = await splitInTwo();
    const ratings = goodRatings(head);
    const [parser, rest] = ratings.chunks as Record<string, unknown>[];
    const bad = {
      head: ratings.head,
      chunks: [
        { ...parser, complexity: undefined, damage: axis("severe", "", []) },
        { ...rest, branch: "split/unknown" },
        { ...parser },
      ],
    };
    const refused = await lr("split", "--ratings", writeRatings(bad));
    expect(refused.code).toBe(1);
    for (const problem of [
      "split/parser.complexity is missing",
      'split/parser.damage.level "severe" is none of low, medium, high',
      "split/parser.damage.why is missing",
      "split/parser.damage.code: name the code the level is based on",
      '"split/unknown" is no pull request of the split',
      "split/parser is rated twice",
      "Not rated: split/rest",
    ])
      expect(refused.err).toContain(problem);
    expect((await splitOnPage()).chunks.map((c) => c.rating)).toEqual([null, null]);
  });

  it("refuses a justification the reader cannot follow and code that is not there", async () => {
    setUp();
    const head = await splitInTwo();
    const ratings = goodRatings(head);
    const parser = ratings.chunks[0]!;
    parser.blast_radius = axis("low", "Only src/parser.ts changes.", [at("src/parser.ts", 1, 9)]);
    parser.complexity = axis("low", `${"word ".repeat(30)}end.`, [at("src/missing.ts", 1, 1), { path: "src/parser.ts" }]);
    const refused = await lr("split", "--ratings", writeRatings(ratings));
    expect(refused.err).toContain("split/parser.blast_radius.why names a file");
    expect(refused.err).toContain("split/parser.blast_radius.code[0] lines 1-9 of \"src/parser.ts\" fall outside the file");
    expect(refused.err).toContain("split/parser.complexity.why has a sentence of more than 25 words");
    expect(refused.err).toContain('split/parser.complexity.code[0] "src/missing.ts" is no file of the head');
    expect(refused.err).toContain("split/parser.complexity.code[1] its line_start is not a whole number from 1");
  });

  it("refuses ratings of another head, and a split made again drops the ratings of the earlier one", async () => {
    setUp();
    const head = await splitInTwo();
    const other = await lr("split", "--ratings", writeRatings({ ...goodRatings(head), head: repo.git("rev-parse", "main").trim() }));
    expect(other.err).toContain("No split of the head");
    expect((await lr("split", "--ratings", writeRatings(goodRatings(head)))).code).toBe(0);

    const { changes: all } = await changes();
    expect((await lr("split", "--base", "main", "--force", "--plan", writePlan(head, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]))).code).toBe(0);
    const again = await lr("split", "--ratings", writeRatings(goodRatings(head)));
    expect(again.err).toContain('"split/parser" is no pull request of the split (split/all)');
    expect((await lr("split", "--markdown")).out).not.toContain("blast radius");
  });
});
