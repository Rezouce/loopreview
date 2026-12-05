import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, type Agent, type Evaluation, type Part } from "../src/core/model.ts";
import { ALL_CRITERIA, findings, lineScore, overall, partNotes, partScore, scoreHue, evalStatus } from "../src/core/scores.ts";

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

describe("scores", () => {
  const e = evaluation([
    agent({
      result: {
        summary: [{ criterion: "bugs", score: 6, summary: "" }, { criterion: "quality", score: 1, summary: "not asked" }],
        parts: [{ part: "P1", scores: [{ criterion: "bugs", score: 7, note: "n" }, { criterion: "security", score: 9, note: "" }] }],
        findings: [{ part: "P1", criterion: "bugs", score: 2, lineStart: 5, lineEnd: 5, title: "t", detail: "", fix: "" }],
      },
    }),
    agent({ id: "a2", criteria: ["bugs"], result: { summary: [{ criterion: "bugs", score: 4, summary: "" }], parts: [{ part: "P1", scores: [{ criterion: "bugs", score: 8, note: "" }] }], findings: [] } }),
    agent({ id: "a3", criteria: ["intent"], status: "waiting" }),
  ]);

  it("takes the lowest overall score per criterion, ignoring criteria an agent was not asked", () => {
    expect(overall(e)).toEqual({ bugs: 4 });
  });

  it("gives a part the lowest score under the lens", () => {
    const notes = partNotes(e).get("P1");
    expect(partScore(notes, ALL_CRITERIA)).toBe(7);
    expect(partScore(notes, "security")).toBe(9);
    expect(partScore(notes, "intent")).toBeNull();
  });

  it("supports criteria named all and constructor", () => {
    const custom = evaluation([agent({
      criteria: ["all", "constructor"],
      result: {
        summary: [{ criterion: "all", score: 9, summary: "" }, { criterion: "constructor", score: 5, summary: "" }],
        parts: [{ part: "P1", scores: [{ criterion: "all", score: 9, note: "" }, { criterion: "constructor", score: 5, note: "" }] }],
        findings: [],
      },
    })]);
    expect(overall(custom)).toEqual({ all: 9, constructor: 5 });
    expect(partScore(partNotes(custom).get("P1"), "all")).toBe(9);
    expect(partScore(partNotes(custom).get("P1"), ALL_CRITERIA)).toBe(5);
  });

  it("lowers the lines a finding points at", () => {
    const f = findings(e);
    expect(lineScore(7, part, part.lines[0]!, f, ALL_CRITERIA)).toBe(7);
    expect(lineScore(7, part, part.lines[1]!, f, ALL_CRITERIA)).toBe(2);
    expect(lineScore(9, part, part.lines[1]!, f, "security")).toBe(9);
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
