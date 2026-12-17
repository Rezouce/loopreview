import { describe, expect, it } from "vitest";
import { VERIFY_CRITERION, DEFAULT_CRITERIA, checkScore, isOpen, type Agent, type Evaluation, type Finding, type EvalEvent, type RemarkState, type ResponseVerdict } from "../src/core/model.ts";
import { deriveRemarks, refusedAnswer, remarksToJudge, sortRemarks, userAcceptedItems, verdictsFor, waitingFor } from "../src/core/remarks.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);

const finding = (criterion: string, title: string, score = 3): Finding => ({ criterion, harm: "breaks", reach: "normal", score, title, label: "bug", when: "", result: `${title}.`, observation: "", cost: "", proof: "", fix: "Fix it.", locations: [] });

let clock = 0;
const tick = () => new Date(Date.UTC(2026, 11, 7, 9, 0, clock++)).toISOString();

let seq = 0;
/** The event that published each pass, by its id. */
const published = new Map<string, EvalEvent>();

/** A pass briefed now and handing in now, on a commit, judging the remarks it was asked about. */
function pass(id: string, criteria: string[], headSha: string, findings: Finding[], verdicts: Omit<ResponseVerdict, "note">[] = [], asked = verdicts.map((v) => v.remark), seen = seq): Agent {
  const at = tick();
  published.set(id, { seq: ++seq, at, commit: headSha, type: "pass", agent: id });
  return {
    id,
    runner: "claude",
    model: null,
    criteria,
    baseSha: A,
    headSha,
    asked,
    analysis: 1,
    seen,
    status: "done",
    submittedAt: at,
    result: { summary: criteria.map((c) => ({ criterion: c, score: 5, summary: "S." })), findings, verdicts: verdicts.map((v) => ({ ...v, note: `${v.verdict}.` })) },
  };
}

const fixed = (remark: number, commit = B): EvalEvent => ({ seq: ++seq, at: tick(), commit, type: "response", answers: [{ remark, status: "fixed", text: "Fixed.", locations: [] }] });
const disputed = (remark: number): EvalEvent => ({ seq: ++seq, at: tick(), commit: B, type: "response", answers: [{ remark, status: "disputed", text: "Wrong.", locations: [] }] });
const ruling = (remark: number, accept: boolean): EvalEvent => ({ seq: ++seq, at: tick(), commit: B, type: "ruling", ruling: { remark, accept, note: "Ruled." } });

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
  analysis: 1,
  agents,
  criteria: [VERIFY_CRITERION, ...DEFAULT_CRITERIA],
  manifest: null,
});

/** Replays passes and owner events given in the order they happened. */
function replay(...steps: (Agent | EvalEvent | (() => Agent | EvalEvent))[]) {
  const done = steps.map((s) => (typeof s === "function" ? s() : s));
  const agents = done.filter((s): s is Agent => "runner" in s);
  const events = [...done.filter((s): s is EvalEvent => "seq" in s), ...agents.map((a) => published.get(a.id)!)].sort((x, y) => x.seq - y.seq);
  return deriveRemarks(evaluation(agents), events);
}

const states = (list: { state: RemarkState }[]) => list.map((r) => r.state);

describe("a remark's state", () => {
  it("is new when its reviewer raises it, waiting for the owner", () => {
    const [r] = replay(pass("a1", ["bugs"], A, [finding("bugs", "Off by one")]));
    expect(r).toMatchObject({ number: 1, criterion: "bugs", state: "new", agent: "a1", ruling: null });
    expect(waitingFor(r!)).toBe("owner");
    expect(r!.history).toEqual([expect.objectContaining({ by: "a1", action: "raised", state: "new", commit: A })]);
  });

  it("goes to fixed, to verify, then fixed and verified when its reviewer confirms the fix", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), fixed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "fixed" }]));
    expect(list[0]!.history.map((h) => [h.by, h.action, h.state])).toEqual([
      ["a1", "raised", "new"],
      ["owner", "answered_fixed", "fixed"],
      ["a2", "fixed", "verified"],
    ]);
    expect(isOpen(list[0]!)).toBe(false);
    expect(waitingFor(list[0]!)).toBeNull();
  });

  it("waits for its reviewer once the owner answered it", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X"), finding("bugs", "Y")]), fixed(1), disputed(2));
    expect(states(list)).toEqual(["fixed", "disputed"]);
    expect(list.map((r) => waitingFor(r))).toEqual(["reviewer", "reviewer"]);
  });

  it("goes to fix refused when its reviewer refuses the fix, and the owner answers it again", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), fixed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "not_fixed" }]));
    expect(list[0]).toMatchObject({ state: "fix_refused" });
    expect(waitingFor(list[0]!)).toBe("owner");
    expect(refusedAnswer(list[0]!, "disputed")).toBeNull();
  });

  it("goes to dispute accepted when its reviewer agrees with the dispute", () => {
    const list = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "agree" }]));
    expect(list[0]).toMatchObject({ state: "dispute_accepted" });
  });

  it("goes to dispute refused when its reviewer disagrees, and stays open until the user settles it", () => {
    const refused = [pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }])];
    const [r] = replay(...refused);
    expect(r).toMatchObject({ state: "dispute_refused", ruling: null });
    expect(waitingFor(r!)).toBe("user");
    expect(refusedAnswer(r!, "disputed")).not.toBeNull();
    // The owner may still give the dispute up and fix it.
    expect(refusedAnswer(r!, "fixed")).toBeNull();
    // Its reviewer does not judge it again while the user has not settled it.
    expect(verdictsFor(r!)).toEqual([]);
    expect(remarksToJudge([r!], ["bugs"])).toEqual([]);
    // A dispute given up for a fix is not raised again when the fix is refused.
    const gaveUp = [...refused, fixed(1), pass("a3", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "not_fixed" }])];
    const [after] = replay(...gaveUp);
    expect(after).toMatchObject({ state: "fix_refused" });
    expect(refusedAnswer(after!, "disputed")).toMatch(/must be fixed/);
    expect(replay(...gaveUp, disputed(1))[0]).toMatchObject({ state: "fix_refused" });
  });

  it("is closed when the user accepts the refused dispute, the ruling recorded", () => {
    const [r] = replay(pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }]), ruling(1, true));
    expect(r).toMatchObject({ state: "dispute_accepted", ruling: "accepted" });
    expect(r!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_accepted", text: "Ruled." });
  });

  it("must be fixed once the user refuses the dispute: no dispute again, and its reviewer judges the fix", () => {
    const base = [pass("a1", ["bugs"], A, [finding("bugs", "X")]), disputed(1), pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }]), ruling(1, false)];
    const [r] = replay(...base);
    expect(r).toMatchObject({ state: "dispute_refused", ruling: "refused" });
    expect(r!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_refused" });
    expect(waitingFor(r!)).toBe("owner");
    expect(refusedAnswer(r!, "disputed")).not.toBeNull();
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

  it("keeps an answer the owner gave while its reviewer was at work for the next pass", () => {
    const first = pass("a1", ["bugs"], A, [finding("bugs", "X")]);
    const answer = fixed(1);
    // a2 was briefed on remark 1 as it stood before the fix, and refuses it as unanswered.
    const list = replay(first, answer, pass("a2", ["bugs"], B, [], [{ remark: 1, criterion: "bugs", verdict: "holds" }], [1], answer.seq - 1));
    expect(list[0]).toMatchObject({ state: "fixed" });
    expect(list[0]!.history.map((h) => h.action)).toEqual(["raised", "answered_fixed"]);
    expect(deriveRemarks(evaluation([first]), [published.get("a1")!, answer], answer.seq - 1)[0]!.state).toBe("new");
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

  it("numbers its remarks in the order the passes were published, whatever their clocks or the order they were briefed", () => {
    const early = { ...pass("a1", ["bugs"], A, [finding("bugs", "X")]), submittedAt: "2026-12-07T09:00:00.000Z" };
    const late = { ...pass("a2", ["tests"], A, [finding("tests", "Untested")]), submittedAt: "2026-12-07T09:00:00.000Z" };
    const ev = (a: Agent, s: number): EvalEvent => ({ seq: s, at: a.submittedAt!, commit: A, type: "pass", agent: a.id });
    // a2 was published first: its remark is number 1, and stays so when an answer and another pass follow.
    const events = [ev(late, 1), ev(early, 2)];
    expect(deriveRemarks(evaluation([early, late]), events).map((r) => r.title)).toEqual(["Untested", "X"]);
    const third = { ...pass("a3", ["bugs"], A, [finding("bugs", "Z")]), submittedAt: "2026-12-07T08:00:00.000Z" };
    const more = [...events, { seq: 3, at: "", commit: B, type: "response", answers: [{ remark: 2, status: "fixed", text: "F.", locations: [] }] } as EvalEvent, ev(third, 4)];
    const list = deriveRemarks(evaluation([third, early, late]), more);
    expect(list.map((r) => [r.number, r.title, r.state])).toEqual([
      [1, "Untested", "new"],
      [2, "X", "fixed"],
      [3, "Z", "new"],
    ]);
  });

  it("is not counted before it is published, nor twice", () => {
    const a = pass("a1", ["bugs"], A, [finding("bugs", "X")]);
    expect(deriveRemarks(evaluation([a]), [])).toEqual([]);
    expect(deriveRemarks(evaluation([a]), [published.get("a1")!, { ...published.get("a1")!, seq: 99 }])).toHaveLength(1);
  });

  it("of verify raises its items below 10 that no open remark is about", () => {
    const verify = (id: string, scores: [string, number][]) => ({
      ...pass(id, ["verify"], A, []),
      result: { summary: [{ criterion: "verify", score: 7, summary: "S." }], findings: [], context: scores.map(([item, score]) => ({ item, criterion: "verify", score, note: `What fails in ${item}.`, title: `Title of ${item}` })) },
    });
    const list = replay(verify("a1", [["coverage:intent", 6], ["evidence:e1", 10]]), verify("a2", [["coverage:intent", 6], ["decision:d1", 5]]));
    expect(list.map((r) => [r.number, r.item, r.title, r.state])).toEqual([
      [1, "coverage:intent", "Title of coverage:intent", "new"],
      [2, "decision:d1", "Title of decision:d1", "new"],
    ]);
    // Its problem is its item's note, with no label and no part of a reviewer's finding.
    expect(list.map((r) => [r.problem, r.label, r.observation])).toEqual([
      ["What fails in coverage:intent.", null, ""],
      ["What fails in decision:d1.", null, ""],
    ]);
  });

  it("of verify raises no item again once its dispute was accepted, until verify marks it ✗ again: a new failure", () => {
    const verify = (id: string, ok: boolean, verdicts: Omit<ResponseVerdict, "note">[] = []) => {
      const a = pass(id, ["verify"], A, [], verdicts);
      return { ...a, result: { ...a.result!, context: [{ item: "coverage:intent", criterion: "verify", score: checkScore(ok), note: ok ? "" : "N." }] } };
    };
    // Verify marks ✓ an item whose dispute it accepted, as its brief tells it.
    const byReviewer = replay(verify("a1", false), disputed(1), verify("a2", true, [{ remark: 1, criterion: "verify", verdict: "agree" }]), verify("a3", true));
    expect(byReviewer.map((r) => r.state)).toEqual(["dispute_accepted"]);
    const byUser = replay(verify("a4", false), disputed(1), verify("a5", false, [{ remark: 1, criterion: "verify", verdict: "disagree" }]), ruling(1, true), verify("a6", true));
    expect(byUser.map((r) => r.state)).toEqual(["dispute_accepted"]);
    // A ✗ on it later is a failure the dispute did not cover: a new remark, so align does not stop on it.
    const again = replay(verify("a7", false), disputed(1), verify("a8", true, [{ remark: 1, criterion: "verify", verdict: "agree" }]), verify("a9", false));
    expect(again.map((r) => r.state)).toEqual(["dispute_accepted", "new"]);
    // A fix verified, then the item ✗ again: a new remark too.
    const verified = replay(verify("b1", false), fixed(1), verify("b2", true, [{ remark: 1, criterion: "verify", verdict: "fixed" }]), verify("b3", false));
    expect(verified.map((r) => r.state)).toEqual(["verified", "new"]);
  });

  it("of verify raises no item the user accepted unproved while it says the same, and raises it again once it says something else", () => {
    const verify = (id: string, definition: string, verdicts: Omit<ResponseVerdict, "note">[] = [], score = 0) => {
      const a = pass(id, ["verify"], A, [], verdicts);
      return { ...a, result: { ...a.result!, context: [{ item: "acceptance_criterion:c1", criterion: "verify", score, note: "Its evidence cannot run.", definition }] } };
    };
    const disagree = [{ remark: 1, criterion: "verify", verdict: "disagree" as const }];
    // Verify refuses a dispute on an item it cannot prove; the user takes it unproved: it stays ✗ and opens nothing.
    const kept = replay(verify("c1", "old"), disputed(1), verify("c2", "old", disagree), ruling(1, true), verify("c3", "old"), verify("c4", "old"));
    expect(kept.map((r) => r.state)).toEqual(["dispute_accepted"]);
    expect([...userAcceptedItems(kept)]).toEqual(["acceptance_criterion:c1"]);
    // The owner changes the criterion or its evidence: it is checked anew, and a ✗ is a remark again.
    const changed = replay(verify("c5", "old"), disputed(1), verify("c6", "old", disagree), ruling(1, true), verify("c7", "new"));
    expect(changed.map((r) => r.state)).toEqual(["dispute_accepted", "new"]);
    expect(userAcceptedItems(changed).size).toBe(0);
    // Fixed, then back to what it said when the user accepted it: a ✗ is a remark, the acceptance ended.
    const holds = [{ remark: 2, criterion: "verify", verdict: "fixed" as const }];
    const back = replay(verify("c11", "old"), disputed(1), verify("c12", "old", disagree), ruling(1, true), verify("c13", "new"), fixed(2), verify("c14", "new", holds, 10), verify("c15", "old"));
    expect(back.map((r) => r.state)).toEqual(["dispute_accepted", "verified", "new"]);
    // The user refuses the dispute: the remark stays for the owner to fix, and nothing is accepted.
    const refused = replay(verify("c8", "old"), disputed(1), verify("c9", "old", disagree), ruling(1, false), verify("c10", "old"));
    expect(refused.map((r) => r.state)).toEqual(["dispute_refused"]);
    expect(userAcceptedItems(refused).size).toBe(0);
  });
});

describe("events stored after another changed the remark", () => {
  it("change nothing: a fix after the user accepted the dispute, a fix of a verified remark, a second ruling", () => {
    const one = () => pass("c1", ["bugs"], A, [finding("bugs", "X")]);
    const accepted = replay(one, () => disputed(1), () => pass("c2", ["bugs"], A, [], [{ remark: 1, criterion: "bugs", verdict: "disagree" }]), () => ruling(1, true), () => fixed(1), () => ruling(1, false));
    expect(accepted[0]).toMatchObject({ state: "dispute_accepted", ruling: "accepted" });
    expect(accepted[0]!.history.map((h) => h.action)).toEqual(["raised", "answered_disputed", "disagree", "ruling_accepted"]);
    const verified = replay(() => pass("c3", ["bugs"], A, [finding("bugs", "X")]), () => fixed(1), () => pass("c4", ["bugs"], A, [], [{ remark: 1, criterion: "bugs", verdict: "fixed" }]), () => fixed(1));
    expect(verified[0]!.state).toBe("verified");
    expect(verified[0]!.history.map((h) => h.action)).toEqual(["raised", "answered_fixed", "fixed"]);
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
    const { toFix, closed } = sortRemarks(list);
    expect(closed.map((r) => r.number)).toEqual([1, 2]);
    expect(toFix.map((r) => r.number).sort()).toEqual([3, 4, 5]);
  });
});
