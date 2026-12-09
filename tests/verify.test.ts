import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { latest, overall, verifyRuns } from "../src/core/scores.ts";
import { fakeResult, featureRepo, MANIFEST, runsAsked, stateIn, verdictsAsked, type Repo } from "./helpers.ts";

const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
let scratch: string;
afterEach(() => {
  repo?.cleanup();
  for (const dir of [home, scratch]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS });
  return { code, out, err };
}

const analyze = () => lr("analyze", "--manifest", join(scratch, "manifest.json"));
const promptOf = (out: string) => readFileSync(/Read (.+?) and do what it says\./.exec(out)![1]!, "utf8");
const agentOf = (out: string) => /^ {2}(a\d+) {2}/m.exec(out)![1]!;

/** Hands in verify's result with lr submit, as its subagent does: every item at `score`, unless the result says otherwise. */
async function submit(agent: string, result: Record<string, unknown>) {
  const file = join(scratch, `${agent}.json`);
  writeFileSync(file, JSON.stringify(result));
  const r = await lr("submit", agent, file);
  expect(r.err).toBe("");
  return r;
}

const scored = (prompt: string, score: number, verdict?: Parameters<typeof fakeResult>[2]) => {
  const result = fakeResult(prompt, ["verify"], verdict);
  return { ...result, context: result.context.map((c) => ({ ...c, score })), summary: [{ criterion: "verify", score, summary: score < 10 ? "Not met yet." : "" }] };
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

  it("runs a first pass: the analysis in its brief, its result scored and its remarks on the Analysis tab", async () => {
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

    await submit(agentOf(r.out), scored(prompt, 6));
    const evals = new Evals(repo.dir);
    const e = evals.get(1);
    expect(overall(latest(e)).verify).toBe(6);
    const remarks = evals.remarks(e);
    expect(remarks.length).toBeGreaterThan(0);
    expect(remarks.every((x) => x.criterion === "verify" && x.state === "new")).toBe(true);
    // The page the Analysis tab reads: verify's pass with its score and runs, and its remarks.
    const data = readPageData(readFileSync(evals.pageFile(1), "utf8"));
    expect(overall(latest(data.view.evaluation)).verify).toBe(6);
    expect(verifyRuns(latest(data.view.evaluation)).get("doubles")?.result).toBe("pass");
    expect(data.view.remarks.map((x) => x.state)).toEqual(remarks.map(() => "new"));
  });

  it("judges each answer of the owner in the next pass: a fix holds or not, a dispute is agreed or not", async () => {
    setUp();
    await analyze();
    const first = await lr("verify", "--agent", "claude");
    await submit(agentOf(first.out), scored(promptOf(first.out), 6));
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

    // The first fix holds, the second does not; the first dispute is agreed, the others are not.
    const verdict = (n: number, state: string) =>
      state === "fixed, to verify" ? (n === remarks[0]!.number ? "fixed" : "not_fixed") : n === remarks[2]!.number ? "agree" : "disagree";
    const result = scored(prompt, 6, verdict);
    await submit(agentOf(second.out), result);
    const after = new Evals(repo.dir).remarks(new Evals(repo.dir).get(1));
    const stateOf = (n: number) => after.find((x) => x.number === n)!.state;
    expect(stateOf(remarks[0]!.number)).toBe("verified");
    expect(stateOf(remarks[1]!.number)).toBe("fix_refused");
    expect(stateOf(remarks[2]!.number)).toBe("dispute_accepted");
    for (const x of remarks.slice(3)) expect(stateOf(x.number)).toBe("dispute_refused");
  });

  it("does not run again the evidence that passed on this commit with the same steps", async () => {
    setUp();
    await analyze();
    const first = await lr("verify", "--agent", "claude");
    // The first pass takes a screenshot of the evidence in its checkout.
    const checkout = new Evals(repo.dir).reviewer(1, agentOf(first.out)).checkout;
    mkdirSync(join(checkout, ".lr-runs"), { recursive: true });
    writeFileSync(join(checkout, ".lr-runs", "shot.png"), "png");
    const firstResult = scored(promptOf(first.out), 6);
    await submit(agentOf(first.out), { ...firstResult, runs: firstResult.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] })) });

    // Same commit, same analysis: the evidence passed, so the next pass does not run it.
    const second = await lr("verify", "--agent", "claude");
    expect(second.out).toContain("1 evidence item passed on this commit already and is not run again.");
    const prompt = promptOf(second.out);
    expect(prompt).toContain("## The evidence that already passed");
    expect(prompt).toContain("- doubles: Ran doubles. (screenshots: a1-run-1-shot.png)");
    expect(runsAsked(prompt)).toEqual([]);
    expect(prompt).not.toContain("## How to run the evidence");
    // Its result gives no run: lr keeps the earlier one, and the criterion it proves may score 10.
    await submit(agentOf(second.out), scored(prompt, 10, () => "gone"));
    const shown = latest(new Evals(repo.dir).get(1));
    expect(overall(shown).verify).toBe(10);
    expect(verifyRuns(shown).get("doubles")).toMatchObject({ result: "pass", output: "Ran doubles.", media: ["a1-run-1-shot.png"] });
    // The page shows the screenshot of the pass that ran the evidence.
    const data = readPageData(readFileSync(new Evals(repo.dir).pageFile(1), "utf8"));
    expect(verifyRuns(latest(data.view.evaluation)).get("doubles")?.media).toEqual(["a1-run-1-shot.png"]);

    // Other steps for the evidence: it runs again.
    writeFileSync(join(scratch, "manifest.json"), JSON.stringify({ ...MANIFEST, evidence: [{ ...MANIFEST.evidence[0], how: "node -e 'console.log(f(2))'" }] }));
    await analyze();
    const changed = await lr("verify", "--agent", "claude");
    expect(runsAsked(promptOf(changed.out))).toEqual(["doubles"]);
    await submit(agentOf(changed.out), { ...scored(promptOf(changed.out), 6), runs: [{ evidence: "doubles", result: "fail", output: "It printed 2.", media: [] }] });

    // A failed run is run again, even on the same commit.
    const failed = await lr("verify", "--agent", "claude");
    expect(runsAsked(promptOf(failed.out))).toEqual(["doubles"]);
    await submit(agentOf(failed.out), scored(promptOf(failed.out), 10, () => "gone"));

    // A new commit: every evidence item runs again.
    repo.write("src/a.ts", "export const a = 3;\n");
    repo.commit("Another change");
    const moved = await lr("verify", "--agent", "claude");
    expect(moved.out).not.toContain("not run again");
    expect(runsAsked(promptOf(moved.out))).toEqual(["doubles"]);
  });
});
