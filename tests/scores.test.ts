import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, isOpen, type Agent, type Evaluation, type EvalEvent } from "../src/core/model.ts";
import { passEvents } from "./helpers.ts";
import { deriveRemarks } from "../src/core/remarks.ts";
import { acceptanceStatus, blocks, latest, overall, scoreHue, evalStatus } from "../src/core/scores.ts";

const agent = (over: Partial<Agent>): Agent => ({
  id: "a1",
  runner: "claude",
  model: null,
  criteria: ["bugs", "security"],
  baseSha: "",
  headSha: "",
  asked: [],
  analysis: 1,
  seen: 0,
  status: "done",
  submittedAt: "2026-12-07T09:00:00.000Z",
  result: null,
  ...over,
});

const evaluation = (agents: Agent[]): Evaluation => ({ id: 1, base: "main", head: "f", baseSha: "", headSha: "", intent: "", createdAt: "", createdBy: "", updatedAt: "", analysis: 1, criteria: DEFAULT_CRITERIA, agents });

/** The event that published a pass. */
const published = (seq: number, a: Agent): EvalEvent => ({ seq, at: a.submittedAt!, commit: "", type: "pass", agent: a.id });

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
    expect(deriveRemarks(custom, passEvents(custom)).map((p) => [p.criterion, p.score])).toEqual([["constructor", 5]]);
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

describe("the latest passes", () => {
  it("leave a criterion with no score while its new pass is at work, and Acceptance's of an earlier analysis out", () => {
    const scored = agent({ criteria: ["bugs"], result: { summary: [{ criterion: "bugs", score: 4, summary: "S." }], findings: [] } });
    const rechecking = evaluation([scored, agent({ id: "a2", criteria: ["bugs"], status: "waiting", result: null })]);
    expect(overall(latest(evaluation([scored]))).bugs).toBe(4);
    expect(overall(latest(rechecking)).bugs).toBeUndefined();
    // A dropped pass counts for nothing: the one before it scores again.
    expect(overall(latest(evaluation([scored, agent({ id: "a2", criteria: ["bugs"], status: "dropped", result: null })]))).bugs).toBe(4);
    const old = agent({ criteria: ["acceptance"], analysis: 1, result: { summary: [{ criterion: "acceptance", score: 10, summary: "" }], findings: [] } });
    expect(acceptanceStatus({ ...evaluation([old]), analysis: 2 })).toBe("outdated");
    expect(acceptanceStatus(evaluation([old]))).toBe("done");
  });
});

describe("the remarks to fix", () => {
  const finding = (criterion: string, score: number) => ({ criterion, score, title: `${criterion} ${score}`, detail: "", fix: "", ...noWhere });
  const titles = (e: Evaluation, open: (p: { criterion: string; score: number }) => boolean) =>
    deriveRemarks(e, events ?? e.agents.map((a, i) => published(i + 1, a))).filter((p) => isOpen(p) && open(p)).map((p) => p.title);
  let events: EvalEvent[] | null = null;
  // Security's minimum is 10, Quality's 7.
  const e = evaluation([agent({ criteria: ["security", "quality"], result: { summary: [], findings: [finding("security", 9), finding("quality", 6), finding("quality", 7)] } })]);

  it("are the findings below their criterion's minimum; the others are minor", () => {
    expect(blocks(e, { criterion: "security", score: 9 })).toBe(true);
    expect(blocks(e, { criterion: "quality", score: 6 })).toBe(true);
    expect(blocks(e, { criterion: "quality", score: 7 })).toBe(false);
    expect(titles(e, (p) => blocks(e, p))).toEqual(["security 9", "quality 6"]);
    expect(titles(e, (p) => !blocks(e, p))).toEqual(["quality 7"]);
  });

  it("hold a fix the reviewers did not accept by its remark's score: below the minimum to fix, at it minor", () => {
    const fixed = (remark: number, seq: number): EvalEvent => ({ seq, at: "2026-12-07T09:00:02.000Z", commit: "", type: "response", answers: [{ remark, status: "fixed", text: "Done.", locations: [] }] });
    const refused = (remark: number) => ({ remark, criterion: "quality", verdict: "not_fixed" as const, note: "Still there." });
    const first = agent({ criteria: ["quality"], submittedAt: "2026-12-07T09:00:01.000Z", result: { summary: [], findings: [finding("quality", 7), finding("quality", 6)] } });
    const second = agent({ id: "a2", criteria: ["quality"], asked: [1, 2], seen: 3, submittedAt: "2026-12-07T09:00:03.000Z", result: { summary: [], findings: [], verdicts: [refused(1), refused(2)] } });
    const later = evaluation([first, second]);
    events = [published(1, first), fixed(1, 2), fixed(2, 3), published(4, second)];
    expect(titles(later, (p) => blocks(later, p))).toEqual(["quality 6"]);
    expect(titles(later, (p) => !blocks(later, p))).toEqual(["quality 7"]);
    expect(deriveRemarks(later, events).map((p) => p.state)).toEqual(["fix_refused", "fix_refused"]);
    events = null;
  });

  it("are coloured against their minimum: green from it, never green below it", () => {
    const green = 135;
    expect(scoreHue(9, 10)).toBeLessThan(50);
    expect(scoreHue(7, 7)).toBe(50);
    expect(scoreHue(7, 8)).toBeLessThan(50);
    expect(scoreHue(9, 7)).toBeGreaterThan(scoreHue(7, 7));
    expect(scoreHue(10, 10)).toBe(green);
    expect(scoreHue(0, 0)).toBe(50);
    expect(deriveRemarks(e, passEvents(e)).map((p) => p.minimum)).toEqual([10, 7, 7]);
  });

  it("read the minimum the evaluation was prepared with", () => {
    const strict = { ...e, criteria: DEFAULT_CRITERIA.map((c) => (c.id === "quality" ? { ...c, minimum: 8 } : c)) };
    expect(titles(strict, (p) => blocks(strict, p))).toEqual(["security 9", "quality 6", "quality 7"]);
  });
});
