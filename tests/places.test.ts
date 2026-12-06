import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import type { EvalFile, Evaluation, EvaluationView, Finding, OwnerResponse } from "../src/core/model.ts";
import { partAt, placeText } from "../src/core/parts.ts";
import { ALL_CRITERIA, codePoints, partNotes, partScore, reviewPoints } from "../src/core/scores.ts";
import { fileHTML } from "../web/code.ts";
import { pointRow } from "../web/review.ts";
import { scoreFiles } from "../web/shell.ts";
import { fakeResult, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const file: EvalFile = {
  path: "src/a.ts",
  oldPath: "src/a.ts",
  status: "modified",
  additions: 1,
  deletions: 1,
  skipped: null,
  parts: [
    {
      id: "P1",
      path: "src/a.ts",
      lines: [
        { t: " ", o: 9, n: 10, text: "keep()" },
        { t: "-", o: 10, n: null, text: "old()" },
        { t: "+", o: null, n: 11, text: "fresh()" },
        { t: " ", o: 11, n: 12, text: "keep()" },
      ],
    },
  ],
};

describe("a place", () => {
  it("reads as path and lines, with the commit its lines count in", () => {
    expect(placeText({ path: "src/a.ts", lineStart: 12, lineEnd: 14, version: "head" }, "b".repeat(40))).toBe(`src/a.ts:12-14 at ${"b".repeat(10)}`);
    expect(placeText({ path: "src/a.ts", lineStart: 12, lineEnd: 12, version: "head" })).toBe("src/a.ts:12");
    expect(placeText({ path: "src/a.ts", lineStart: null, lineEnd: null, version: null }, "b".repeat(40))).toBe("src/a.ts");
    expect(placeText({ path: null, lineStart: null, lineEnd: null, version: null })).toBe("whole change");
  });

  it("falls in the part whose lines it names, counted in the version it gives", () => {
    const at = (lineStart: number, version: "base" | "head", path = "src/a.ts") => partAt([file], { path, lineStart, lineEnd: lineStart, version });
    // Line 10 is the removed line in the base, and an unchanged one in the head: both fall in P1.
    expect(at(10, "base")).toBe("P1");
    expect(at(11, "head")).toBe("P1");
    expect(at(10, "head")).toBe("P1");
    // Outside the part, or in a file the diff does not hold, a place has no part.
    expect(at(90, "head")).toBeNull();
    expect(at(11, "head", "src/other.ts")).toBeNull();
    expect(partAt([file], { path: "src/a.ts", lineStart: 11, lineEnd: 11, version: null })).toBeNull();
  });
});

/** An evaluation whose bugs reviewer a1 found these, with the owner's responses and a2's verdicts on them. */
const evaluation = (found: Partial<Finding>[], responses: OwnerResponse[] = [], verdicts: Record<string, unknown>[] = []): Evaluation =>
  ({
    id: 2,
    criteria: [],
    responses,
    agents: [
      {
        id: "a1",
        runner: "claude",
        model: null,
        criteria: ["bugs"],
        status: "done",
        result: {
          summary: [{ criterion: "bugs", score: 5, summary: "" }],
          findings: found.map((x) => ({ path: "src/a.ts", part: "P1", criterion: "bugs", score: 5, lineStart: 11, lineEnd: 11, version: "head", title: "T", detail: "", fix: "", ...x })),
          context: [],
          verdicts,
        },
      },
    ],
  }) as unknown as Evaluation;

const view = (e: Evaluation, files: EvalFile[] = [file]) => ({ evaluation: e, files, commits: [], earlier: [], fixed: [] }) as EvaluationView;

describe("the scores", () => {
  it("give a part the worst of the problems one reviewer found there", () => {
    const e = evaluation([{ score: 6, title: "First" }, { score: 2, title: "Worse" }]);
    expect(partScore(partNotes(e, ["P1"]).get("P1"), ALL_CRITERIA)).toBe(2);
    expect(scoreFiles(view(e), ALL_CRITERIA)[0]).toMatchObject({ score: 2, parts: [{ score: 2 }] });
  });

  it("lower a file by a point on it outside its parts, under the lens of its criterion", () => {
    const e = evaluation([{ part: null, lineStart: 90, lineEnd: 92, score: 3, title: "Far" }]);
    const [scored] = scoreFiles(view(e), ALL_CRITERIA);
    expect(scored).toMatchObject({ score: 3, parts: [{ score: 10 }] });
    expect(scoreFiles(view(e), "security")[0]!.score).toBeNull();
  });

  it("place a fix not accepted where its reviewer says the problem still is", () => {
    const point = { id: "1.a1.1", evaluation: 1, criterion: "bugs", score: 3, title: "Wrong", detail: "", where: "src/a.ts:11 at aaaaaaaaaa" };
    const response: OwnerResponse = { finding: "1.a1.1", status: "fixed", text: "Done.", point, reason: "finding", contest: null };
    const place = { path: "src/a.ts", lineStart: 11, lineEnd: 11, version: "head", part: "P1" };
    const e = evaluation([], [response], [{ finding: "1.a1.1", criterion: "bugs", verdict: "not_fixed", note: "Still wrong.", place }]);
    expect(codePoints(e)).toMatchObject([{ id: "1.a1.1", part: "P1", lineStart: 11, notFixed: { where: point.where, note: "Still wrong." } }]);
    expect(reviewPoints(e).toFix.map((p) => p.id)).toEqual(["1.a1.1"]);
    expect(partScore(partNotes(e, ["P1"]).get("P1"), ALL_CRITERIA)).toBe(3);
  });
});

describe("the page", () => {
  it("shows a point on a file outside its parts at the top of that file, and links to it from the Review tab", () => {
    const e = evaluation([{ part: null, lineStart: 90, lineEnd: 92, score: 3, title: "Far away" }]);
    const [scored] = scoreFiles(view(e), ALL_CRITERIA);
    const points = codePoints(e);
    const html = fileHTML(scored!, points, { lens: ALL_CRITERIA, fold: false, foldAt: 9, weakOnly: false, weakAt: 8, shown: new Map() }, ["bugs"], new Set());
    expect(html).toMatch(/class="part-f file-f">.*Far away/s);
    expect(html.indexOf("Far away")).toBeLessThan(html.indexOf('id="part-P1"'));
    expect(pointRow(points[0]!, new Set(["src/a.ts"]))).toContain('href="#finding/2.a1.1"');
  });

  it("gives a point on a file the diff does not hold its path and lines, with no link", () => {
    const [p] = codePoints(evaluation([{ path: "README.md", part: null, lineStart: 3, lineEnd: 5, score: 3, title: "Stale doc" }]));
    const row = pointRow(p!, new Set(["src/a.ts"]));
    expect(row).toContain("README.md:3-5");
    expect(row).not.toContain('href="#finding/');
  });
});

describe("a reviewer's result", () => {
  it("is refused when it names a file the commit does not hold, and its places reach the next round with their commit", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const agents = [{ runner: "claude" as const, criteria: ["bugs" as const] }];
    const round = (responses: unknown[] = []) => evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const first = round();
    const [r] = evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`);
    const base = fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"]);
    const finding = base.findings[0]!;
    const submit = (findings: unknown[]) => evals.submit(first.id, r!.agent, JSON.stringify({ ...base, findings }));
    expect(() => submit([{ ...finding, file: "src/nope.ts" }])).toThrow(/names "src\/nope\.ts", which is no file of the head/);
    // src/b.ts is new: the base has no such file.
    expect(() => submit([{ ...finding, file: "src/b.ts", line_start: 1, line_end: 1, version: "base" }])).toThrow(/names "src\/b\.ts", which is no file of the base/);

    // An unchanged line of the head, and the line the change removed from the base.
    submit([
      { ...finding, line_start: 3, line_end: 3, title: "Unchanged line" },
      { ...finding, line_start: 4, line_end: 4, version: "base", title: "Removed line" },
    ]);
    const e = evals.get(first.id);
    const second = round([
      { finding: `${first.id}.a1.1`, status: "fixed", text: "Done." },
      { finding: `${first.id}.a1.2`, status: "fixed", text: "Done." },
    ]);
    const [r2] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    const prompt = readFileSync(r2!.prompt, "utf8");
    expect(prompt).toContain(`Unchanged line (src/a.ts:3 at ${e.headSha.slice(0, 10)})`);
    expect(prompt).toContain(`Removed line (src/a.ts:4 at ${e.baseSha.slice(0, 10)})`);
  });
});
