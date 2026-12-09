import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { criterionSummary, main, parseAgent, printable } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { fakeResult, featureRepo, MANIFEST, review, type Repo } from "./helpers.ts";

/** A stand-in for the built UI, inlined in the pages the tests write. */
const ASSETS = { js: "/*app*/", css: "" };

let repo: Repo;
let home: string;
afterEach(() => {
  repo?.cleanup();
  rmSync(home, { recursive: true, force: true });
});

async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const opened: string[] = [];
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, open: (p) => opened.push(p) });
  return { code, out, err, opened };
}

const setUp = () => {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
};

describe("lr", () => {
  // The whole flow, end to end: about 10 s alone, far more while every test file runs at once.
  it("analyses a branch, runs verify, then briefs the reviewers the user chose, takes their results and shows them", async () => {
    setUp();
    expect((await lr("analyze")).err).toContain("Pass --manifest");
    // An editor may write a byte order mark first.
    repo.write("manifest.json", String.fromCharCode(0xfeff) + JSON.stringify(MANIFEST));
    const analysed = await lr("analyze", "--manifest", "manifest.json");
    expect(analysed.code).toBe(0);
    expect(analysed.out).toContain("Analysis of feature recorded: evaluation #1, feature → main at ");
    expect(analysed.out).toContain("  lr verify   (one pass of verify");
    const html = readFileSync(analysed.out.split("\n")[1]!.replace("Page: ", "").trim(), "utf8");
    expect(html).toContain("/*app*/");
    expect(readPageData(html).view.evaluation.agents).toEqual([]);
    expect((await lr("list")).out).toMatch(/#1 {2}feature → main {2}draft/);

    // Verify runs alone, with the user's default agent or the one they name.
    expect((await lr("brief", "1", "--verify")).err).toContain("No default agent for verify");
    expect((await lr("brief", "1", "--agent", "claude=verify,bugs")).err).toContain("Verify runs alone");
    expect((await lr("config")).out).toContain("verify  not set");
    expect((await lr("config", "verify", "claude:opus@medium")).out).toContain("Verify runs with claude:opus@medium");
    expect((await lr("config")).out).toContain("verify  claude:opus@medium");
    const job = await lr("brief", "1", "--verify");
    expect(job.out).toContain("a1  claude, opus, reasoning medium: verify");
    expect(job.out).not.toContain("Warning");
    const jobPrompt = readFileSync(/Read (.+?) and do what it says\./.exec(job.out)![1]!, "utf8");
    expect(jobPrompt).toContain("## Your check: Verify");
    for (const item of ["coverage:intent", "acceptance_criterion:doubles", "evidence:doubles"]) expect(jobPrompt).toContain(`  - verify → ${item}\n`);
    expect(jobPrompt).toContain("- `runs`: one entry per evidence item (doubles):");
    expect(jobPrompt).not.toContain("`parts`: one entry");
    expect(jobPrompt).not.toContain("`requirements`");
    expect((await lr("brief", "1", "--agent", "codex=verify")).err).toContain("still at work");
    expect((await lr("show", "1")).out).toContain("Verify: at work.");
    const jobFile = /JSON object to (.+?), following/.exec(jobPrompt)![1]!;
    writeFileSync(jobFile, JSON.stringify(fakeResult(jobPrompt, ["verify"])));
    expect((await lr("submit", "1", "a1")).code).toBe(0);
    const judged = (await lr("show", "1")).out;
    expect(judged).toContain("Verify: 10/10 (pass a1 at ");
    expect(judged).toContain("  6/10  The acceptance criteria cover the intent [remark 1, new]\n        Checked coverage intent.\n");
    expect(judged).toContain("  6/10  Criterion: f of 2 gives 4 [remark 2, new]\n        Checked acceptance_criterion doubles.\n");
    expect(judged).toContain("  6/10  Evidence expects: It prints 4 (passed) [remark 3, new]\n        Checked evidence doubles.\n");
    expect(judged).toContain("No detailed review yet: no reviewer of the code has run on this branch.");
    expect((await lr("config", "verify", "--unset")).out).toContain("no default agent any more");

    const brief = await lr("brief", "1", "--agent", "claude:opus@max=bugs", "--agent", "codex=security");
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("2 reviewers to launch");
    expect(brief.out).toContain("a2  claude, opus, reasoning max: bugs");
    expect(brief.out).toContain("a3  codex, default model, default reasoning: security");
    expect(brief.out).not.toContain("Warning");
    expect((await lr("brief", "1", "--agent", "claude=bugs")).err).toContain("still at work");
    const prompts = [...brief.out.matchAll(/Read (.+?) and do what it says\.\n/g)].map((m) => m[1]!);
    expect(prompts).toHaveLength(2);
    const prompt = readFileSync(prompts[0]!, "utf8");
    const checkout = /checkout of the head of the change is (.+?): run/.exec(prompt)![1]!;
    expect(prompt).toContain("From your reviewer checkout, run `lr submit 1 a2`.");
    expect(existsSync(join(checkout, "src", "b.ts"))).toBe(true);
    expect((await lr("brief", "2", "--agent", "claude=bugs")).err).toContain("not found");

    const resultFile = /JSON object to (.+?), following/.exec(prompt)![1]!;
    const linesWithoutFile = { criterion: "bugs", score: 5, title: "Lines without a file", detail: "It is lost.", fix: "Place it.", locations: [{ path: null, line_start: 3, line_end: 3, side: "head", role: "problem", note: "Lost." }] };
    writeFileSync(resultFile, JSON.stringify({ summary: [{ criterion: "bugs", score: 5, summary: "One problem." }], findings: [linesWithoutFile], context: [] }));
    const partial = await lr("submit", "1", "a2");
    expect(partial.code).toBe(1);
    expect(partial.err).toMatch(/not valid: Some findings or verdicts cannot be read:\n- finding 1: location 1: it has no path/);

    writeFileSync(resultFile, JSON.stringify(fakeResult(prompt, ["bugs"])));
    // A score below 10 says what keeps it from 10.
    const silent = fakeResult(prompt, ["bugs"]);
    writeFileSync(resultFile, JSON.stringify({ ...silent, summary: silent.summary.map((s) => ({ ...s, summary: "" })) }));
    expect((await lr("submit", "1", "a2")).err).toContain("the bugs summary scores below 10 and does not say what keeps it from 10\n");
    // A bugs finding at 8, Bugs' minimum, is minor.
    const nit = { criterion: "bugs", score: 8, title: "Name to sharpen", detail: "Vague.", fix: "Rename it.", locations: [{ path: "src/a.ts", line_start: 4, line_end: 4, side: "head", role: "problem", note: "The name." }] };
    const withNit = fakeResult(prompt, ["bugs"]);
    writeFileSync(resultFile, JSON.stringify({ ...withNit, findings: [...withNit.findings, nit] }));
    expect((await lr("submit", "1", "a2")).out).toContain("Result of a2 handed in. 1 pass is still at work on evaluation #1.");
    expect((await lr("submit", "1", "a2")).err).toContain("already handed in");
    expect((await lr("list")).out).toMatch(/#1 {2}feature → main {2}running/);

    // Briefed again, only the reviewer still at work is listed.
    const again = await lr("brief", "1");
    expect(again.out).toContain("1 reviewer to launch");
    expect(again.out).not.toContain("a2  ");
    let out = "";
    // A security finding at 9 is below Security's minimum, 10: it is to fix.
    const sec = fakeResult(readFileSync(prompts[1]!, "utf8"), ["security"]);
    const hole = { criterion: "security", score: 9, title: "Input reaches the shell", detail: "Unquoted.", fix: "Quote it.", locations: [{ path: "src/b.ts", line_start: 1, line_end: 1, side: "head", role: "problem", note: "The eval." }] };
    repo.write("a3.json", JSON.stringify({ ...sec, summary: [{ criterion: "security", score: 9, summary: "One hole." }], findings: [hole] }));
    const elsewhere = await main(["submit", "1", "a3", join(repo.dir, "a3.json"), "--repo", repo.dir], { cwd: home, env: {}, out: (t) => (out += t), err: (t) => (out += t), assets: ASSETS });
    expect(elsewhere).toBe(0);
    expect(out).toContain("Result of a3 handed in.\n");
    // The reviewer's slot keeps its checkout for the branch's next pass.
    expect(existsSync(checkout)).toBe(true);
    const finalPage = readPageData(readFileSync(new Evals(repo.dir).pageFile(1), "utf8"));
    expect(finalPage.view.evaluation.agents.map((a) => a.status)).toEqual(["done", "done", "done"]);
    expect((await lr("brief", "1")).out).toContain("Every reviewer of evaluation #1 handed in its result");

    const shown = await lr("show", "1");
    expect(shown.out).toMatch(/Evaluation #1: feature → main at \w{10} \(done\) · 3 passes \(claude, opus, reasoning medium; claude, opus, reasoning max; codex, default model, default reasoning\)/);
    expect(shown.out).toContain("Remarks: 2 to fix · 1 minor");
    expect(shown.out).not.toMatch(/round/i);
    expect(shown.out).toContain("bugs 2 (minimum 8) · security 9 (minimum 10)\n  bugs 2: Summary of bugs.\n  security 9: One hole.\n");
    // A minor remark shows no fix: fixing it is optional.
    expect(shown.out).toContain("5.   [No new bugs] Name to sharpen (src/a.ts:4) · new\n");
    expect(shown.out).not.toContain("→ Rename it.");
    expect(shown.out).toMatch(/To fix, below their criterion's minimum[^\n]*\n.*Wrong factor[\s\S]*Input reaches the shell[\s\S]*\nMinor, at or above their criterion's minimum[^\n]*\n.*Name to sharpen/);
    expect(shown.out).toContain("4.   [No new bugs] Wrong factor (src/a.ts:4) · new\n        → Multiply by 3.\n");
    expect(shown.out).toMatch(/Page: .*loopreview[\\/]evals[\\/]1[\\/]index\.html\n {6}file:\/\/\//);
    const json = JSON.parse((await lr("show", "1", "--json")).out);
    expect(json.scores).toEqual({ verify: 10, bugs: 2, security: 9 });
    // Remarks keep the number they were raised with: verify's first, as it handed in first.
    expect(json.remarks[0]).toMatchObject({ number: 1, criterion: "verify", item: "coverage:intent", state: "new" });
    expect(json.remarks[3]).toMatchObject({ number: 4, agent: "a2", criterion: "bugs", title: "Wrong factor", state: "new" });
    expect((await lr("show", "1", "--json", "--markdown")).code).toBe(1);
    const table = (await lr("show", "1", "--markdown")).out;
    expect(table.startsWith("| Id | Score | Criterion | Title | State |\n|---|---|---|---|---|\n| [4](file:///")).toBe(true);
    expect(table).toMatch(/evals\/1\/findings\/4\.html\) \| 2 \| No new bugs \| Wrong factor \| new \|/);
    const md = (await lr("show", "1", "--pr")).out;
    expect(md).toBe("> Double f.\n\nCallers need twice the value.\n\n### Acceptance criteria\n\n- ✅ f of 2 gives 4\n");
    expect((await lr("show", "9")).code).toBe(1);
  }, 90_000);

  it("shows the decisions, invariants and evidence runs of verify in lr show and in the pull request description", async () => {
    setUp();
    repo.write(
      "manifest.json",
      JSON.stringify({
        ...MANIFEST,
        invariants: [{ id: "three", what: "f of 3 still gives 6" }],
        decisions: [
          { id: "asked", what: "f rounds down", why: "The user asked for it.", departs: true },
          { id: "agreed", what: "f takes no string", why: "The requester agreed.", departs: true, agreed: "Fine, on the ticket" },
          { id: "inside", what: "f stays one line", why: "It is short." },
        ],
        evidence: [...MANIFEST.evidence, { id: "cold", proves: ["doubles"], how: "node -e f(2) --cold", expect: "It prints 4 cold" }, { id: "three", proves: ["three"], how: "node -e f(3)", expect: "It prints 6" }],
      }),
    );
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    // Before verify has run anything, each item waits.
    expect((await lr("show", "1", "--pr")).out).toContain("### Acceptance criteria\n\n- ⏳ f of 2 gives 4\n\n### Invariants\n\n- ⏳ f of 3 still gives 6\n");
    const prompt = readFileSync(/Read (.+?) and do what it says\./.exec((await lr("brief", "1", "--agent", "claude=verify")).out)![1]!, "utf8");
    const result = fakeResult(prompt, ["verify"]);
    // The criterion's second evidence fails while its first passes; the invariant's is not run; the requester's agreement to "asked" cannot be checked.
    result.runs = result.runs.map((r) => (r.evidence === "cold" ? { ...r, result: "fail" } : r.evidence === "three" ? { ...r, result: "not_run" } : r));
    const low = (item: string) => !/^(decision:inside|decision:agreed)$/.test(item);
    result.context = result.context.filter((c) => c.item !== "decision:asked").map((c) => (low(c.item) ? c : { ...c, score: 10, note: "" }));
    writeFileSync(/JSON object to (.+?), following/.exec(prompt)![1]!, JSON.stringify({ ...result, unconfirmed: ["decision:asked"] }));
    expect((await lr("submit", "1", "a1")).code).toBe(0);
    const shown = (await lr("show", "1")).out;
    expect(shown).toContain("   ?    Departs: f rounds down (to confirm by the user: no evidence that they agreed)\n");
    expect(shown).toContain(" 10/10  Departs: f takes no string\n");
    expect(shown).toContain(" 10/10  Decision: f stays one line\n");
    expect(shown).toContain("  6/10  Invariant: f of 3 still gives 6 [remark 3, new]\n");
    expect(shown).toContain("  6/10  Evidence expects: It prints 4 cold (failed) [remark 5, new]\n");
    // One failed evidence item fails the criterion, whatever the others did.
    expect((await lr("show", "1", "--pr")).out).toBe(
      "> Double f.\n\nCallers need twice the value.\n\n### Where the change departs from the request\n\n" +
        "- **f rounds down**: The user asked for it.\n- **f takes no string**: The requester agreed.\n  Agreed: Fine, on the ticket\n\n" +
        "### Acceptance criteria\n\n- ❌ f of 2 gives 4\n\n### Invariants\n\n- ⏸️ f of 3 still gives 6\n",
    );
  });

  it("warns the user of a reviewer on a small model or a low reasoning level", async () => {
    setUp();
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "manifest.json");
    const brief = await lr("brief", "1", "--agent", "claude:haiku@low=verify");
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("Warning, tell the user: a1 (claude, haiku, reasoning low) runs on a small model or a low reasoning level.");
  });

  it("prints no control character it was given, so that a reviewer's text cannot rewrite the terminal", async () => {
    expect(printable("a\u001b[2Jb\u0007\tc\r\n\u009b")).toBe("a[2Jb\tc\n");
    let err = "";
    expect(await main(["\u001b]0;pwned\u0007x"], { cwd: tmpdir(), env: {}, out: () => {}, err: (s) => (err += s) })).toBe(2);
    expect(err).toContain("Unknown command: ]0;pwnedx");
    expect(err).not.toMatch(/[\u0000-\u0008\u000b-\u001f]/);
  });

  it("reads a manifest from a file, its paths relative to it", async () => {
    setUp();
    repo.write("review/manifest.json", JSON.stringify({ ...MANIFEST, intent: { ...MANIFEST.intent, context: "No slower." }, evidence: [{ proves: ["doubles"], how: "node f.js 2", expect: "It prints 4" }], files: [{ path: "log.txt" }] }));
    repo.write("review/log.txt", "log");
    expect((await lr("analyze", "--manifest", "review/manifest.json")).code).toBe(0);
    await lr("brief", "1", "--agent", "claude=verify");
    const evals = new Evals(repo.dir);
    review(evals, 1);
    await lr("brief", "1", "--agent", "claude=bugs");
    const [reviewer] = evals.brief(1, () => "");
    const prompt = readFileSync(reviewer!.prompt, "utf8");
    const result = fakeResult(prompt, ["bugs"]);
    writeFileSync(reviewer!.result, JSON.stringify({ ...result, context: result.context.filter((s) => s.criterion !== "bugs") }));
    expect((await lr("submit", "1", "a2")).err).toContain("no bugs score for manifest items");
    writeFileSync(reviewer!.result, JSON.stringify({ ...result, context: [...result.context, result.context[0]] }));
    expect((await lr("submit", "1", "a2")).err).toContain("duplicate bugs scores for manifest items");
    const { prompts } = review(evals, 1);
    expect(prompts[0]).toContain("Context that cannot be checked in the branch:\n  No slower.");
    const r = await lr("show", "1");
    expect(r.out).toContain("  6/10  Evidence expects: It prints 4 (passed) [remark 3, new]");
    expect((await lr("analyze", "--manifest", "nope.json")).err).toContain("Cannot read the manifest");
  });

  it("offers one-pass tools only: no lr prepare, no loop option, and the help lists analyze, verify, review, split and submit", async () => {
    setUp();
    const help = (await lr("help")).out;
    for (const cmd of ["analyze", "verify", "review", "split", "submit"]) expect(help).toMatch(new RegExp(`^ {2}lr ${cmd} `, "m"));
    expect(help).not.toMatch(/lr prepare|--acceptance-loop|round/i);
    expect(help).toContain("Each command runs one pass and stops");
    const prepare = await lr("prepare", "--manifest", "manifest.json");
    expect(prepare.code).toBe(2);
    expect(prepare.err).toContain("Unknown command: prepare");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json", "--acceptance-loop")).err).toContain("Unknown option '--acceptance-loop'");
  });

  it("reads --agent specs and refuses bad ones", () => {
    expect(parseAgent("codex:o3=bugs,security")).toEqual({ runner: "codex", model: "o3", effort: null, criteria: ["bugs", "security"] });
    expect(parseAgent("claude=verify")).toEqual({ runner: "claude", model: null, effort: null, criteria: ["verify"] });
    expect(parseAgent("claude:opus@max=bugs")).toEqual({ runner: "claude", model: "opus", effort: "max", criteria: ["bugs"] });
    expect(parseAgent("codex@high=bugs")).toEqual({ runner: "codex", model: null, effort: "high", criteria: ["bugs"] });
    expect(() => parseAgent("claude")).toThrow(/Invalid/);
    expect(() => parseAgent("claude=Speed!")).toThrow(/Invalid criterion id/);
  });

  it("prints its usage", async () => {
    setUp();
    expect((await lr("help")).out).toContain("lr brief [<id>]");
    expect((await lr("help", "manifest")).out).toContain('"acceptance_criteria"');
    expect((await lr("nope")).code).toBe(2);
  });
});

describe("the summary of a criterion", () => {
  it("is the one of the agent that scored it lowest, among those done", () => {
    const agent = (id: string, status: "done" | "waiting", score: number, criteria = ["bugs"]) => ({
      id,
      status,
      criteria,
      result: { summary: criteria.map((criterion) => ({ criterion, score, summary: `${id} says ${score}.` })), findings: [], context: [] },
    });
    const e = { agents: [agent("a1", "done", 7), agent("a2", "done", 3), agent("a3", "waiting", 1), agent("a4", "done", 0, ["security"])] } as never;
    expect(criterionSummary(e, "bugs")).toBe("a2 says 3.");
    expect(criterionSummary(e, "tests")).toBeUndefined();
  });
});

describe("lr page", () => {
  it("writes the page again, and opens it when asked", async () => {
    setUp();
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    await lr("analyze", "--manifest", "manifest.json");
    const r = await lr("page", "1", "--open");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/index\.html\nfile:\/\/\//);
    expect(r.opened).toHaveLength(1);
    expect((await lr("page", "7")).err).toContain("not found");
  });
});

describe("the evaluation a command acts on", () => {
  /** #1 of feature, then #2 of another branch analysed from the same checkout, as another session would. */
  async function twoBranches() {
    setUp();
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    repo.git("branch", "other", "main");
    repo.git("checkout", "-q", "other");
    repo.write("src/a.ts", "export const a = 3;\n");
    repo.commit("Other change");
    repo.git("checkout", "-q", "feature");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    const other = await lr("analyze", "--manifest", "manifest.json", "--head", "other");
    expect(other.out).toContain("  lr brief 2 --other-branch --verify ");
    return new Evals(repo.dir);
  }

  it("is the latest evaluation of the current branch when no id is given", async () => {
    const evals = await twoBranches();
    const brief = await lr("brief", "--agent", "claude=verify");
    expect(brief.code).toBe(0);
    expect(brief.out).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against main.\n");
    expect(evals.get(1).agents).toHaveLength(1);
    expect(evals.get(2).agents).toEqual([]);
    const json = await lr("show", "--json");
    expect(JSON.parse(json.out).id).toBe(1);
    expect(json.err).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against main.");
    expect((await lr("page")).out).toMatch(/evals[\\/]1[\\/]index\.html/);
  });

  it("refuses the id of another branch's evaluation, and changes nothing in it", async () => {
    const evals = await twoBranches();
    const refused = await lr("brief", "2", "--agent", "claude=verify");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Evaluation #2 is of branch other, and this checkout is on feature, whose evaluation is #1");
    expect(refused.err).toContain("--other-branch");
    expect(evals.get(2).agents).toEqual([]);
    expect(readdirSync(join(evals.dir, "2", "agents"))).toEqual([]);
    expect(existsSync(join(evals.common, "loopreview", "worktrees"))).toBe(false);
    for (const cmd of ["show", "page"]) expect((await lr(cmd, "2")).err).toContain("Evaluation #2 is of branch other");

    repo.git("checkout", "-q", "main");
    expect((await lr("show", "1")).err).toContain("this checkout is on main, which has no evaluation.");
    expect((await lr("show")).err).toContain("No evaluation of branch main: run lr analyze");
  });

  it("takes another branch's evaluation with --other-branch, and any id from a detached checkout", async () => {
    const evals = await twoBranches();
    const brief = await lr("brief", "2", "--other-branch", "--agent", "claude=verify");
    expect(brief.code).toBe(0);
    const [a1] = evals.get(2).agents;
    expect(a1).toMatchObject({ criteria: ["verify"] });
    const r = evals.reviewer(2, a1!.id);
    const prompt = readFileSync(r.prompt, "utf8");
    expect(readFileSync(join(r.checkout, "src", "a.ts"), "utf8")).toContain("a = 3");
    expect((await lr("show", "2", "--other-branch")).out).toContain("Evaluation #2: other → main");

    // The reviewer hands in from its detached checkout, with the id its prompt names.
    writeFileSync(r.result, JSON.stringify(fakeResult(prompt, ["verify"])));
    let out = "";
    const io = { env: {}, home, out: (s: string) => (out += s), err: (s: string) => (out += s), assets: ASSETS };
    expect(await main(["submit", "2", a1!.id], { ...io, cwd: r.checkout })).toBe(0);
    expect(out).toContain("Result of a1 handed in.\n");
    expect(await main(["show"], { ...io, cwd: r.checkout })).toBe(1);
    expect(out).toContain("No current branch (detached HEAD): name the evaluation.");
  });

  it("hands in with no id on the current branch, and with --repo from a checkout on any branch", async () => {
    const evals = await twoBranches();
    expect((await lr("brief", "--agent", "claude=verify")).code).toBe(0);
    expect((await lr("brief", "2", "--other-branch", "--agent", "claude=verify")).code).toBe(0);
    for (const id of [1, 2]) {
      const r = evals.reviewer(id, "a1");
      writeFileSync(r.result, JSON.stringify(fakeResult(readFileSync(r.prompt, "utf8"), ["verify"])));
    }

    const own = await lr("submit", "a1");
    expect(own.out).toContain("Evaluation #1: the one branch feature was last analysed or reviewed for, against main.\n");
    expect(own.out).toContain("Result of a1 handed in.\n");

    const elsewhere = await lr("submit", "2", "a1", "--repo", repo.dir);
    expect(elsewhere.code).toBe(0);
    expect(elsewhere.out).toContain("Result of a1 handed in.\n");
  });
});
