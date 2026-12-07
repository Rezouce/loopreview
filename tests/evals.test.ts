import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals, type NewEvaluation } from "../src/core/evals.ts";
import { main } from "../src/cli/main.ts";
import { readPageData } from "../src/core/page.ts";
import { acceptanceRuns, latest, overall } from "../src/core/scores.ts";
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
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["acceptance", "bugs"] }])).toThrow(/Acceptance runs alone/);
    expect(() => evals.setAgents(e.id, [agents[0]!, agents[0]!])).toThrow(/bugs is given to two reviewers/);
  });
});

describe("the passes", () => {
  it("run any criterion in any order, each on the branch's head, a criterion waiting only for its own pass at work", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    expect(() => evals.brief(e.id, () => "lr submit")).toThrow(/no agent yet/);
    // A reviewer of the code without Acceptance first: lr sets no order.
    evals.setAgents(e.id, agents);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.criteria, a.status])).toEqual([
      ["a1", ["bugs"], "waiting"],
      ["a2", ["quality", "security"], "waiting"],
    ]);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/a1 \(bugs\) of evaluation #1 is still at work/);
    evals.setAgents(e.id, [{ runner: "claude", model: "opus", effort: "high", criteria: ["acceptance"] }]);
    const { prompts } = review(evals, e.id);
    expect(prompts.some((p) => p.includes("## Your check: Acceptance"))).toBe(true);
    // Acceptance scores no code and reports no finding.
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
      ["owner", "disputed", "disputed"],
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

    expect(evals.settle(e.id, 1, true, "The owner is right.")).toMatchObject({ state: "dispute_accepted", open: false, ruling: "accepted" });
    const refused = evals.settle(e.id, 2, false, "Fix it.");
    expect(refused).toMatchObject({ state: "dispute_refused", open: true, ruling: "refused" });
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
    for (const f of stored) expect(readFileSync(join(evals.dir, "1", f), "utf8")).not.toMatch(/"(previous|responses|settled|fresh|carried|reviewedBefore|acceptanceLoop|priorAcceptance|declined)"/);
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

describe("Acceptance", () => {
  it("shows its latest pass, its screenshots kept, and raises its items below 10 as remarks", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = prepare(evals);
    const run = (score: number) => {
      evals.setAgents(e.id, [{ runner: "claude", criteria: ["acceptance"] }]);
      const [r] = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
      mkdirSync(join(r!.checkout, ".lr-runs"), { recursive: true });
      writeFileSync(join(r!.checkout, ".lr-runs", "shot.png"), "png");
      const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
      const runs = result.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] }));
      const context = result.context.map((c) => ({ ...c, score }));
      evals.submit(e.id, r!.agent, JSON.stringify({ ...result, runs, context, summary: [{ criterion: "acceptance", score, summary: "Verdict." }] }));
    };
    run(7);
    const first = evals.remarks(evals.get(e.id));
    expect(first.map((r) => [r.criterion, r.item, r.title, r.state])).toContainEqual(["acceptance", "coverage:intent", expect.any(String), "new"]);
    expect(first.every((r) => r.criterion === "acceptance" && r.minimum === 10)).toBe(true);
    evals.respond(e.id, first.map((r) => ({ remark: r.number, status: "fixed", text: "Done." })));
    run(10);
    const shown = latest(evals.get(e.id));
    expect(overall(shown).acceptance).toBe(10);
    expect([...acceptanceRuns(shown).values()][0]!.media).toEqual(["a2-run-1-shot.png"]);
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
