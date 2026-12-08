import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals, type NewEvaluation } from "../src/core/evals.ts";
import { main } from "../src/cli/main.ts";
import { readPageData, writePage } from "../src/core/page.ts";
import { verifyRuns, latest, overall } from "../src/core/scores.ts";
import { reviewHTML } from "../web/review.ts";
import { AT_FACTOR, fakeResult, featureRepo, FIX_AT, MANIFEST, review, type FakeVerdict, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const agents = [
  { runner: "claude" as const, criteria: ["bugs" as const] },
  { runner: "codex" as const, model: " o3 ", criteria: ["security" as const, "quality" as const] },
];

const prepare = (evals: Evals, over: Partial<NewEvaluation> = {}) => evals.prepare({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST, ...over }).evaluation;

/** Runs lr in the test repository, and gives its exit code and what it printed. */
async function lr(...args: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await main(args, { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
  return { code, out };
}

/** Runs one pass of a reviewer on these criteria, at the branch's head, and gives its prompt. */
function pass(evals: Evals, id: number, criteria: string[], verdict?: FakeVerdict, found = true): string {
  evals.setAgents(id, [{ runner: "claude", criteria }]);
  return review(evals, id, verdict, found).prompts[0]!;
}

const fix = (remark: number | number[]) => ({ remark, status: "fixed", text: "Fixed in the head.", locations: [FIX_AT] });
const dispute = (remark: number) => ({ remark, status: "disputed", text: "The factor is right." });
const stateOf = (evals: Evals, id: number) => evals.remarks(evals.get(id)).map((r) => [r.number, r.state]);

describe("a branch's evaluation", () => {
  it("is one per branch: a new analysis or a new commit adds to it instead of starting another", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals, { intent: " Double f " });
    expect(e).toMatchObject({ id: 1, intent: "Double f", baseSha: repo.git("rev-parse", "main").trim(), agents: [] });
    pass(evals, e.id, ["bugs"]);
    expect(stateOf(evals, e.id)).toEqual([[1, "new"]]);

    repo.write("src/c.ts", "export const c = 3;\n");
    const second = repo.commit("More");
    const again = prepare(evals, { manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, request: "Double f, again." } } });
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
    expect(prepare(evals, { head: "other" }).id).toBe(2);
    // A head that is no branch starts its own each time.
    expect(prepare(evals, { head: second }).id).toBe(3);
    expect(prepare(evals, { head: second }).id).toBe(4);
  });

  it("refuses unknown branches, empty changes, a missing manifest and bad agents", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const create = (over: object) => () => prepare(evals, over);
    expect(create({ head: "nope" })).toThrow(/Unknown branch/);
    expect(create({ head: "main" })).toThrow(/no change/);
    expect(create({ manifest: undefined })).toThrow(/A manifest is required/);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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

  it("refuses to brief a branch whose target is gone, rather than review its old commit", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    repo.git("checkout", "-q", "-b", "stacked");
    repo.write("src/s.ts", "export const s = 1;\n");
    repo.commit("Stacked");
    const e = evals.prepare({ base: "feature", head: "stacked", createdBy: "me", manifest: MANIFEST }).evaluation;
    repo.git("branch", "-q", "-D", "feature");
    repo.write("src/s.ts", "export const s = 2;\n");
    repo.commit("Fix");
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/Unknown branch or commit: feature/);
    expect(evals.get(e.id).agents).toEqual([]);
  });

  it("settles a dispute the reviewer refused, and only such a dispute", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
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

describe("passes and commands at the same time", () => {
  it("keep every pass when lr prepare writes a new analysis, and the next brief still adds passes", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    prepare(evals, { manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, why: "Callers need it." } } });
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.criteria, a.analysis])).toEqual([
      ["a1", ["bugs"], 1],
      ["a2", ["tests"], 2],
    ]);
    // Each brief is a file of its own, created once: lr prepare and lr respond never rewrite one.
    expect(readdirSync(join(evals.dir, String(e.id), "agents")).filter((f) => f.startsWith("brief-")).sort()).toEqual(["brief-0.json", "brief-1.json"]);
  });

  it("check a result against the analysis its pass was briefed with, and show verify's verdict on that analysis only", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(r!.prompt, "utf8");
    // A new criterion arrives while verify is at work: its result answers the prompt it was given.
    const changed = { ...MANIFEST, acceptance_criteria: [...MANIFEST.acceptance_criteria, { id: "negative", what: "f of -1 gives -2" }], evidence: [{ ...MANIFEST.evidence[0]!, proves: ["doubles", "negative"] }] };
    prepare(evals, { manifest: changed });
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(prompt, ["verify"])));
    const after = evals.get(e.id);
    expect(after.agents[0]).toMatchObject({ status: "done", analysis: 1 });
    expect(after.analysis).toBe(2);
    // What it saw of the first analysis proves nothing of the second.
    expect(verifyRuns(latest(after)).size).toBe(0);
    const shown = (await lr("show")).out;
    expect(shown).toContain("Verify: not run on the latest commit and analysis");
    expect((await lr("show", "--pr")).out).toContain("- ⏳ f of -1 gives -2");
  });

  it("judge a remark as it stood when the pass was briefed: an answer given meanwhile waits for the next pass", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(r!.prompt, "utf8");
    expect(prompt).toContain("Where it stands: new");
    evals.respond(e.id, [fix(1)]);
    // Its prompt asked whether remark 1 still holds: that verdict is taken, and leaves the newer fix to verify.
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(prompt, ["bugs"], () => "holds", false)));
    const [one] = evals.remarks(evals.get(e.id));
    expect(one).toMatchObject({ state: "fixed" });
    expect(one!.history.map((h) => h.action)).toEqual(["raised", "answered_fixed"]);
    // The next pass judges the fix.
    expect(pass(evals, e.id, ["bugs"], () => "fixed", false)).toContain("Where it stands: fixed, to verify");
    expect(stateOf(evals, e.id)).toEqual([[1, "verified"]]);
  });

  it("let the owner replace a pass that stopped without handing in, by a pass on the head", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [stuck] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(stuck!.prompt, "utf8");
    repo.write("src/c.ts", "export const c = 3;\n");
    const head = repo.commit("More");
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/a1 \(bugs\) of evaluation #1 is still at work on these criteria.*--replace/);
    expect(evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }], true)).toEqual({ added: ["a2"], dropped: [{ id: "a1", criteria: [] }] });
    expect(evals.get(e.id).agents.map((a) => [a.id, a.status, a.headSha])).toEqual([
      ["a1", "dropped", e.headSha],
      ["a2", "waiting", head],
    ]);
    expect(() => evals.submit(e.id, "a1", JSON.stringify(fakeResult(prompt, ["bugs"])))).toThrow(/a1 was replaced by a later pass/);
    // lr brief gets ready only the pass still waiting.
    expect(evals.brief(e.id, () => "lr submit").map((r) => r.agent)).toEqual(["a2"]);
  });

  it("brief only the new passes when some are added while others are at work", async () => {
    repo = featureRepo();
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "m.json");
    expect((await lr("brief", "--agent", "claude=bugs")).out).toContain("a1  claude");
    const second = (await lr("brief", "--agent", "claude=tests")).out;
    expect(second).toContain("a2  claude");
    expect(second).not.toContain("a1  claude");
    // Without a new pass, lr brief gets ready again those still at work.
    expect((await lr("brief")).out).toMatch(/a1  claude[\s\S]*a2  claude/);
  });

  it("record no answer of a batch when one of them points at lines that do not exist", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    pass(evals, e.id, ["bugs"], () => "holds");
    const missing = { ...FIX_AT, line_start: 900, line_end: 901 };
    expect(() => evals.respond(e.id, [fix(1), { ...fix(2), locations: [missing] }])).toThrow(/the response to remark 2, location 1/);
    expect(stateOf(evals, e.id)).toEqual([
      [1, "new"],
      [2, "new"],
    ]);
    expect(evals.events(e.id).filter((ev) => ev.type === "response")).toEqual([]);
  });
});

describe("the evaluation of a branch", () => {
  it("is found whatever the spelling of its target", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals, { base: "main" });
    expect(prepare(evals, { base: "refs/heads/main" }).id).toBe(e.id);
    repo.git("remote", "add", "origin", repo.dir);
    repo.git("update-ref", "refs/remotes/origin/main", repo.git("rev-parse", "main").trim());
    expect(prepare(evals, { base: "origin/main" }).id).toBe(e.id);
    // A local branch named like a remote one is a target of its own.
    repo.git("branch", "origin/main", "main");
    expect(prepare(evals, { base: "refs/heads/origin/main" }).id).not.toBe(e.id);
  });

  it("starts anew when the branch's stored one is of an older lr", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    const spec = join(evals.dir, String(e.id), "spec.json");
    const { format: _, ...old } = JSON.parse(readFileSync(spec, "utf8"));
    writeFileSync(spec, JSON.stringify(old));
    expect(evals.find(e.id)).toBeNull();
    expect(prepare(evals).id).toBe(e.id + 1);
  });
});

describe("through lr", () => {
  /** Remarks 1 and 2 of bugs, both disputed and refused by the reviewer. */
  async function refusedDisputes(): Promise<Evals> {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "m.json");
    pass(evals, 1, ["bugs"]);
    pass(evals, 1, ["bugs"], () => "holds");
    evals.respond(1, [dispute(1), dispute(2)]);
    pass(evals, 1, ["bugs"], () => "disagree", false);
    return evals;
  }

  it("settles a dispute as the user said: --accept closes it, --refuse leaves it for the owner to fix, the page says so", async () => {
    const evals = await refusedDisputes();
    expect((await lr("settle", "1", "--accept", "--note", "Right.")).out).toContain("Remark 1 of evaluation #1: dispute accepted by the user, closed");
    expect((await lr("settle", "2", "--refuse", "--note", "Fix it.")).out).toContain("Remark 2 of evaluation #1: dispute refused by the user: the owner fixes it");
    const [one, two] = evals.remarks(evals.get(1));
    expect(one).toMatchObject({ state: "dispute_accepted", ruling: "accepted" });
    expect(one!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_accepted", text: "Right." });
    expect(two).toMatchObject({ state: "dispute_refused", ruling: "refused" });
    expect(two!.history.at(-1)).toMatchObject({ by: "user", action: "ruling_refused", text: "Fix it." });
    const pages = join(evals.dir, "1", "findings");
    expect(readFileSync(join(pages, "1.html"), "utf8")).toContain("Closed: dispute accepted.");
    expect(readFileSync(join(pages, "2.html"), "utf8")).toContain("Waiting for the owner&#39;s fix: you refused the dispute.");
    expect((await lr("settle", "2", "--accept")).code).toBe(1);
  });

  it("writes a page for each remark it links to, closed ones included, with its code and history", async () => {
    const evals = await refusedDisputes();
    await lr("settle", "1", "--accept");
    const index = readFileSync(evals.pageFile(1), "utf8");
    const links = JSON.stringify(readPageData(index).view.remarks.map((r) => r.number));
    expect(links).toBe("[1,2]");
    for (const n of [1, 2]) {
      const html = readFileSync(join(evals.dir, "1", "findings", `${n}.html`), "utf8");
      expect(html).toContain(`<span class="crumb-sep">/</span>Remark ${n}</span>`);
      expect(html).toContain("return x * 2;");
      expect(html).toContain("the owner disputes it");
      expect(html).toContain("dispute refused");
    }
    expect(readFileSync(join(evals.dir, "1", "findings", "1.html"), "utf8")).toContain("the user accepts the dispute");
    // The last remark's page has no Next: the one before links to it.
    expect(readFileSync(join(evals.dir, "1", "findings", "1.html"), "utf8")).toContain('<a class="btn sm" href="2.html">Next →</a>');
    expect(readFileSync(join(evals.dir, "1", "findings", "2.html"), "utf8")).toContain('<span class="btn sm" aria-disabled="true">Next →</span>');
  });

  it("reads a pass's locations at the commit it was briefed on, though the branch moved meanwhile", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    repo.write("src/a.ts", "// moved\n// down\nexport const a = 3;\n\nexport function f(x: number) {\n  return x * 3;\n}\n");
    const moved = repo.commit("Moved");
    // The evaluation moves to the new commit before the pass hands in: its code is still read at the pass's.
    expect(prepare(evals).headSha).toBe(moved);
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"])));
    const [remark] = evals.remarks(evals.get(e.id));
    expect(remark!.locations[0]).toMatchObject({ commit: e.headSha, lines: [{ n: 4, text: "  return x * 2;" }] });
  });

  it("moves a reviewer's checkout to the commit of its next pass, with that commit's files", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    const first = evals.reviewer(e.id, "a1").checkout;
    repo.write("src/a.ts", "export const a = 3;\n");
    const head = repo.commit("Three");
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    expect(r!.checkout).toBe(first);
    expect(repo.git("-C", r!.checkout, "rev-parse", "HEAD").trim()).toBe(head);
    expect(readFileSync(join(r!.checkout, "src", "a.ts"), "utf8")).toBe("export const a = 3;\n");
    expect(readFileSync(r!.prompt, "utf8")).toContain(head.slice(0, 10));
  });

  it("writes the page again when an answer arrives while it renders, so that no answer is hidden", async () => {
    const evals = await refusedDisputes();
    const view = evals.view.bind(evals);
    let calls = 0;
    // The first snapshot is taken, then the owner answers before the page is checked.
    evals.view = (id: number) => {
      const v = view(id);
      if (calls++ === 0) evals.settle(1, 2, false, "Fix it.");
      return v;
    };
    const file = writePage(evals, 1, { js: "", css: "" });
    expect(calls).toBeGreaterThan(1);
    expect(readPageData(readFileSync(file, "utf8")).view.remarks[1]).toMatchObject({ ruling: "refused" });
    expect(readFileSync(join(evals.dir, "1", "findings", "2.html"), "utf8")).toContain("you refused the dispute");
  });
});

describe("the example of the issue, through lr", () => {
  it("ends with 5 remarks: 2 fixed and verified, 1 fix refused, 2 new, on the commits they were raised on", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    const commitA = e.headSha;
    // Monday: the tests reviewer adds 3 remarks on commit A.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    const [t1] = evals.brief(e.id, () => "lr submit");
    const three = ["One", "Two", "Three"].map((title) => ({ criterion: "tests", score: 3, title: `Untested ${title.toLowerCase()}`, detail: "No test.", fix: "Add one.", locations: [AT_FACTOR] }));
    evals.submit(e.id, t1!.agent, JSON.stringify({ ...fakeResult(readFileSync(t1!.prompt, "utf8"), ["tests"]), summary: [{ criterion: "tests", score: 3, summary: "Untested." }], findings: three }));
    // The owner fixes them on commit B and answers them.
    repo.write("tests/a.test.ts", "test\n");
    const commitB = repo.commit("Tests");
    writeFileSync(join(repo.dir, "answers.json"), JSON.stringify([fix([1, 2, 3])]));
    const answered = await lr("respond", "--file", "answers.json");
    expect(answered.code, answered.out).toBe(0);
    expect(answered.out).toContain("3 answers recorded on evaluation #1");
    // Tuesday: the performance reviewer adds 1 remark on B.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["performance"] }]);
    const [p] = evals.brief(e.id, () => "lr submit");
    const slow = { criterion: "performance", score: 5, title: "Slow loop", detail: "Quadratic.", fix: "Use a map.", locations: [AT_FACTOR] };
    evals.submit(e.id, p!.agent, JSON.stringify({ ...fakeResult(readFileSync(p!.prompt, "utf8"), ["performance"]), summary: [{ criterion: "performance", score: 5, summary: "Slow." }], findings: [slow] }));
    // The tests reviewer runs again: 2 fixes hold, 1 does not, and it finds a new problem.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    const [t2] = evals.brief(e.id, () => "lr submit");
    const again = fakeResult(readFileSync(t2!.prompt, "utf8"), ["tests"], (n) => (n === 3 ? "not_fixed" : "fixed"));
    const fourth = { criterion: "tests", score: 4, title: "Untested error path", detail: "No test.", fix: "Add one.", locations: [AT_FACTOR] };
    evals.submit(e.id, t2!.agent, JSON.stringify({ ...again, summary: [{ criterion: "tests", score: 3, summary: "Still untested." }], findings: [fourth] }));

    const remarks = evals.remarks(evals.get(e.id));
    expect(remarks.map((r) => [r.number, r.criterion, r.state, r.history[0]!.commit])).toEqual([
      [1, "tests", "verified", commitA],
      [2, "tests", "verified", commitA],
      [3, "tests", "fix_refused", commitA],
      [4, "performance", "new", commitB],
      [5, "tests", "new", commitB],
    ]);
    const shown = (await lr("show")).out;
    expect(shown).toContain("Remarks: 3 to fix · 0 minor · 2 closed");
    expect(shown).toMatch(/3\. +\[Tested\] Untested three \(src\/a\.ts:4\) · fix refused/);
    expect(shown).toContain("Closed:");
  });
});

describe("rounds", () => {
  it("exist no more in the stored data, the CLI's output or the page", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    const outs = [(await lr("help")).out, (await lr("help", "respond")).out, (await lr("prepare", "--manifest", "m.json")).out];
    pass(evals, 1, ["bugs"]);
    evals.respond(1, [fix(1)]);
    pass(evals, 1, ["bugs"], () => "not_fixed");
    outs.push((await lr("show")).out, (await lr("show", "--markdown")).out, (await lr("list")).out);
    for (const out of outs) expect(out).not.toMatch(/\bround/i);
    const stored = readdirSync(join(evals.dir, "1"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"));
    for (const f of stored) expect(readFileSync(join(evals.dir, "1", f), "utf8")).not.toMatch(/"(previous|responses|settled|fresh|carried|reviewedBefore|verifyLoop|priorVerify|declined)"/);
    const page = readFileSync(evals.pageFile(1), "utf8");
    expect(JSON.stringify(readPageData(page))).not.toMatch(/\bround/i);
    expect(reviewHTML(evals.get(1), evals.remarks(evals.get(1)))).not.toMatch(/\bround/i);
  });
});

describe("the reviewers", () => {
  it("each get a checkout of their head and a prompt, and their results are stored", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, agents);
    const { prompts, checkouts } = review(evals, e.id);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("- src/a.ts (modified, +2 −2)");
    expect(prompts[1]).toContain('"enum":["quality","security"]');
    expect(checkouts.map((c) => basename(c))).toEqual([`${e.id}-bugs`, `${e.id}-quality+security`]);
    const done = evals.get(e.id);
    expect(done.agents.map((a) => a.status)).toEqual(["done", "done"]);
    expect(overall(done)).toEqual({ bugs: 2, quality: 10, security: 10 });
    expect(done.agents[0]!.result!.findings[0]!.locations).toEqual([
      { path: "src/a.ts", lineStart: 4, lineEnd: 4, side: "head", role: "problem", note: "The factor.", commit: done.headSha, lines: [{ t: "+", o: null, n: 4, text: "  return x * 2;" }] },
    ]);
    const view = evals.view(e.id);
    expect(view.files.map((f) => [f.path, f.skipped])).toEqual([
      ["package-lock.json", "generated"],
      ["src/a.ts", null],
      ["src/b.ts", null],
    ]);
    expect(view.commits.map((c) => c.subject)).toEqual(["Double f"]);
  });

  it("keep their checkout while the branch lives, and the one a reviewer submits from until the next lr command", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, [agents[0]!]);
    const [r] = evals.brief(e.id, () => "lr submit");
    new Evals(r!.checkout).submit(e.id, "a1", JSON.stringify(fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"])));
    evals.sweep();
    expect(existsSync(r!.checkout)).toBe(true);
    // The branch is gone: lr removes its checkouts, but not the one it runs in.
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-D", "feature");
    new Evals(r!.checkout).sweep();
    expect(existsSync(r!.checkout)).toBe(true);
    evals.sweep();
    expect(existsSync(r!.checkout)).toBe(false);
  });

  it("refuse a result that is not JSON, or for an agent that does not exist", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    evals.setAgents(e.id, [agents[0]!]);
    expect(() => evals.submit(e.id, "a1", "I found nothing.")).toThrow(/not valid: .*no JSON/);
    expect(() => evals.submit(e.id, "a9", "{}")).toThrow(/no agent a9/);
    expect(evals.get(e.id).agents[0]!.status).toBe("waiting");
  });

  it("works from a linked worktree, storing in the common git directory", () => {
    repo = featureRepo();
    const linked = `${repo.dir}-linked`;
    repo.git("worktree", "add", "-q", "--detach", linked, "feature");
    try {
      const fromLinked = new Evals(linked);
      expect(fromLinked.dir).toBe(new Evals(repo.dir).dir);
      expect(fromLinked.dir).toContain(join(".git", "loopreview", "evals"));
      const e = prepare(fromLinked);
      expect(new Evals(repo.dir).get(e.id).head).toBe("feature");
    } finally {
      repo.git("worktree", "remove", "--force", linked);
    }
  });
});

describe("Verify", () => {
  it("shows its latest pass, its screenshots kept, and raises its items below 10 as remarks", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    const run = (score: number) => {
      evals.setAgents(e.id, [{ runner: "claude", criteria: ["verify"] }]);
      const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
      mkdirSync(join(r!.checkout, ".lr-runs"), { recursive: true });
      writeFileSync(join(r!.checkout, ".lr-runs", "shot.png"), "png");
      const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["verify"]);
      const runs = result.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] }));
      const context = result.context.map((c) => ({ ...c, score }));
      evals.submit(e.id, r!.agent, JSON.stringify({ ...result, runs, context, summary: [{ criterion: "verify", score, summary: "Verdict." }] }));
    };
    run(7);
    const first = evals.remarks(evals.get(e.id));
    expect(first.map((r) => [r.criterion, r.item, r.title, r.state])).toContainEqual(["verify", "coverage:intent", expect.any(String), "new"]);
    expect(first.every((r) => r.criterion === "verify" && r.minimum === 10)).toBe(true);
    evals.respond(e.id, first.map((r) => ({ remark: r.number, status: "fixed", text: "Done." })));
    run(10);
    const shown = latest(evals.get(e.id));
    expect(overall(shown).verify).toBe(10);
    expect([...verifyRuns(shown).values()][0]!.media).toEqual(["a2-run-1-shot.png"]);
    expect(evals.remarks(evals.get(e.id)).every((r) => r.state === "verified")).toBe(true);
  });
});

describe("Evals.view", () => {
  it("keeps the files of the commit the evaluation is at, until a command moves it", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    const before = evals.view(e.id).files;
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    expect(evals.view(e.id).files).toEqual(before);
    evals.setAgents(e.id, [agents[0]!]);
    expect(evals.view(e.id).files.map((f) => f.path)).toContain("src/c.ts");
  });
});

describe("commands that cross each other", () => {
  it("counts a stored result only once its remarks are published, and publishes it once when lr submit runs again", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    // lr stopped after storing the result, before publishing it.
    const dir = join(evals.dir, String(e.id));
    rmSync(join(dir, "events", "1.json"));
    expect(evals.get(e.id).agents[0]!.status).toBe("waiting");
    expect(overall(latest(evals.get(e.id))).bugs).toBeUndefined();
    expect(evals.remarks(evals.get(e.id))).toEqual([]);
    // lr submit again publishes it, once: its remark appears, and the pass is done.
    evals.submit(e.id, "a1", "{}");
    expect(evals.get(e.id).agents[0]!.status).toBe("done");
    expect(evals.remarks(evals.get(e.id)).map((r) => r.number)).toEqual([1]);
    expect(() => evals.submit(e.id, "a1", "{}")).toThrow(/already handed in/);
    expect(evals.events(e.id).filter((ev) => ev.type === "pass" && ev.agent === "a1")).toHaveLength(1);
    // So does any command that adds a pass or an event, before it reads the remarks.
    rmSync(join(dir, "events", "1.json"));
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.status, a.asked])).toEqual([
      ["a1", "done", []],
      ["a2", "waiting", [1]],
    ]);
    expect(evals.events(e.id).filter((ev) => ev.type === "pass" && ev.agent === "a1")).toHaveLength(1);
  });

  it("stores an answer right after the events it was checked against, and replays none that a later event made wrong", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [fix(1)]);
    pass(evals, e.id, ["bugs"], () => "fixed", false);
    expect(stateOf(evals, e.id)).toEqual([[1, "verified"]]);
    // A fix checked while the remark was open, stored after the verdict closed it, changes nothing.
    const dir = join(evals.dir, String(e.id), "events");
    const late = { seq: 99, at: new Date().toISOString(), commit: e.headSha, type: "response", answers: [{ remark: 1, status: "fixed", text: "Late.", locations: [] }] };
    writeFileSync(join(dir, "99.json"), JSON.stringify(late));
    expect(stateOf(evals, e.id)).toEqual([[1, "verified"]]);
    // lr respond itself checks the remark as the latest event leaves it.
    expect(() => evals.respond(e.id, [fix(1)])).toThrow(/remark 1 is closed \(fixed and verified\)/);
  });

  it("gives a branch one evaluation even when two lr prepare start it together", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const rival = new Evals(repo.dir);
    // The rival lr prepare writes and claims its evaluation while this one is writing its own.
    const claim = (evals as any).claim.bind(evals);
    (evals as any).claim = (file: string, id: number) => {
      prepare(rival);
      return claim(file, id);
    };
    const e = prepare(evals);
    expect(evals.list().map((x) => x.id)).toEqual([e.id]);
    expect(rival.list().map((x) => x.id)).toEqual([e.id]);
  });

  it("prepares a detached commit first in a repository, where no branch was prepared yet", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const sha = repo.git("rev-parse", "feature").trim();
    expect(prepare(evals, { head: sha }).head).toBe(sha);
    expect(evals.list()).toHaveLength(1);
  });

  it("leaves no evaluation and no lock behind an lr prepare interrupted before its claim", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    (evals as any).claim = () => {
      throw new Error("Interrupted");
    };
    expect(() => prepare(evals)).toThrow(/Interrupted/);
    const next = new Evals(repo.dir);
    expect(next.list()).toEqual([]);
    expect(next.forBranch("feature")).toBeNull();
    const e = prepare(next);
    expect(next.list().map((x) => x.id)).toEqual([e.id]);
  });

  it("gives a branch made again under its name a new evaluation, which commands take, and keeps it through reflog expiry", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = prepare(evals);
    pass(evals, first.id, ["bugs"]);
    // Git forgetting the branch's history keeps its evaluation.
    repo.git("reflog", "expire", "--expire=now", "--all");
    expect(prepare(evals).id).toBe(first.id);
    repo.git("checkout", "-q", "main");
    repo.git("branch", "-q", "-D", "feature");
    repo.git("checkout", "-q", "-b", "feature");
    repo.write("src/n.ts", "export const n = 1;\n");
    repo.commit("New work");
    // Until it is prepared, the branch made again has no evaluation of its own.
    expect(evals.forBranch("feature")).toBeNull();
    const second = prepare(evals);
    expect(second.id).not.toBe(first.id);
    expect(second.agents).toEqual([]);
    expect(evals.remarks(second)).toEqual([]);
    expect(evals.forBranch("feature")).toMatchObject({ evaluation: { id: second.id }, others: [] });
  });

  it("keeps the analysis when lr prepare gets the same manifest, criteria and files, and verify's verdict with it", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["verify"]);
    expect(evals.prepare({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST }).changed).toBe(false);
    const same = evals.get(e.id);
    expect(same.analysis).toBe(1);
    expect(verifyRuns(latest(same)).size).toBe(1);
    expect(readdirSync(join(evals.dir, String(e.id), "analyses"))).toEqual(["1.json"]);
    expect(evals.prepare({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, why: "Other." } } }).changed).toBe(true);
  });

  it("counts verify only on the commits it ran on: a new commit shows it as not run, code scores stay", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["verify"]);
    pass(evals, e.id, ["bugs"]);
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    // Briefing another reviewer moves the evaluation to the new commit, with the same analysis.
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["security"] }]);
    const moved = evals.get(e.id);
    expect(moved.analysis).toBe(1);
    expect(verifyRuns(latest(moved)).size).toBe(0);
    expect(overall(latest(moved)).bugs).toBe(2);
    expect((await lr("show")).out).toContain("Verify: not run on the latest commit and analysis");
    expect((await lr("show", "--pr")).out).toContain("- ⏳ f of 2 gives 4");
  });

  it("keeps code scores when the analysis changes", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    prepare(evals, { manifest: { ...MANIFEST, intent: { ...MANIFEST.intent, why: "Other." } } });
    expect(overall(latest(evals.get(e.id))).bugs).toBe(2);
  });

  it("stores each analysis's files under names of their own: a later one never writes over an earlier one's", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const attach = (content: string) => {
      writeFileSync(join(repo.dir, "out.txt"), content);
      return { ...MANIFEST, evidence: [{ ...MANIFEST.evidence[0]!, files: ["out.txt"] }] };
    };
    const e = prepare(evals, { manifest: attach("first") });
    prepare(evals, { manifest: attach("second") });
    const files = join(evals.dir, String(e.id), "files");
    expect(readdirSync(files).sort()).toEqual(["out-2.txt", "out.txt"]);
    expect(readFileSync(join(files, "out.txt"), "utf8")).toBe("first");
    expect(readFileSync(join(files, "out-2.txt"), "utf8")).toBe("second");
  });

  it("refuses a verdict that keeps a code remark open without saying where it still is", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"], () => "holds", false);
    const bare = { ...result, verdicts: result.verdicts.map(({ remark, criterion, verdict, note }) => ({ remark, criterion, verdict, note })) };
    expect(() => evals.submit(e.id, r!.agent, JSON.stringify(bare))).toThrow(/does not say where the problem still is/);
    expect(evals.get(e.id).agents[1]!.status).toBe("waiting");
  });

  it("refuses answers with a bad number among good ones, or no kind, and records none of them", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    expect(() => evals.respond(e.id, [{ ...fix(1), remark: [1, 0] }])).toThrow(/must be a remark's number/);
    expect(() => evals.respond(e.id, [{ ...fix(1), status: null }])).toThrow(/status: is required/);
    expect(evals.events(e.id).filter((ev) => ev.type === "response")).toEqual([]);
    expect(stateOf(evals, e.id)).toEqual([[1, "new"]]);
  });

  it("empties a reused checkout of what the previous reviewer left, but what git ignores", () => {
    repo = featureRepo();
    repo.write(".gitignore", "node_modules/\n");
    repo.commit("Ignore");
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    const checkout = evals.reviewer(e.id, "a1").checkout;
    writeFileSync(join(checkout, "left.txt"), "from the previous reviewer");
    mkdirSync(join(checkout, "node_modules"), { recursive: true });
    writeFileSync(join(checkout, "node_modules", "kept.js"), "");
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    evals.brief(e.id, () => "lr submit");
    expect(existsSync(join(checkout, "left.txt"))).toBe(false);
    expect(existsSync(join(checkout, "node_modules", "kept.js"))).toBe(true);
  });

  it("keeps a remark's page that a newer refresh wrote: a remark never goes away", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    writePage(evals, e.id, { js: "", css: "" });
    const newer = join(evals.dir, String(e.id), "findings", "2.html");
    writeFileSync(newer, "a page a newer refresh wrote");
    writePage(evals, e.id, { js: "", css: "" });
    expect(readFileSync(newer, "utf8")).toBe("a page a newer refresh wrote");
  });
});

describe("lr settle and lr brief --replace", () => {
  it("refuses a ruling with neither --accept nor --refuse, or both, and leaves the dispute as it was", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "m.json");
    pass(evals, 1, ["bugs"]);
    evals.respond(1, [dispute(1)]);
    pass(evals, 1, ["bugs"], () => "disagree", false);
    const before = JSON.stringify(evals.remarks(evals.get(1)));
    expect((await lr("settle", "1")).out).toContain("Usage: lr settle");
    expect((await lr("settle", "1", "--accept", "--refuse")).out).toContain("Usage: lr settle");
    expect(JSON.stringify(evals.remarks(evals.get(1)))).toBe(before);
  });

  it("drops a stopped pass for one on the head, and warns of the criteria it had that no new pass takes", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "m.json");
    await lr("brief", "--agent", "claude=bugs,security");
    expect((await lr("brief", "--agent", "claude=bugs")).code).toBe(1);
    const out = (await lr("brief", "--agent", "claude=bugs", "--replace")).out;
    expect(out).toContain("Warning, tell the user: --replace dropped a1, which also had security");
    expect(out).toMatch(/a2 +claude/);
    expect(evals.get(1).agents.map((a) => [a.id, a.status])).toEqual([
      ["a1", "dropped"],
      ["a2", "waiting"],
    ]);
  });
});

describe("what a command reads while others write", () => {
  it("leaves a fix given while a pass works to the next pass, though the pass verifies the one before", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    evals.respond(e.id, [fix(1)]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }]);
    const [r] = evals.brief(e.id, () => "lr submit");
    const prompt = readFileSync(r!.prompt, "utf8");
    // A second fix while the pass checks the first: its verdict on the first is not taken.
    evals.respond(e.id, [{ ...fix(1), text: "Fixed again." }]);
    evals.submit(e.id, r!.agent, JSON.stringify(fakeResult(prompt, ["bugs"], () => "fixed", false)));
    const [one] = evals.remarks(evals.get(e.id));
    expect(one!.state).toBe("fixed");
    expect(one!.history.map((h) => h.action)).toEqual(["raised", "answered_fixed", "answered_fixed"]);
  });

  it("numbers the remarks of a pass that handed in after the evaluation was read", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    pass(evals, e.id, ["bugs"]);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["tests"] }]);
    const before = evals.get(e.id);
    // A pass hands in between reading the evaluation and reading its events.
    writeFileSync(join(repo.dir, "src", "t.ts"), "");
    const [r] = evals.brief(e.id, () => "lr submit");
    const result = { ...fakeResult(readFileSync(r!.prompt, "utf8"), ["tests"]), findings: [{ criterion: "tests", score: 3, title: "Untested factor", detail: "No test.", fix: "Test it.", locations: [AT_FACTOR] }], summary: [{ criterion: "tests", score: 3, summary: "No test." }] };
    evals.submit(e.id, r!.agent, JSON.stringify(result));
    expect(evals.remarks(before).map((x) => [x.number, x.criterion])).toEqual([
      [1, "bugs"],
      [2, "tests"],
    ]);
  });

  it("takes, without a number, the evaluation lr prepare last wrote for the branch, and names the others", async () => {
    repo = featureRepo();
    repo.git("branch", "develop", "main");
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "m.json", "--base", "develop");
    await lr("prepare", "--manifest", "m.json", "--base", "main");
    await lr("prepare", "--manifest", "m.json", "--base", "develop");
    const shown = (await lr("show")).out;
    expect(shown).toContain("Evaluation #1: the one branch feature was last prepared for, against develop. The branch has others: #2 (against main); give a number to use one.");
    expect(shown).toContain("Evaluation #1: feature → develop");
  });

  it("shows verify at work while its pass runs on an earlier commit", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    writeFileSync(join(repo.dir, "m.json"), JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "m.json");
    evals.setAgents(1, [{ runner: "claude", criteria: ["verify"] }]);
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    evals.setAgents(1, [{ runner: "claude", criteria: ["bugs"] }]);
    expect((await lr("show")).out).toContain("Verify: at work.");
  });
});
