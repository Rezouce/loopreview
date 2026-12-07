import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, type Agent, type Evaluation, type OwnerResponse } from "../src/core/model.ts";
import { roundPoints } from "../src/core/rounds.ts";
import { blocks, overall, scoreHue, evalStatus } from "../src/core/scores.ts";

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

const noWhere = { locations: [] };

describe("scores", () => {
  const e = evaluation([
    agent({
      result: {
        summary: [{ criterion: "bugs", score: 6, summary: "" }, { criterion: "quality", score: 1, summary: "not asked" }],
        findings: [
          { criterion: "bugs", score: 2, title: "t", detail: "", fix: "", ...noWhere },
          { criterion: "security", score: 9, title: "s", detail: "", fix: "", ...noWhere },
        ],
      },
    }),
    agent({ id: "a2", criteria: ["bugs"], result: { summary: [{ criterion: "bugs", score: 4, summary: "" }], findings: [{ criterion: "bugs", score: 7, title: "u", detail: "", fix: "", ...noWhere }] } }),
    agent({ id: "a3", criteria: ["intent"], status: "waiting" }),
  ]);

  it("takes the lowest overall score per criterion, ignoring criteria an agent was not asked", () => {
    expect(overall(e)).toEqual({ bugs: 4 });
  });

  it("supports criteria named all and constructor", () => {
    const custom = evaluation([agent({
      criteria: ["all", "constructor"],
      result: {
        summary: [{ criterion: "all", score: 9, summary: "" }, { criterion: "constructor", score: 5, summary: "" }],
        findings: [{ criterion: "constructor", score: 5, title: "c", detail: "", fix: "", ...noWhere }],
      },
    })]);
    expect(overall(custom)).toEqual({ all: 9, constructor: 5 });
    expect(roundPoints(custom)!.map((p) => [p.criterion, p.score])).toEqual([["constructor", 5]]);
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
  const finding = (criterion: string, score: number) => ({ criterion, score, title: `${criterion} ${score}`, detail: "", fix: "", ...noWhere });
  const titles = (e: Evaluation, open: (p: { criterion: string; score: number }) => boolean) =>
    roundPoints(e)!.filter((p) => p.open && open(p)).map((p) => p.title);
  // Security's minimum is 10, Quality's 7.
  const e = evaluation([agent({ criteria: ["security", "quality"], result: { summary: [], findings: [finding("security", 9), finding("quality", 6), finding("quality", 7)] } })]);

  it("are the findings below their criterion's minimum; the others are minor", () => {
    expect(blocks(e, { criterion: "security", score: 9 })).toBe(true);
    expect(blocks(e, { criterion: "quality", score: 6 })).toBe(true);
    expect(blocks(e, { criterion: "quality", score: 7 })).toBe(false);
    expect(titles(e, (p) => blocks(e, p))).toEqual(["quality 6", "security 9"]);
    expect(titles(e, (p) => !blocks(e, p))).toEqual(["quality 7"]);
  });

  it("hold a fix the reviewers did not accept by its point's score: below the minimum to fix, at it minor", () => {
    const answered = (id: string, criterion: string, score: number): OwnerResponse => ({
      finding: id, status: "fixed", text: "Done.", reason: "finding", locations: [],
      point: { id, evaluation: 0, criterion, score, title: `refused ${criterion} ${score}`, detail: "", fix: "", locations: [] },
    });
    const refused = (finding: string, criterion: string) => ({ finding, criterion, verdict: "not_fixed" as const, note: "Still there." });
    const round2: Evaluation = {
      ...evaluation([agent({ criteria: ["quality"], result: { summary: [], findings: [], verdicts: [refused("0.a1.1", "quality"), refused("0.a1.2", "quality")] } })]),
      responses: [answered("0.a1.1", "quality", 7), answered("0.a1.2", "quality", 6)],
    };
    expect(titles(round2, (p) => blocks(round2, p))).toEqual(["refused quality 6"]);
    expect(titles(round2, (p) => !blocks(round2, p))).toEqual(["refused quality 7"]);
    expect(roundPoints(round2)!.map((p) => p.status)).toEqual(["not fixed", "not fixed"]);
  });

  it("are coloured against their minimum: green from it, never green below it", () => {
    const green = 135;
    expect(scoreHue(9, 10)).toBeLessThan(50);
    expect(scoreHue(7, 7)).toBe(50);
    expect(scoreHue(7, 8)).toBeLessThan(50);
    expect(scoreHue(9, 7)).toBeGreaterThan(scoreHue(7, 7));
    expect(scoreHue(10, 10)).toBe(green);
    expect(scoreHue(0, 0)).toBe(50);
    expect(roundPoints(e)!.map((p) => p.minimum)).toEqual([7, 7, 10]);
  });

  it("read the minimum the evaluation was prepared with", () => {
    const strict = { ...e, criteria: DEFAULT_CRITERIA.map((c) => (c.id === "quality" ? { ...c, minimum: 8 } : c)) };
    expect(titles(strict, (p) => blocks(strict, p))).toEqual(["quality 6", "quality 7", "security 9"]);
  });
});
