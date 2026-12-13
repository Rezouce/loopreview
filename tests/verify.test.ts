import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { latest, overall, verifyRuns } from "../src/core/scores.ts";
import { atCheck, fakeResult, featureRepo, MANIFEST, runsAsked, stateIn, verdictsAsked, type Repo } from "./helpers.ts";

const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
let scratch: string;
let remote: string | undefined;
afterEach(() => {
  repo?.cleanup();
  for (const dir of [home, scratch, remote]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  remote = undefined;
});

const setUp = () => {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  scratch = mkdtempSync(join(tmpdir(), "lr-scratch-"));
  writeFileSync(join(scratch, "manifest.json"), JSON.stringify(MANIFEST));
};

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  // gh is not called in tests: every pull request is in acme/app and goes into main.
  const pullRequest = (_root: string, pr: string) => ({ base: "main", url: `https://github.com/acme/app/pull/${/\d+$/.exec(pr)![0]}` });
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, pullRequest });
  return { code, out, err };
}

/**
 * setUp, with a remote at …/acme/app.git holding main and the head of pull request 7: a commit
 * no local branch has, as GitHub keeps it under refs/pull/7/head.
 */
function setUpPullRequest(): void {
  setUp();
  remote = join(mkdtempSync(join(tmpdir(), "lr-remote-")), "acme", "app.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  repo.git("remote", "add", "origin", remote);
  repo.git("push", "-q", "origin", "main");
  repo.git("checkout", "-q", "-b", "pr", "main");
  repo.write("src/c.ts", "export const c = 3;\n");
  const sha = repo.commit("Add c");
  repo.git("checkout", "-q", "feature");
  repo.git("branch", "-D", "pr");
  repo.git("push", "-q", "origin", `${sha}:refs/pull/7/head`);
}

const analyze = () => lr("analyze", "--manifest", join(scratch, "manifest.json"));
const promptOf = (out: string) => readFileSync(/Read (.+?) and do what it says\./.exec(out)![1]!, "utf8");
const agentOf = (out: string) => /^ {2}(a\d+) {2}/m.exec(out)![1]!;

/** Hands in verify's result with lr submit, as its subagent does. */
async function submit(agent: string, result: Record<string, unknown>) {
  const file = join(scratch, `${agent}.json`);
  writeFileSync(file, JSON.stringify(result));
  const r = await lr("submit", agent, file);
  expect(r.err).toBe("");
  return r;
}

/** Verify's result with every item checked `ok` (✓) or not (✗), unless the result says otherwise. */
const checked = (prompt: string, ok: boolean, verdict?: Parameters<typeof fakeResult>[2]) => {
  const result = fakeResult(prompt, ["verify"], verdict);
  return { ...result, context: result.context.map((c) => atCheck(c, ok)), summary: [{ criterion: "verify", summary: ok ? "" : "Not met yet." }] };
};

describe("lr verify", () => {
  it("refuses a branch with no analysis, and says to run lr analyze first", async () => {
    setUp();
    // No evaluation at all: none is made.
    const none = await lr("verify", "--agent", "claude");
    expect(none.code).toBe(1);
    expect(none.err).toContain("Verify checks the branch's analysis, and feature has none yet: write a manifest (lr help manifest) and run lr analyze --manifest FILE first.");
    expect(new Evals(repo.dir).list()).toEqual([]);

    // An evaluation lr review made, without an analysis: no verify pass is added, whatever the agent.
    expect((await lr("review", "--criterion", "bugs", "--agent", "claude")).code).toBe(0);
    const reviewed = await lr("verify");
    expect(reviewed.err).toContain("and run lr analyze --manifest FILE first");
    expect(new Evals(repo.dir).get(1).agents.map((a) => a.criteria)).toEqual([["bugs"]]);

    // With the analysis, it needs an agent: the one named, else the user's default.
    expect((await analyze()).code).toBe(0);
    expect((await lr("verify")).err).toContain("No default agent for verify. Ask the user which agent runs it, then lr verify --agent");
    expect((await lr("verify", "--agent", "claude=verify")).err).toContain("verify has no criteria to name");
    expect((await lr("config", "verify", "codex@high")).code).toBe(0);
    const r = await lr("verify");
    expect(r.err).toBe("");
    expect(new Evals(repo.dir).get(1).agents.at(-1)).toMatchObject({ runner: "codex", effort: "high", criteria: ["verify"] });
  });

  it("runs a first pass: the analysis in its brief, its result checked and its remarks on the Analysis tab", async () => {
    setUp();
    expect((await analyze()).out).toContain("lr verify   (one pass of verify");
    const r = await lr("verify", "--agent", "claude:opus@high");
    expect(r.err).toBe("");
    expect(r.out).toContain("Verify of feature → main, evaluation #1 at");
    expect(r.out).toContain("no open remark of verify's to judge.");
    const prompt = promptOf(r.out);
    expect(prompt).toContain("Double f.");
    expect(prompt).toContain("It prints 4");
    expect(prompt).not.toContain("## Your open remarks");
    expect(runsAsked(prompt)).toEqual(["doubles"]);

    await submit(agentOf(r.out), checked(prompt, false));
    const evals = new Evals(repo.dir);
    const e = evals.get(1);
    // Verify's ✗ is kept as the score at 0.
    expect(overall(latest(e)).verify).toBe(0);
    const remarks = evals.remarks(e);
    expect(remarks.length).toBeGreaterThan(0);
    expect(remarks.every((x) => x.criterion === "verify" && x.state === "new")).toBe(true);
    // The page the Analysis tab reads: verify's pass with its check and runs, and its remarks.
    const data = readPageData(readFileSync(evals.pageFile(1), "utf8"));
    expect(overall(latest(data.view.evaluation)).verify).toBe(0);
    expect(verifyRuns(latest(data.view.evaluation)).get("doubles")?.result).toBe("pass");
    expect(data.view.remarks.map((x) => x.state)).toEqual(remarks.map(() => "new"));

    // Each item verify marks ✗ is a ✗, not a score, in lr show's verdict, its remarks and its table.
    const proof = remarks.find((x) => x.item === "proof:doubles")!;
    const shown = (await lr("show")).out;
    expect(shown).toContain(`\n     ✗  Human proof: f of 2 gives 4 [remark ${proof.number}, new]\n        No screenshot shows it.\n`);
    expect(shown).toContain(`\n     ✗  ${`${proof.number}.`.padEnd(4)} [Verify] Human proof: f of 2 gives 4`);
    const table = (await lr("show", "--markdown")).out;
    expect(table).toMatch(new RegExp(`\\| \\[${proof.number}\\]\\([^)]+\\) \\| ✗ \\|`));
    const criterion = remarks.find((x) => x.item === "acceptance_criterion:doubles")!;
    expect(table).toMatch(new RegExp(`\\| \\[${criterion.number}\\]\\([^)]+\\) \\| ✗ \\| Verify \\|`));
    expect((await lr("list")).out).toMatch(/\(verify ✗\)/);
  });

  it("shows verify ✓, never 10, once every item it checks holds", async () => {
    setUp();
    await analyze();
    const r = await lr("verify", "--agent", "claude:opus@high");
    await submit(agentOf(r.out), checked(promptOf(r.out), true));
    const shown = (await lr("show")).out;
    expect(shown).toMatch(/\nVerify: ✓ \(pass a1 at [0-9a-f]{10}\)\n/);
    expect(shown).toContain("\n     ✓  Human proof: f of 2 gives 4\n");
    expect((await lr("list")).out).toMatch(/\(verify ✓\)/);
    expect((await lr("show", "--markdown")).out).not.toMatch(/\| 10 \|/);
  });

  it("judges each answer of the owner in the next pass: a fix holds or not, a dispute is agreed or not", async () => {
    setUp();
    await analyze();
    const first = await lr("verify", "--agent", "claude");
    await submit(agentOf(first.out), checked(promptOf(first.out), false));
    const remarks = new Evals(repo.dir).remarks(new Evals(repo.dir).get(1));
    expect(remarks.length).toBeGreaterThanOrEqual(3);
    // The owner fixes the first two and disputes the rest: the PDF export comes in another pull request.
    const answers = remarks.map((x, i) => (i < 2 ? { remark: x.number, status: "fixed", text: "Added the missing criterion." } : { remark: x.number, status: "disputed", text: "The PDF export comes in another pull request." }));
    writeFileSync(join(scratch, "answers.json"), JSON.stringify(answers));
    expect((await lr("respond", "--file", join(scratch, "answers.json"))).code).toBe(0);

    const second = await lr("verify", "--agent", "claude");
    expect(second.err).toBe("");
    expect(second.out).toContain(`it judges its ${remarks.length} open remarks, ${remarks.length} answered by the owner`);
    const prompt = promptOf(second.out);
    // The brief holds the analysis, verify's earlier remarks with their states, and the owner's answers.
    expect(prompt).toContain("Double f.");
    expect(verdictsAsked(prompt).map((x) => x.remark)).toEqual(remarks.map((x) => x.number));
    expect(stateIn(prompt, remarks[0]!.number)).toBe("fixed, to verify");
    expect(stateIn(prompt, remarks[2]!.number)).toBe("disputed, to judge");
    expect(prompt).toContain("The PDF export comes in another pull request.");
    // Its remarks are marked ✗ in its brief, never with a score.
    expect(prompt).toContain(`${remarks[0]!.number} [verify ✗] `);
    expect(prompt).not.toMatch(/\[verify \d+\/10\]/);

    // The first fix holds, the second does not; the first dispute is agreed, the others are not.
    const verdict = (n: number, state: string) =>
      state === "fixed, to verify" ? (n === remarks[0]!.number ? "fixed" : "not_fixed") : n === remarks[2]!.number ? "agree" : "disagree";
    const failing = checked(prompt, false, verdict);
    // The items of the remarks it closes hold now: ✓.
    const closed = new Set([remarks[0]!.item, remarks[2]!.item]);
    const result = { ...failing, context: failing.context.map((c) => (closed.has(c.item) ? atCheck(c, true) : c)) };
    await submit(agentOf(second.out), result);
    const after = new Evals(repo.dir).remarks(new Evals(repo.dir).get(1));
    const stateOf = (n: number) => after.find((x) => x.number === n)!.state;
    expect(stateOf(remarks[0]!.number)).toBe("verified");
    expect(stateOf(remarks[1]!.number)).toBe("fix_refused");
    expect(stateOf(remarks[2]!.number)).toBe("dispute_accepted");
    for (const x of remarks.slice(3)) expect(stateOf(x.number)).toBe("dispute_refused");

    // The user takes a dispute verify refused: its item stays ✗, opens no remark, and lr show says the user accepted it.
    const taken = remarks.at(-1)!;
    expect(stateOf(taken.number)).toBe("dispute_refused");
    const settled = await lr("settle", String(taken.number), "--accept");
    expect(settled.out).toContain("Its item stays ✗, accepted by the user unproved, and so does verify's verdict");
    const third = await lr("verify", "--agent", "claude");
    const still = checked(promptOf(third.out), false, () => "holds");
    await submit(agentOf(third.out), { ...still, context: still.context.map((c) => (closed.has(c.item) ? atCheck(c, true) : c)) });
    expect(new Evals(repo.dir).remarks(new Evals(repo.dir).get(1)).length).toBe(after.length);
    expect((await lr("show")).out).toMatch(/ {5}✗ {2}[^\n]*\[accepted by the user, unproved\]\n/);
  });

  it("does not run again the evidence that passed on this commit with the same steps", async () => {
    setUp();
    await analyze();
    const first = await lr("verify", "--agent", "claude");
    // The first pass takes a screenshot of the evidence in its checkout.
    const checkout = new Evals(repo.dir).reviewer(1, agentOf(first.out)).checkout;
    mkdirSync(join(checkout, ".lr-runs"), { recursive: true });
    writeFileSync(join(checkout, ".lr-runs", "shot.png"), "png");
    const firstResult = checked(promptOf(first.out), false);
    await submit(agentOf(first.out), { ...firstResult, runs: firstResult.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] })) });

    // Same commit, same analysis: the evidence passed, so the next pass does not run it.
    const second = await lr("verify", "--agent", "claude");
    expect(second.out).toContain("1 evidence item passed on this commit already and is not run again.");
    const prompt = promptOf(second.out);
    expect(prompt).toContain("## The evidence that already passed");
    // Verify opens the screenshot where the evaluation keeps it, not in its checkout.
    expect(prompt).toContain(`- doubles: Ran doubles. (screenshots: ${join(new Evals(repo.dir).filesDir(1), "a1-run-1-shot.png")})`);
    expect(runsAsked(prompt)).toEqual([]);
    expect(prompt).not.toContain("## How to run the evidence");
    // Nothing left to run: the brief does not send verify installing and building.
    expect(prompt).toContain("Every evidence item already passed in an earlier pass on this commit: run none of it, and\ninstall and build nothing.");
    expect(prompt).not.toContain("install the dependencies");
    expect(prompt).not.toContain("Build again before you");
    // Its result gives no run: lr keeps the earlier one, and the criterion it proves may score 10.
    await submit(agentOf(second.out), checked(prompt, true, () => "gone"));
    const shown = latest(new Evals(repo.dir).get(1));
    expect(overall(shown).verify).toBe(10);
    expect(verifyRuns(shown).get("doubles")).toMatchObject({ result: "pass", output: "Ran doubles.", media: ["a1-run-1-shot.png"] });
    // The page shows the screenshot of the pass that ran the evidence.
    const data = readPageData(readFileSync(new Evals(repo.dir).pageFile(1), "utf8"));
    expect(verifyRuns(latest(data.view.evaluation)).get("doubles")?.media).toEqual(["a1-run-1-shot.png"]);

    // A pass that runs a carried evidence again anyway: its own run wins over the carried one.
    const again = await lr("verify", "--agent", "claude");
    await submit(agentOf(again.out), { ...checked(promptOf(again.out), true), runs: [{ evidence: "doubles", result: "pass", output: "Ran it again.", media: [] }] });
    expect(verifyRuns(latest(new Evals(repo.dir).get(1))).get("doubles")).toMatchObject({ output: "Ran it again.", media: [] });

    // Other steps for the evidence: it runs again.
    writeFileSync(join(scratch, "manifest.json"), JSON.stringify({ ...MANIFEST, evidence: [{ ...MANIFEST.evidence[0], how: "node -e 'console.log(f(2))'" }] }));
    await analyze();
    const changed = await lr("verify", "--agent", "claude");
    expect(runsAsked(promptOf(changed.out))).toEqual(["doubles"]);
    await submit(agentOf(changed.out), { ...checked(promptOf(changed.out), false), runs: [{ evidence: "doubles", result: "fail", output: "It printed 2.", media: [] }] });

    // A failed run is run again, even on the same commit.
    const failed = await lr("verify", "--agent", "claude");
    expect(runsAsked(promptOf(failed.out))).toEqual(["doubles"]);
    await submit(agentOf(failed.out), checked(promptOf(failed.out), true, () => "gone"));

    // A new commit: every evidence item runs again.
    repo.write("src/a.ts", "export const a = 3;\n");
    repo.commit("Another change");
    const moved = await lr("verify", "--agent", "claude");
    expect(moved.out).not.toContain("not run again");
    expect(runsAsked(promptOf(moved.out))).toEqual(["doubles"]);
  });

  it("verifies a pull request lr analyze --pr analysed: read only unless --run, and refusals name --pr", async () => {
    setUpPullRequest();
    // No analysis of the pull request: the refusal gives the command that analyses it.
    const none = await lr("verify", "--pr", "7", "--agent", "claude");
    expect(none.err).toContain("lr/pr-7 has none yet: write a manifest (lr help manifest) and run lr analyze --manifest FILE --pr 7 first.");
    const based = await lr("verify", "--pr", "7", "--base", "main", "--agent", "claude");
    expect(based.err).toContain("run lr analyze --manifest FILE --pr 7 --base main first.");

    // lr analyze suggests lr verify on the same pull request, with the target it was given.
    const analysed = await lr("analyze", "--manifest", join(scratch, "manifest.json"), "--pr", "7", "--base", "main");
    expect(analysed.out).toContain("lr verify --pr 7 --base main   (one pass of verify");

    // Its code is read, not run: the evidence is recorded as not run.
    const read = await lr("verify", "--pr", "7", "--agent", "claude");
    expect(read.err).toBe("");
    expect(read.out).toContain("Verify of pull request #7 (branch lr/pr-7) → origin/main, evaluation #1");
    expect(read.out).toContain("Verify reads the pull request's code and runs none of it (--run lets it).");
    expect(promptOf(read.out)).toContain("Run none of it: this pass reads a pull request's code only.");
    expect(new Evals(repo.dir).get(1).agents.at(-1)).toMatchObject({ criteria: ["verify"], readOnly: true });

    // With --run, the user trusts it: verify runs its evidence.
    const run = await lr("verify", "--pr", "7", "--agent", "claude", "--run", "--replace");
    expect(run.err).toBe("");
    expect(run.out).not.toContain("runs none of it");
    expect(promptOf(run.out)).toContain("## How to run the evidence");
    const agents = new Evals(repo.dir).get(1).agents;
    expect(agents.at(-1)!.readOnly).toBeUndefined();
    expect(agents.map((a) => a.status)).toEqual(["dropped", "waiting"]);
  });

  it("suggests lr brief after lr analyze --head names another branch, which lr verify does not reach", async () => {
    setUp();
    repo.git("branch", "other", "feature");
    const r = await lr("analyze", "--manifest", join(scratch, "manifest.json"), "--head", "other");
    expect(r.err).toBe("");
    expect(r.out).toContain("lr brief 1 --other-branch --verify");
    expect(r.out).not.toContain("lr verify");
  });

  it("has lr show suggest lr verify while verify has not run on the current branch, and lr brief for another branch", async () => {
    setUp();
    await analyze();
    const shown = await lr("show");
    expect(shown.out).toContain("Verify: not run yet:\n  lr verify   (one pass of verify");
    expect(shown.out).not.toContain("lr brief --verify");

    // Another branch's evaluation, which lr verify does not reach from here: lr brief names it.
    repo.git("branch", "other", "feature");
    await lr("analyze", "--manifest", join(scratch, "manifest.json"), "--head", "other");
    const other = await lr("show", "2", "--other-branch");
    expect(other.out).toContain("lr brief 2 --other-branch --verify");
    expect(other.out).not.toContain("lr verify");
  });
});
