import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { latest, overall } from "../src/core/scores.ts";
import { AT_FACTOR, fakeResult, featureRepo, review, type FakeVerdict, MANIFEST } from "./helpers.ts";
import { repo, agents, analyze, pass, fix, dispute, stateOf, setRepo } from "./evals-shared.ts";

describe("a branch's evaluation", () => {
  it("is one per branch: a new analysis or a new commit adds to it instead of starting another", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals, { intent: " Double f " });
    expect(e).toMatchObject({ id: 1, intent: "Double f", baseSha: repo.git("rev-parse", "main").trim(), agents: [] });
    pass(evals, e.id, ["bugs"]);
    expect(stateOf(evals, e.id)).toEqual([[1, "new"]]);

    repo.write("src/c.ts", "export const c = 3;\n");
    const second = repo.commit("More");
    const again = analyze(evals, { manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, request: "Double f, again." } } });
    expect(again.id).toBe(e.id);
    expect(again.headSha).toBe(second);
    expect(again.manifest!.intent.request).toBe("Double f, again.");
    expect(again.createdAt).toBe(e.createdAt);
    // Its passes and remarks are kept.
    expect(again.agents.map((a) => [a.id, a.headSha])).toEqual([["a1", e.headSha]]);
    expect(stateOf(evals, e.id)).toEqual([[1, "new"]]);
    expect(evals.list().map((x) => x.id)).toEqual([1]);

    // Another branch has its own.
    repo.git("checkout", "-q", "-b", "other", "main");
    repo.write("src/o.ts", "export const o = 1;\n");
    repo.commit("Other");
    expect(analyze(evals, { head: "other" }).id).toBe(2);
    // A head that is no branch starts its own each time.
    expect(analyze(evals, { head: second }).id).toBe(3);
    expect(analyze(evals, { head: second }).id).toBe(4);
  });

  it("refuses unknown branches, empty changes, a missing manifest and bad agents", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const create = (over: object) => () => analyze(evals, over);
    expect(create({ head: "nope" })).toThrow(/Unknown branch/);
    expect(create({ head: "main" })).toThrow(/no change/);
    expect(create({ manifest: undefined })).toThrow(/A manifest is required/);
    const e = analyze(evals);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", effort: "huge", criteria: ["bugs"] }])).toThrow(/Unknown reasoning level for claude: huge/);
    expect(() => evals.setAgents(e.id, [{ runner: "gpt" as "claude", criteria: ["bugs"] }])).toThrow(/runner/);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: [] }])).toThrow(/no criterion/);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["speed"] }])).toThrow(/Unknown criterion/);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify", "bugs"] }])).toThrow(/Verify runs alone/);
    expect(() => evals.setAgents(e.id, [agents[0]!, agents[0]!])).toThrow(/bugs is given to two reviewers/);
  });
});

describe("the passes", () => {
  it("run any criterion in any order, each on the branch's head, a criterion waiting only for its own pass at work", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    expect(() => evals.brief(e.id, () => "lr submit")).toThrow(/no agent yet/);
    // A reviewer of the code without verify first: lr sets no order.
    evals.setAgents(e.id, agents);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.criteria, a.status])).toEqual([
      ["a1", ["bugs"], "waiting"],
      ["a2", ["quality", "security"], "waiting"],
    ]);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/a1 \(bugs\) of evaluation #1 is still at work/);
    evals.setAgents(e.id, [{ runner: "claude", model: "opus", effort: "high", criteria: ["verify"] }]);
    const { prompts } = review(evals, e.id);
    expect(prompts.some((p) => p.includes("## Your check: Verify"))).toBe(true);
    // Verify scores no code and reports no finding.
    expect(evals.get(e.id).agents[2]).toMatchObject({ status: "done", model: "opus", effort: "high", result: { findings: [] } });

    // A new commit: the next pass runs there.
    repo.write("src/c.ts", "export const c = 3;\n");
    const head = repo.commit("More");
    pass(evals, e.id, ["bugs"]);
    const after = evals.get(e.id);
    expect(after.agents.map((a) => a.headSha.slice(0, 7))).toEqual([e.headSha, e.headSha, e.headSha, head].map((s) => s.slice(0, 7)));
    expect(after.headSha).toBe(head);
    // Each criterion's score is its latest pass's.
    expect(overall(latest(after)).bugs).toBe(2);
  });

  it("are accepted while remarks have no response, and re-check them", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    // No response to remark 1: the next pass of bugs is still taken, and says whether it holds.
    const prompt = pass(evals, e.id, ["bugs"], () => "holds");
    expect(prompt).toContain("## Your open remarks");
    expect(prompt).toContain("Where it stands: new: the owner has not answered it yet");
    const remarks = evals.remarks(evals.get(e.id));
    expect(remarks.map((r) => [r.number, r.state, r.history.map((h) => h.action)])).toEqual([
      [1, "new", ["raised", "holds"]],
      [2, "new", ["raised"]],
    ]);
    // Where it still is, at this pass's head.
    expect(remarks[0]!.history[1]!.locations[0]).toMatchObject({ path: AT_FACTOR.path, lineStart: 4 });
  });

  it("change their own criteria's remarks only: another reviewer is not asked about them", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [fix(1)]);
    const prompt = pass(evals, e.id, ["security"], () => "not_fixed");
    expect(prompt).not.toContain("## Your open remarks");
    expect(evals.get(e.id).agents[1]!.asked).toEqual([]);
    expect(stateOf(evals, e.id)).toEqual([[1, "fixed"]]);
    // A verdict on another criterion's remark is not taken.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["security"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["security"]);
    evals.submit(e.id, r!.agent, JSON.stringify({ ...result, verdicts: [{ remark: 1, criterion: "bugs", verdict: "not_fixed", note: "No.", locations: [AT_FACTOR] }] }));
    expect(evals.get(e.id).agents[2]!.result!.verdicts).toEqual([]);
    expect(stateOf(evals, e.id)).toEqual([[1, "fixed"]]);
  });

  it("must give a verdict on each remark they were asked about, one its state allows", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [fix(1)]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"]);
    expect(() => evals.submit(e.id, r!.agent, JSON.stringify({ ...result, verdicts: [] }))).toThrow(/no verdict on the open remarks 1/);
    expect(() => evals.submit(e.id, r!.agent, JSON.stringify({ ...result, verdicts: [{ remark: 1, criterion: "bugs", verdict: "agree", note: "Ok." }] }))).toThrow(
      /remark 1: it is fixed, to verify, so its verdict is fixed or not_fixed/,
    );
    evals.submit(e.id, r!.agent, JSON.stringify(result));
    expect(stateOf(evals, e.id)).toEqual([
      [1, "verified"],
      [2, "new"],
    ]);
  });
});

describe("the owner's answers", () => {
  it("move each remark through the seven states, its history kept", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    // Five remarks of bugs, one per pass.
    for (let i = 0; i < 5; i++) pass(evals, e.id, ["bugs"], () => "holds");
    expect(stateOf(evals, e.id).map(([, s]) => s)).toEqual(["new", "new", "new", "new", "new"]);
    evals.respond(e.id, [fix([1, 2]), dispute(3), dispute(4)]);
    expect(stateOf(evals, e.id).map(([, s]) => s)).toEqual(["fixed", "fixed", "disputed", "disputed", "new"]);
    const verdicts: Record<number, ReturnType<FakeVerdict>> = { 1: "fixed", 2: "not_fixed", 3: "agree", 4: "disagree", 5: "holds" };
    pass(evals, e.id, ["bugs"], (n) => verdicts[n]!, false);
    expect(stateOf(evals, e.id).map(([, s]) => s)).toEqual(["verified", "fix_refused", "dispute_accepted", "dispute_refused", "new"]);
    const history = evals.remarks(evals.get(e.id))[3]!.history;
    expect(history.map((h) => [h.by, h.action, h.state])).toEqual([
      ["a4", "raised", "new"],
      ["a5", "holds", "new"],
      ["owner", "answered_disputed", "disputed"],
      ["a6", "disagree", "dispute_refused"],
    ]);
    expect(history[2]).toMatchObject({ text: "The factor is right.", commit: evals.get(e.id).headSha });
  });

  it("are refused for a remark that does not exist or is closed, and for a fix of the code with no location", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    expect(() => evals.respond(e.id, [fix(1)])).toThrow(/remark 1 does not exist: evaluation #1 has no remark/);
    pass(evals, e.id, ["bugs"]);
    expect(() => evals.respond(e.id, [fix(7)])).toThrow(/remark 7 does not exist: evaluation #1 has remarks 1 to 1/);
    expect(() => evals.respond(e.id, [{ remark: 1, status: "fixed", text: "Fixed." }])).toThrow(/a fix needs its locations/);
    expect(() => evals.respond(e.id, [{ remark: 1, status: "maybe", text: "?" }])).toThrow(/status: must be one of: fixed, disputed/);
    expect(() => evals.respond(e.id, [fix(1), fix(1)])).toThrow(/1 is answered twice/);
    expect(() => evals.respond(e.id, { nope: true })).toThrow(/must be a list of responses/);
    // Nothing was recorded.
    expect(stateOf(evals, e.id)).toEqual([[1, "new"]]);
    evals.respond(e.id, [fix(1)]);
    pass(evals, e.id, ["bugs"], () => "fixed", false);
    expect(() => evals.respond(e.id, [fix(1)])).toThrow(/remark 1 is closed/);
  });

  it("read their locations at the branch's head, moving the evaluation there", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    repo.write("src/a.ts", "export const a = 3;\n\nexport function f(x: number) {\n  return x * 3;\n}\n");
    const head = repo.commit("Triple f");
    const [r] = evals.respond(e.id, [fix(1)]);
    expect(evals.get(e.id).headSha).toBe(head);
    expect(r!.history.at(-1)!.locations[0]).toMatchObject({ commit: head, lines: [{ t: "+", n: 1, text: "export const a = 3;" }] });
  });
});

describe("the user's ruling", () => {
  it("settles and answers the remarks of a branch already merged into its target", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [dispute(1)]);
    pass(evals, e.id, ["bugs"], () => "disagree", false);
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "Merge feature", "feature");
    // The branch has no change left against its target: the evaluation stays at its commits.
    expect(evals.settle(e.id, 1, false, "Fix it.")).toMatchObject({ state: "dispute_refused", ruling: "refused" });
    evals.respond(e.id, [fix(1)]);
    expect(evals.get(e.id).headSha).toBe(e.headSha);
  });

  it("settles a dispute the reviewer refused, and only such a dispute", () => {
    setRepo(featureRepo());
    const evals = new Evals(repo.dir);
    const e = analyze(evals);
    pass(evals, e.id, ["bugs"]);
    pass(evals, e.id, ["bugs"], () => "holds");
    expect(() => evals.settle(e.id, 1, true, "")).toThrow(/Remark 1 has no refused dispute to settle: it is new/);
    expect(() => evals.settle(e.id, 9, true, "")).toThrow(/Remark 9 does not exist/);
    evals.respond(e.id, [dispute(1), dispute(2)]);
    pass(evals, e.id, ["bugs"], () => "disagree", false);
    expect(stateOf(evals, e.id)).toEqual([
      [1, "dispute_refused"],
      [2, "dispute_refused"],
    ]);
    // The user settles it: not the owner by a new dispute.
    expect(() => evals.respond(e.id, [dispute(1)])).toThrow(/remark 1: its reviewer refused your dispute, the user settles it/);
    // A new pass does not judge it again while the user has not.
    const prompt = pass(evals, e.id, ["bugs"], () => "holds", false);
    expect(prompt).not.toContain("## Your open remarks");

    expect(evals.settle(e.id, 1, true, "The owner is right.")).toMatchObject({ state: "dispute_accepted", ruling: "accepted" });
    const refused = evals.settle(e.id, 2, false, "Fix it.");
    expect(refused).toMatchObject({ state: "dispute_refused", ruling: "refused" });
    expect(refused.history.at(-1)).toMatchObject({ by: "user", action: "ruling_refused", text: "Fix it." });
    expect(() => evals.settle(e.id, 2, true, "")).toThrow(/already settled/);
    expect(() => evals.respond(e.id, [dispute(2)])).toThrow(/remark 2: the user refused its dispute, so it must be fixed/);
    evals.respond(e.id, [fix(2)]);
    pass(evals, e.id, ["bugs"], () => "fixed", false);
    expect(stateOf(evals, e.id)).toEqual([
      [1, "dispute_accepted"],
      [2, "verified"],
    ]);
  });
});
