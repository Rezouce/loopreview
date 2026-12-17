import { describe, expect, it } from "vitest";
import { DEFAULT_CRITERIA, isOpen, type Agent, type Evaluation, type EvalEvent, type Harm, type Reach, type Remark } from "../src/core/model.ts";
import { passEvents } from "./helpers.ts";
import { deriveRemarks } from "../src/core/remarks.ts";
import { verifyStatus, blocksBy, latest, overall, remarkGood, ruleText, scoreHue, scoreOf, evalStatus } from "../src/core/scores.ts";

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
          { criterion: "bugs", harm: "breaks", reach: "normal", score: 3, title: "t", label: "bug", when: "", result: "", observation: "", cost: "", proof: "", fix: "", ...noWhere },
          { criterion: "security", harm: "polish", reach: "normal", score: 9, title: "s", label: "bug", when: "", result: "", observation: "", cost: "", proof: "", fix: "", ...noWhere },
        ],
      },
    }),
    agent({ id: "a2", criteria: ["bugs"], result: { summary: [{ criterion: "bugs", score: 4, summary: "" }], findings: [{ criterion: "bugs", harm: "slows", reach: "normal", score: 7, title: "u", label: "bug", when: "", result: "", observation: "", cost: "", proof: "", fix: "", ...noWhere }] } }),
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
        findings: [{ criterion: "constructor", harm: "misleads", reach: "normal", score: 5, title: "c", label: "bug", when: "", result: "", observation: "", cost: "", proof: "", fix: "", ...noWhere }],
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
  it("leave a criterion with no score while its new pass is at work, and verify's of an earlier analysis out", () => {
    const scored = agent({ criteria: ["bugs"], result: { summary: [{ criterion: "bugs", score: 4, summary: "S." }], findings: [] } });
    const rechecking = evaluation([scored, agent({ id: "a2", criteria: ["bugs"], status: "waiting", result: null })]);
    expect(overall(latest(evaluation([scored]))).bugs).toBe(4);
    expect(overall(latest(rechecking)).bugs).toBeUndefined();
    // A dropped pass counts for nothing: the one before it scores again.
    expect(overall(latest(evaluation([scored, agent({ id: "a2", criteria: ["bugs"], status: "dropped", result: null })]))).bugs).toBe(4);
    const old = agent({ criteria: ["verify"], analysis: 1, result: { summary: [{ criterion: "verify", score: 10, summary: "" }], findings: [] } });
    expect(verifyStatus({ ...evaluation([old]), analysis: 2 })).toBe("outdated");
    expect(verifyStatus(evaluation([old]))).toBe("done");
  });
});

describe("the remarks to fix", () => {
  const finding = (criterion: string, harm: Harm, reach: Reach) => ({ criterion, harm, reach, score: scoreOf(harm, reach), title: `${criterion} ${harm} ${reach}`, label: "bug" as const, when: "", result: "", observation: "", cost: "", proof: "", fix: "", ...noWhere });
  const titles = (e: Evaluation, open: (p: Remark) => boolean) =>
    deriveRemarks(e, events ?? e.agents.map((a, i) => published(i + 1, a))).filter((p) => isOpen(p) && open(p)).map((p) => p.title);
  let events: EvalEvent[] | null = null;
  // Every security finding blocks; on quality, what breaks or misleads users or the maintainer.
  const e = evaluation([
    agent({ criteria: ["security", "quality"], result: { summary: [], findings: [finding("security", "polish", "rare"), finding("quality", "misleads", "maintainer"), finding("quality", "slows", "maintainer")] } }),
  ]);

  it("are the findings their criterion's rule blocks; the others are minor", () => {
    expect(titles(e, (p) => p.blocking)).toEqual(["security polish rare", "quality misleads maintainer"]);
    expect(titles(e, (p) => !p.blocking)).toEqual(["quality slows maintainer"]);
  });

  it("block when the harm and the reach are both listed", () => {
    const rule = { harms: ["breaks", "misleads"] as Harm[], reaches: ["normal"] as Reach[] };
    expect(blocksBy(rule, { harm: "breaks", reach: "normal" })).toBe(true);
    expect(blocksBy(rule, { harm: "misleads", reach: "normal" })).toBe(true);
    expect(blocksBy(rule, { harm: "breaks", reach: "rare" })).toBe(false);
    expect(blocksBy(rule, { harm: "slows", reach: "normal" })).toBe(false);
    expect(blocksBy({ harms: [], reaches: ["normal"] }, { harm: "breaks", reach: "normal" })).toBe(false);
  });

  it("score worse the more harm they do and the more people meet them", () => {
    expect(scoreOf("breaks", "normal")).toBeLessThan(scoreOf("misleads", "normal"));
    expect(scoreOf("misleads", "normal")).toBeLessThan(scoreOf("slows", "normal"));
    expect(scoreOf("slows", "normal")).toBeLessThan(scoreOf("polish", "normal"));
    expect(scoreOf("breaks", "normal")).toBeLessThan(scoreOf("breaks", "maintainer"));
    expect(scoreOf("breaks", "maintainer")).toBeLessThan(scoreOf("breaks", "rare"));
    expect(scoreOf("polish", "normal")).toBe(9);
  });

  it("hold a fix the reviewers did not accept by its rule: a blocking one to fix, the other minor", () => {
    const fixed = (remark: number, seq: number): EvalEvent => ({ seq, at: "2026-12-07T09:00:02.000Z", commit: "", type: "response", answers: [{ remark, status: "fixed", text: "Done.", locations: [] }] });
    const refused = (remark: number) => ({ remark, criterion: "quality", verdict: "not_fixed" as const, note: "Still there." });
    const first = agent({ criteria: ["quality"], submittedAt: "2026-12-07T09:00:01.000Z", result: { summary: [], findings: [finding("quality", "slows", "maintainer"), finding("quality", "misleads", "maintainer")] } });
    const second = agent({ id: "a2", criteria: ["quality"], asked: [1, 2], seen: 3, submittedAt: "2026-12-07T09:00:03.000Z", result: { summary: [], findings: [], verdicts: [refused(1), refused(2)] } });
    const later = evaluation([first, second]);
    events = [published(1, first), fixed(1, 2), fixed(2, 3), published(4, second)];
    expect(titles(later, (p) => p.blocking)).toEqual(["quality misleads maintainer"]);
    expect(titles(later, (p) => !p.blocking)).toEqual(["quality slows maintainer"]);
    expect(deriveRemarks(later, events).map((p) => p.state)).toEqual(["fix_refused", "fix_refused"]);
    events = null;
  });

  it("are coloured by whether they block: a blocking one is never green, a minor one never red", () => {
    const remarks = deriveRemarks(e, passEvents(e));
    expect(remarks.map((p) => p.blocking)).toEqual([true, true, false]);
    // A security nitpick at 9 still blocks: it reads orange, not green.
    expect(scoreHue(9, remarkGood(remarks[0]!))).toBeLessThan(50);
    expect(scoreHue(7, remarkGood(remarks[2]!))).toBeGreaterThan(50);
    expect(scoreHue(3, remarkGood({ blocking: false }))).toBeGreaterThan(50);
    expect(scoreHue(10, 10)).toBe(135);
  });

  it("read the rule the evaluation was analysed with", () => {
    const strict = { ...e, criteria: DEFAULT_CRITERIA.map((c) => (c.id === "quality" ? { ...c, blocks: { harms: ["breaks", "misleads", "slows"] as Harm[], reaches: ["maintainer"] as Reach[] } } : c)) };
    expect(titles(strict, (p) => p.blocking)).toEqual(["security polish rare", "quality misleads maintainer", "quality slows maintainer"]);
  });

  it("name their rule in words", () => {
    expect(ruleText(DEFAULT_CRITERIA.find((c) => c.id === "security")!.blocks)).toBe("every finding blocks");
    expect(ruleText(DEFAULT_CRITERIA.find((c) => c.id === "bugs")!.blocks)).toBe("breaks or misleads, any reach");
    expect(ruleText(DEFAULT_CRITERIA.find((c) => c.id === "ux")!.blocks)).toBe("breaks or misleads, normal reach");
    expect(ruleText(DEFAULT_CRITERIA.find((c) => c.id === "design")!.blocks)).toBe("breaks or misleads, normal or maintainer reach");
    expect(ruleText({ harms: [], reaches: ["normal"] })).toBe("no finding blocks");
  });
});
