import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readPageData } from "../src/core/page.ts";
import { repo, home, lr, setUp, writePlan, changes, MANIFEST } from "./split-shared.ts";

/** Splits the branch into the parser, then the rest after it, and returns the split's head; the split's page file is in pageFile. */
let pageFile = "";
async function splitInTwo(): Promise<string> {
  const { changes: all, headSha, byFile } = await changes();
  const parser = byFile("src/parser.ts");
  const plan = writePlan(headSha, [
    { branch: "split/parser", title: "Add the parser", changes: parser },
    { branch: "split/rest", title: "The rest", changes: all.map((c) => c.id).filter((id) => !parser.includes(id)), after: "split/parser" },
  ]);
  const made = JSON.parse((await lr("split", "--base", "main", "--plan", plan, "--json")).out) as { page: string };
  pageFile = made.page;
  return headSha;
}

const axis = (level: string, why: string, code: unknown[]) => ({ level, why, code });
const at = (path: string, line_start: number, line_end: number, side = "head") => ({ path, line_start, line_end, side, note: "The code this level is based on." });

/** Ratings of both chunks, with every axis of each. */
const commitOf = (branch: string) => repo.git("rev-parse", branch).trim().slice(0, 12);
const goodRatings = (head: string) => ({
  head: head.slice(0, 12),
  chunks: [
    {
      branch: "split/parser",
      commit: commitOf("split/parser"),
      blast_radius: axis("low", "Nothing calls the parser yet.", [at("src/parser.ts", 1, 1)]),
      complexity: axis("low", "One constant, with no case to get wrong.", [at("src/parser.ts", 1, 1)]),
      damage: axis("medium", "A wrong value breaks every date the page shows.", [at("src/parser.ts", 1, 1)]),
    },
    {
      branch: "split/rest",
      commit: commitOf("split/rest"),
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

/** The split as the page file shows it, read as lr last wrote it: lr page would write it again. */
const splitOnPage = async () => readPageData(readFileSync(pageFile, "utf8")).split!;

describe("lr split --rate", () => {
  it("writes a prompt that rates every pull request of the split on the three axes", async () => {
    setUp();
    const head = await splitInTwo();
    const briefed = await lr("split", "--rate");
    expect(briefed.code).toBe(0);
    const prompt = /Read (.+\.md) and do what it says\./.exec(briefed.out)![1]!;
    expect(briefed.out).toContain("Launch one new subagent (not a fork of you");
    const text = readFileSync(prompt, "utf8");
    for (const words of [`- Commit: ${commitOf("split/rest")}`, "**Blast radius** (`blast_radius`)", "**Behavioral complexity** (`complexity`)", "**Potential damage** (`damage`)", "### split/parser", "### split/rest", `"${head.slice(0, 12)}"`, "split --ratings"])
      expect(text).toContain(words);
    // The rest is read against the parser it comes after, not against the base.
    const parserSha = repo.git("rev-parse", "split/parser").trim();
    const restSha = repo.git("rev-parse", "split/rest").trim();
    expect(text).toContain(`diff --no-ext-diff --no-textconv --submodule=short --ignore-submodules=none ${parserSha.slice(0, 12)} ${restSha.slice(0, 12)} --`);
  });

  it("gives the agent what the branch was asked to do, when it has an analysis", async () => {
    setUp();
    writeFileSync(join(home, "manifest.json"), JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--base", "main", "--manifest", join(home, "manifest.json"))).code).toBe(0);
    await splitInTwo();
    const prompt = /Read (.+\.md) and do what it says\./.exec((await lr("split", "--rate")).out)![1]!;
    expect(readFileSync(prompt, "utf8")).toContain("What the branch was asked to do: Parse dates, then show them.");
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
    // The pull request's own ratings come with why, for the person merging it who sees no page.
    expect(md).toContain("**This pull request's ratings:**\n\n- Blast radius, high: The shared module is read by every screen.\n- Behavioral complexity, medium:");
    expect(md).not.toContain("Nothing calls the parser yet.");

    // A justification is text in the description: no link nor mention of its own.
    const linking = goodRatings(head);
    linking.chunks[1]!.blast_radius.why = "Ask @someone, see [the doc](https://x.example).";
    expect((await lr("split", "--ratings", writeRatings(linking))).code).toBe(0);
    const escaped = (await lr("split", "--markdown", "--chunk", "split/rest")).out;
    expect(escaped).toContain("- Blast radius, high: Ask \\@\u2060someone, see \\[the doc\\]\\(https\\://x.example\\).");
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
    parser.damage = axis("low", `${"Short one. ".repeat(30)}`, [...Array.from({ length: 6 }, () => at("src/parser.ts", 1, 1)).map((x, i) => (i ? x : { ...x, note: "n".repeat(241) }))]);
    const refused = await lr("split", "--ratings", writeRatings(ratings));
    expect(refused.err).toContain("split/parser.blast_radius.why names a file");
    expect(refused.err).toContain("split/parser.blast_radius.code[0]: lines 1-9 of \"src/parser.ts\" fall outside the file");
    expect(refused.err).toContain("split/parser.complexity.why has a sentence of more than 25 words");
    expect(refused.err).toContain('split/parser.complexity.code[0]: "src/missing.ts" is no file of the head');
    expect(refused.err).toContain("split/parser.complexity.code[1]: its line_start null is not a line number");
    expect(refused.err).toContain("split/parser.damage.why is longer than 300 characters");
    expect(refused.err).toContain("split/parser.damage.code: 6 places, 5 at most");
    expect(refused.err).toContain("split/parser.damage.code[0]: its note is longer than 240 characters");
  });

  it("refuses ratings of another head, and a split made again drops the ratings of the earlier one", async () => {
    setUp();
    const head = await splitInTwo();
    const other = await lr("split", "--ratings", writeRatings({ ...goodRatings(head), head: repo.git("rev-parse", "main").trim() }));
    expect(other.err).toContain("No split of the head");
    const short = await lr("split", "--ratings", writeRatings({ ...goodRatings(head), head: head.slice(0, 6) }));
    expect(short.err).toContain(`The ratings are for head ${head.slice(0, 6)}, but the split is of ${head.slice(0, 12)}`);
    expect((await lr("split", "--ratings", writeRatings(goodRatings(head)))).code).toBe(0);

    const { changes: all } = await changes();
    const resplit = await lr("split", "--base", "main", "--force", "--plan", writePlan(head, [{ branch: "split/all", title: "All", changes: all.map((c) => c.id) }]));
    expect(resplit.out).toContain("then get an agent to rate each one with lr split --rate.");
    const again = await lr("split", "--ratings", writeRatings(goodRatings(head)));
    expect(again.err).toContain('"split/parser" is no pull request of the split (split/all)');
    expect((await lr("split", "--markdown")).out).not.toContain("blast radius");
  });

  it("refuses ratings written for the chunks of a split made again under the same branch names", async () => {
    setUp();
    const head = await splitInTwo();
    const earlier = goodRatings(head);
    const { changes: all, byFile } = await changes();
    const parser = byFile("src/parser.ts");
    // The same branches, now independent: the rest no longer comes after the parser.
    const plan = writePlan(head, [
      { branch: "split/parser", title: "Add the parser", changes: parser },
      { branch: "split/rest", title: "The rest", changes: all.map((c) => c.id).filter((id) => !parser.includes(id)) },
    ]);
    expect((await lr("split", "--base", "main", "--force", "--plan", plan)).code).toBe(0);
    const shortCommit = await lr("split", "--ratings", writeRatings({ ...earlier, chunks: [{ ...earlier.chunks[0]!, commit: commitOf("split/parser").slice(0, 6) }, earlier.chunks[1]!] }));
    expect(shortCommit.err).toContain(`split/parser: its commit "${commitOf("split/parser").slice(0, 6)}" is not the chunk's`);
    const refused = await lr("split", "--ratings", writeRatings(earlier));
    expect(refused.err).toContain(`split/rest: its commit "${earlier.chunks[1]!.commit}" is not the chunk's, ${commitOf("split/rest")}: the split was made again since`);
    expect((await splitOnPage()).chunks.map((c) => c.rating)).toEqual([null, null]);
  });
});
