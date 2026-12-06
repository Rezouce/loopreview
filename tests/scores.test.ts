import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, type Agent, type EvalFile, type Evaluation, type OwnerResponse, type Part } from "../src/core/model.ts";
import { ALL_CRITERIA, blocks, codePoints, findings, reviewPoints, lineScore, overall, partScores, partScore, scoreHue, evalStatus } from "../src/core/scores.ts";
import { placePoints } from "../src/core/places.ts";

const agent = (over: Partial<Agent>): Agent => ({
  id: "a1",
  runner: "claude",
  model: null,
  criteria: ["bugs", "security"],
  status: "done",
  submittedAt: null,
  result: null,
  ...over,
});

const evaluation = (agents: Agent[]): Evaluation => ({ id: 1, base: "main", head: "f", baseSha: "", headSha: "", intent: "", createdAt: "", createdBy: "", criteria: DEFAULT_CRITERIA, agents });

const part: Part = { id: "P1", path: "a", lines: [{ t: "+", o: null, n: 4, text: "x" }, { t: "+", o: null, n: 5, text: "y" }] };
const files: EvalFile[] = [{ path: "a", oldPath: "a", status: "modified", additions: 2, deletions: 0, skipped: null, parts: [part] }];
const scoresOf = (e: Evaluation, ids: string[]) => partScores(e, placePoints(files, codePoints(e)).lowering, ids);

describe("scores", () => {
  const e = evaluation([
    agent({
      result: {
        summary: [{ criterion: "bugs", score: 6, summary: "" }, { criterion: "quality", score: 1, summary: "not asked" }],
        findings: [
          { path: "a", criterion: "bugs", score: 2, lineStart: 5, lineEnd: 5, version: "head", title: "t", detail: "", fix: "" },
          { path: "a", criterion: "security", score: 9, lineStart: 4, lineEnd: 4, version: "head", title: "s", detail: "", fix: "" },
        ],
      },
    }),
    agent({ id: "a2", criteria: ["bugs"], result: { summary: [{ criterion: "bugs", score: 4, summary: "" }], findings: [{ path: "a", criterion: "bugs", score: 7, lineStart: null, lineEnd: null, version: "head", title: "u", detail: "", fix: "" }] } }),
    agent({ id: "a3", criteria: ["intent"], status: "waiting" }),
  ]);

  it("takes the lowest overall score per criterion, ignoring criteria an agent was not asked", () => {
    expect(overall(e)).toEqual({ bugs: 4 });
  });

  it("gives a part its worst finding under the lens, and 10 where a reviewer that handed in found nothing", () => {
    const notes = scoresOf(e, ["P1", "P2"]);
    expect(partScore(notes.get("P1"), ALL_CRITERIA)).toBe(2);
    expect(partScore(notes.get("P1"), "security")).toBe(9);
    expect(partScore(notes.get("P2"), ALL_CRITERIA)).toBe(10);
    expect(partScore(notes.get("P2"), "intent")).toBeNull();
    expect(notes.get("P2")!.map((n) => `${n.criterion} ${n.score}`)).toEqual(["bugs 10", "security 10"]);
  });

  it("supports criteria named all and constructor", () => {
    const custom = evaluation([agent({
      criteria: ["all", "constructor"],
      result: {
        summary: [{ criterion: "all", score: 9, summary: "" }, { criterion: "constructor", score: 5, summary: "" }],
        findings: [{ path: "a", criterion: "constructor", score: 5, lineStart: 4, lineEnd: 4, version: "head", title: "c", detail: "", fix: "" }],
      },
    })]);
    expect(overall(custom)).toEqual({ all: 9, constructor: 5 });
    expect(partScore(scoresOf(custom, ["P1"]).get("P1"), "all")).toBe(10);
    expect(partScore(scoresOf(custom, ["P1"]).get("P1"), ALL_CRITERIA)).toBe(5);
  });

  it("lowers the lines a finding points at", () => {
    const f = findings(e);
    expect(lineScore(7, part.lines[0]!, f)).toBe(7);
    expect(lineScore(7, part.lines[1]!, f)).toBe(2);
    expect(lineScore(9, part.lines[1]!, [])).toBe(9);
  });

  it("is running while an agent runs", () => {
    expect(evalStatus(e)).toBe("running");
  });

  it("goes from red to green", () => {
    expect(scoreHue(0)).toBe(0);
    expect(scoreHue(10)).toBe(135);
    expect(scoreHue(5)).toBeGreaterThan(0);
    expect(scoreHue(5)).toBeLessThan(scoreHue(9));
  });
});

describe("the points to fix", () => {
  const finding = (criterion: string, score: number) => ({ path: null, lineStart: null, lineEnd: null, version: null, criterion, score, title: `${criterion} ${score}`, detail: "", fix: "" });
  // Security's minimum is 10, Quality's 7.
  const e = evaluation([agent({ criteria: ["security", "quality"], result: { summary: [], findings: [finding("security", 9), finding("quality", 6), finding("quality", 7)] } })]);

  it("are the findings below their criterion's minimum; the others are minor", () => {
    expect(blocks(e, { criterion: "security", score: 9 })).toBe(true);
    expect(blocks(e, { criterion: "quality", score: 6 })).toBe(true);
    expect(blocks(e, { criterion: "quality", score: 7 })).toBe(false);
    const { toFix, minor } = reviewPoints(e);
    expect(toFix.map((p) => p.title)).toEqual(["quality 6", "security 9"]);
    expect(minor.map((p) => p.title)).toEqual(["quality 7"]);
  });

  it("hold a fix the reviewers did not accept by its point's score: below the minimum to fix, at it minor", () => {
    const answered = (id: string, criterion: string, score: number): OwnerResponse => ({
      finding: id, status: "fixed", text: "Done.", contest: null, reason: "finding",
      point: { id, evaluation: 0, criterion, score, title: `refused ${criterion} ${score}`, detail: "", path: null, lineStart: null, lineEnd: null, version: null },
    });
    const refused = (finding: string, criterion: string) => ({ finding, criterion, verdict: "not_fixed" as const, note: "Still there." });
    const round2: Evaluation = {
      ...evaluation([agent({ criteria: ["quality"], result: { summary: [], findings: [], verdicts: [refused("0.a1.1", "quality"), refused("0.a1.2", "quality")] } })]),
      responses: [answered("0.a1.1", "quality", 7), answered("0.a1.2", "quality", 6)],
    };
    const { toFix, minor } = reviewPoints(round2);
    expect(toFix.map((p) => p.title)).toEqual(["refused quality 6"]);
    expect(minor.map((p) => p.title)).toEqual(["refused quality 7"]);
    expect(minor[0]!.notFixed).toBeDefined();
  });

  it("are coloured against their minimum: green from it, never green below it", () => {
    const green = 135;
    expect(scoreHue(9, 10)).toBeLessThan(50);
    expect(scoreHue(7, 7)).toBe(50);
    expect(scoreHue(7, 8)).toBeLessThan(50);
    expect(scoreHue(9, 7)).toBeGreaterThan(scoreHue(7, 7));
    expect(scoreHue(10, 10)).toBe(green);
    expect(scoreHue(0, 0)).toBe(50);
    expect(reviewPoints(e).toFix.map((p) => p.minimum)).toEqual([7, 10]);
  });

  it("read the minimum the evaluation was prepared with", () => {
    const strict = { ...e, criteria: DEFAULT_CRITERIA.map((c) => (c.id === "quality" ? { ...c, minimum: 8 } : c)) };
    expect(reviewPoints(strict).toFix.map((p) => p.title)).toEqual(["quality 6", "quality 7", "security 9"]);
  });
});
