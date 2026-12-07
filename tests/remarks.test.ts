import { describe, expect, it } from "vitest";
import { ACCEPTANCE_CRITERION, DEFAULT_CRITERIA, type Agent, type Evaluation, type Finding, type OwnerEvent, type RemarkState, type ResponseVerdict } from "../src/core/model.ts";
import { deriveRemarks, mayDispute, remarksToJudge, sortRemarks, verdictsFor, waitingFor } from "../src/core/remarks.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);

const finding = (criterion: string, title: string, score = 3): Finding => ({ criterion, score, title, detail: `${title}.`, fix: "Fix it.", locations: [] });

let clock = 0;
const tick = () => new Date(Date.UTC(2026, 11, 7, 9, 0, clock++)).toISOString();

/** A pass that handed in, on a commit, judging the remarks it was asked about. */
function pass(id: string, criteria: string[], headSha: string, findings: Finding[], verdicts: Omit<ResponseVerdict, "note">[] = [], asked = verdicts.map((v) => v.remark)): Agent {
  return {
    id,
    runner: "claude",
    model: null,
    criteria,
    baseSha: A,
    headSha,
    asked,
    status: "done",
    submittedAt: tick(),
    result: { summary: criteria.map((c) => ({ criterion: c, score: 5, summary: "S." })), findings, verdicts: verdicts.map((v) => ({ ...v, note: `${v.verdict}.` })) },
  };
}

let seq = 0;
const fixed = (remark: number, commit = B): OwnerEvent => ({ seq: ++seq, at: tick(), commit, type: "response", response: { remark, status: "fixed", text: "Fixed.", locations: [] } });
const disputed = (remark: number): OwnerEvent => ({ seq: ++seq, at: tick(), commit: B, type: "response", response: { remark, status: "disputed", text: "Wrong.", locations: [] } });
const ruling = (remark: number, accept: boolean): OwnerEvent => ({ seq: ++seq, at: tick(), commit: B, type: "ruling", ruling: { remark, accept, note: "Ruled." } });

const evaluation = (agents: Agent[]): Evaluation => ({
  id: 1,
  base: "main",
  head: "feature",
  baseSha: A,
  headSha: B,
  intent: "",
  createdAt: "",
  createdBy: "me",
  updatedAt: "",
  agents,
  criteria: [ACCEPTANCE_CRITERION, ...DEFAULT_CRITERIA],
  manifest: null,
});

/** Replays passes and owner events given in the order they happened. */
function replay(...steps: (Agent | OwnerEvent | (() => Agent | OwnerEvent))[]) {
  const done = steps.map((s) => (typeof s === "function" ? s() : s));
  const agents = done.filter((s): s is Agent => "runner" in s);
  const events = done.filter((s): s is OwnerEvent => "seq" in s);
  return deriveRemarks(evaluation(agents), events);
}

const states = (list: { state: RemarkState }[]) => list.map((r) => r.state);

describe("a remark's state", () => {
  it("is new when its reviewer raises it, waiting for the owner", () => {
    const [r] = replay(pass("a1", ["bugs"], A, [finding("bugs", "Off by one")]));
    expect(r).toMatchObject({ number: 1, criterion: "bugs", state: "new", open: true, agent: "a1", ruling: null });
    expect(waitingFor(r!)).toBe("owner");
    expect(r!.history).toEqual([expect.objectContaining({ by: "a1", action: "raised", state: "new", commit: A })]);
  });

  it("goes to fixed, to verify, then fixed and verified when its reviewer confirms the fix", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), fixed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "fixed" }]));
    expect(list[0]!.history.map((h) => [h.by, h.action, h.state])).toEqual([
      ["a1", "raised", "new"],
      ["owner", "fixed", "fixed"],
      ["a2", "fixed", "verified"],
    ]);
    expect(list[0]!.open).toBe(false);
    expect(waitingFor(list[0]!)).toBeNull();
  });

  it("waits for its reviewer once the owner answered it", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X"), finding("bugs", "Y")]), fixed(1), disputed(2));
    expect(states(list)).toEqual(["fixed", "disputed"]);
    expect(list.map((r) => waitingFor(r))).toEqual(["reviewer", "reviewer"]);
  });

  it("goes to fix refused when its reviewer refuses the fix, and the owner answers it again", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), fixed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "not_fixed" }]));
    expect(list[0]).toMatchObject({ state: "fix_refused", open: true });
    expect(waitingFor(list[0]!)).toBe("owner");
    expect(mayDispute(list[0]!)).toBe(true);
  });

  it("goes to dispute accepted when its reviewer agrees with the dispute", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "agree" }]));
    expect(list[0]).toMatchObject({ state: "dispute_accepted", open: false });
  });

  it("goes to dispute refused when its reviewer disagrees, and stays open until the user settles it", () => {
    const refused = [pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }])];
    const [r] = replay(...refused);
    expect(r).toMatchObject({ state: "dispute_refused", open: true, ruling: null });
    expect(waitingFor(r!)).toBe("user");
    expect(mayDispute(r!)).toBe(false);
    // Its reviewer does not judge it again while the user has not settled it.
    expect(verdictsFor(r!)).toEqual([]);
    expect(remarksToJudge([r!], ["bugs"])).toEqual([]);
  });

  it("is closed when the user accepts the refused dispute, the ruling recorded", () => {
    const [r] = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }]), ruling(1, true));
    expect(r).toMatchObject({ state: "dispute_accepted", open: false, ruling: "accepted" });
    expect(r!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_accepted", text: "Ruled." });
  });

  it("must be fixed once the user refuses the dispute: no dispute again, and its reviewer judges the fix", () => {
    const base = [pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }]), ruling(1, false)];
    const [r] = replay(...base);
    expect(r).toMatchObject({ state: "dispute_refused", open: true, ruling: "refused" });
    expect(r!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_refused" });
    expect(waitingFor(r!)).toBe("owner");
    expect(mayDispute(r!)).toBe(false);
    // Unanswered, its reviewer still checks it.
    expect(verdictsFor(r!)).toEqual(["holds", "gone"]);
    const [after] = replay(...base, fixed(1), pass("a3", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "fixed" }]));
    expect(after).toMatchObject({ state: "verified", ruling: "refused" });
  });

  it("is re-checked when unanswered: still new when it holds, fixed and verified when gone", () => {
    const list = replay(
      pass("a1", ["bugs"], A, [finding("bugs", "X"), finding("bugs", "Y")]),
      pass("a2", ["bugs"], B, [], [
        { remark: 1, criterion: "bugs", verdict: "holds" },
        { remark: 2, criterion: "bugs", verdict: "gone" },
      ]),
    );
    expect(states(list)).toEqual(["new", "verified"]);
    expect(list[0]!.history.map((h) => h.action)).toEqual(["raised", "holds"]);
  });

  it("takes no verdict its state does not allow, nor one on a remark the pass was not asked about", () => {
    const list = replay(
      pass("a1", ["bugs"], A, [finding("bugs", "X"), finding("bugs", "Y")]),
      fixed(1),
      pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "agree" }]),
      pass("a3", ["bugs"], B, [], [{ remark: 2, criterion: "bugs", verdict: "gone" }], []),
    );
    expect(states(list)).toEqual(["fixed", "new"]);
  });
});

describe("a reviewer's pass", () => {
  it("changes the states of its own criteria's remarks only, and adds new ones", () => {
    const list = replay(
      pass("a1", ["bugs"], A, [finding("bugs", "X")]),
      fixed(1),
      // A security pass names the bugs remark: nothing changes.
      pass("a2", ["security"], B, [finding("security", "Leak")], [{ remark: 1, criterion: "bugs", verdict: "not_fixed" }], [1]),
    );
    expect(list.map((r) => [r.number, r.criterion, r.state, r.agent])).toEqual([
      [1, "bugs", "fixed", "a1"],
      [2, "security", "new", "a2"],
    ]);
    expect(list[0]!.history).toHaveLength(2);
  });

  it("is replayed in the order the passes and answers happened, whatever order the passes were briefed", () => {
    const early = pass("a1", ["bugs"], A, [finding("bugs", "X")]);
    const late = pass("a2", ["tests"], A, [finding("tests", "Untested")]);
    // a2 handed in first.
    const [x, y] = [{ ...early, submittedAt: late.submittedAt }, { ...late, submittedAt: early.submittedAt }];
    expect(deriveRemarks(evaluation([x, y]), []).map((r) => r.title)).toEqual(["Untested", "X"]);
  });

  it("of Acceptance raises its items below 10 that no open remark is about", () => {
    const acceptance = (id: string, scores: [string, number][]) => ({
      ...pass(id, ["acceptance"], A, []),
      result: { summary: [{ criterion: "acceptance", score: 7, summary: "S." }], findings: [], context: scores.map(([item, score]) => ({ item, criterion: "acceptance", score, note: "N.", title: `Title of ${item}` })) },
    });
    const list = replay(acceptance("a1", [["coverage:intent", 6], ["evidence:e1", 10]]), acceptance("a2", [["coverage:intent", 6], ["decision:d1", 5]]));
    expect(list.map((r) => [r.number, r.item, r.title, r.state])).toEqual([
      [1, "coverage:intent", "Title of coverage:intent", "new"],
      [2, "decision:d1", "Title of decision:d1", "new"],
    ]);
  });
});

describe("the example of the issue", () => {
  it("ends with 5 remarks: 2 fixed and verified, 1 fix refused, 2 new", () => {
    const list = replay(
      // Monday: the tests reviewer adds 3 remarks on commit A.
      pass("a1", ["tests"], A, [finding("tests", "T1"), finding("tests", "T2"), finding("tests", "T3")]),
      // The owner fixes them on commit B and answers them.
      fixed(1),
      fixed(2),
      fixed(3),
      // Tuesday: the performance reviewer adds 1 remark on B.
      pass("a2", ["performance"], B, [finding("performance", "P1")]),
      // The tests reviewer runs again: 2 fixes hold, 1 does not, and it finds a new problem.
      pass("a3", ["tests"], B, [finding("tests", "T4")], [
        { remark: 1, criterion: "tests", verdict: "fixed" },
        { remark: 2, criterion: "tests", verdict: "fixed" },
        { remark: 3, criterion: "tests", verdict: "not_fixed" },
      ]),
    );
    expect(list.map((r) => [r.number, r.title, r.state])).toEqual([
      [1, "T1", "verified"],
      [2, "T2", "verified"],
      [3, "T3", "fix_refused"],
      [4, "P1", "new"],
      [5, "T4", "new"],
    ]);
    expect(list[3]!.history[0]!.commit).toBe(B);
    const { toFix, closed } = sortRemarks(evaluation([]), list);
    expect(closed.map((r) => r.number)).toEqual([1, 2]);
    expect(toFix.map((r) => r.number).sort()).toEqual([3, 4, 5]);
  });
});
