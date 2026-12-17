import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { criterionSummary, main, parseAgent, printable } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import { fakeResult, MANIFEST, review } from "./helpers.ts";
import { ASSETS, repo, home, lr, setUp } from "./cli-shared.ts";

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
    for (const item of ["coverage:intent", "acceptance_criterion:doubles", "evidence:doubles"]) expect(jobPrompt).toContain(`  - ${item}\n`);
    expect(jobPrompt).toContain("- `runs`: one entry per evidence item (doubles):");
    expect(jobPrompt).not.toContain("`parts`: one entry");
    expect(jobPrompt).not.toContain("`requirements`");
    expect((await lr("brief", "1", "--agent", "codex=verify")).err).toContain("still at work");
    expect((await lr("show", "1")).out).toContain("Verify: at work.");
    const jobFile = /JSON object to (.+?), following/.exec(jobPrompt)![1]!;
    writeFileSync(jobFile, JSON.stringify(fakeResult(jobPrompt, ["verify"])));
    expect((await lr("submit", "1", "a1")).code).toBe(0);
    const judged = (await lr("show", "1")).out;
    expect(judged).toMatch(/Verify: ✗ \(pass a1 at [0-9a-f]{10}\)\. Summary of verify\.\n/);
    expect(judged).toContain("     ✗  The acceptance criteria cover the intent [remark 1, new]\n        Checked coverage intent.\n");
    expect(judged).toContain("     ✗  Criterion: f of 2 gives 4 [remark 2, new]\n        Checked acceptance_criterion doubles.\n");
    expect(judged).toContain("     ✗  Evidence expects: It prints 4 (passed) [remark 3, new]\n        Checked evidence doubles.\n");
    // A verify remark's problem is its item's note: shown once, under its item.
    expect(judged.split("Checked coverage intent.")).toHaveLength(2);
    expect(judged).toContain("\n     ✓  Human proof: f of 2 gives 4\n");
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
    const linesWithoutFile = { criterion: "bugs", harm: "breaks", reach: "normal", title: "Lines without a file", label: "bug", when: "A user runs it.", result: "It is lost.", observation: "", cost: "", proof: "Read in the code.", fix: "Place it.", locations: [{ path: null, line_start: 3, line_end: 3, side: "head", role: "problem", note: "Lost." }] };
    writeFileSync(resultFile, JSON.stringify({ summary: [{ criterion: "bugs", score: 5, summary: "One problem." }], findings: [linesWithoutFile], context: [] }));
    const partial = await lr("submit", "1", "a2");
    expect(partial.code).toBe(1);
    expect(partial.err).toMatch(/not valid: Some findings or verdicts cannot be read:\n- finding 1: location 1: it has no path/);

    writeFileSync(resultFile, JSON.stringify(fakeResult(prompt, ["bugs"])));
    // A score below 10 says what keeps it from 10.
    const silent = fakeResult(prompt, ["bugs"]);
    writeFileSync(resultFile, JSON.stringify({ ...silent, summary: silent.summary.map((s) => ({ ...s, summary: "" })) }));
    expect((await lr("submit", "1", "a2")).err).toContain("the bugs summary is empty, though bugs is below 10: say what keeps it from 10\n");
    // A bugs finding that is polish does not block: it is minor.
    const nit = { criterion: "bugs", harm: "polish", reach: "normal", title: "Name to sharpen", label: "naming", when: "", result: "", observation: "Vague.", cost: "", proof: "Read in the code.", fix: "Rename it.", locations: [{ path: "src/a.ts", line_start: 4, line_end: 4, side: "head", role: "problem", note: "The name." }] };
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
    // A security finding blocks, even on a rare case: every security finding does.
    const sec = fakeResult(readFileSync(prompts[1]!, "utf8"), ["security"]);
    const hole = { criterion: "security", harm: "breaks", reach: "rare", title: "Input reaches the shell", label: "bug", when: "A user runs it.", result: "Unquoted.", observation: "", cost: "", proof: "Read in the code.", fix: "Quote it.", locations: [{ path: "src/b.ts", line_start: 1, line_end: 1, side: "head", role: "problem", note: "The eval." }] };
    repo.write("a3.json", JSON.stringify({ ...sec, summary: [{ criterion: "security", summary: "One hole." }], findings: [hole] }));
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
    expect(shown.out).toContain("bugs 3 · security 6\n  bugs 3: Summary of bugs.\n  security 6: One hole.\n");
    // A minor remark shows no fix: fixing it is optional.
    expect(shown.out).toContain("5.   [No new bugs] Name to sharpen (src/a.ts:4) · new\n");
    expect(shown.out).not.toContain("→ Rename it.");
    expect(shown.out).toMatch(/To fix, blocking by their criterion's rule[^\n]*\n.*Wrong factor[\s\S]*Input reaches the shell[\s\S]*\nMinor, not blocking by their criterion's rule[^\n]*\n.*Name to sharpen/);
    expect(shown.out).toContain("4.   [No new bugs] Wrong factor (src/a.ts:4) · new\n        When: A user runs it.\n        Result: Doubles.\n        How we know: The factor is 2.\n        → Multiply by 3.\n");
    expect(shown.out).toMatch(/Page: .*loopreview[\\/]evals[\\/]1[\\/]index\.html\n {6}file:\/\/\//);
    const json = JSON.parse((await lr("show", "1", "--json")).out);
    // Verify's ✗ is kept as its score at 0: an item it checked does not hold.
    expect(json.scores).toEqual({ verify: 0, bugs: 3, security: 6 });
    // Remarks keep the number they were raised with: verify's first, as it handed in first.
    expect(json.remarks[0]).toMatchObject({ number: 1, criterion: "verify", item: "coverage:intent", state: "new" });
    expect(json.remarks[3]).toMatchObject({ number: 4, agent: "a2", criterion: "bugs", title: "Wrong factor", state: "new" });
    expect((await lr("show", "1", "--json", "--markdown")).code).toBe(1);
    const table = (await lr("show", "1", "--markdown")).out;
    expect(table.startsWith("| Id | Mark | Criterion | Title | State |\n|---|---|---|---|---|\n| [4](file:///")).toBe(true);
    expect(table).toMatch(/evals\/1\/findings\/4\.html\) \| 3 \| No new bugs \| `bug` Wrong factor \| new \|/);
    const md = (await lr("show", "1", "--pr")).out;
    expect(md).toBe("> Double f.\n\nCallers need twice the value.\n\n### Acceptance criteria\n\n- ✅ f of 2 gives 4\n");
    expect((await lr("show", "9")).code).toBe(1);
  }, 90_000);

  it("shows the assumptions, decisions, invariants and evidence runs of verify in lr show and in the pull request description", async () => {
    setUp();
    repo.write(
      "manifest.json",
      JSON.stringify({
        ...MANIFEST,
        invariants: [{ id: "three", what: "f of 3 still gives 6" }],
        assumptions: [
          { id: "small", what: "Callers pass small numbers" },
          { id: "typed", what: "Callers pass numbers only", source: "Every caller is typed" },
        ],
        decisions: [
          { id: "asked", what: "f rounds down", why: "The user asked for it.", departs: true },
          { id: "agreed", what: "f takes no string", why: "The requester agreed.", departs: true, agreed: "Fine, on the ticket" },
          { id: "inside", what: "f stays one line", why: "It is short." },
        ],
        evidence: [...MANIFEST.evidence, { id: "cold", proves: ["doubles"], how: "node -e f(2) --cold", expect: "It prints 4 cold" }, { id: "three", proves: ["three"], how: "node -e f(3)", expect: "It prints 6", shows: "What it prints" }],
      }),
    );
    expect((await lr("analyze", "--manifest", "manifest.json")).code).toBe(0);
    // Before verify has run anything, each item waits.
    expect((await lr("show", "1", "--pr")).out).toContain("### Acceptance criteria\n\n- ⏳ f of 2 gives 4\n\n### Invariants\n\n- ⏳ f of 3 still gives 6\n");
    const prompt = readFileSync(/Read (.+?) and do what it says\./.exec((await lr("brief", "1", "--agent", "claude=verify")).out)![1]!, "utf8");
    const result = fakeResult(prompt, ["verify"]);
    // The criterion's second evidence fails while its first passes; the invariant's is not run; the requester's agreement to "asked" cannot be checked.
    result.runs = result.runs.map((r) => (r.evidence === "cold" ? { ...r, result: "fail" } : r.evidence === "three" ? { ...r, result: "not_run" } : r));
    const low = (item: string) => !/^(decision:inside|decision:agreed|assumption:typed)$/.test(item);
    const context = result.context.filter((c) => c.item !== "decision:asked" && c.item !== "assumption:small").map((c) => (low(c.item) ? c : { ...c, ok: true, note: "" }));
    writeFileSync(/JSON object to (.+?), following/.exec(prompt)![1]!, JSON.stringify({ ...result, context, unconfirmed: ["decision:asked", "assumption:small"] }));
    expect((await lr("submit", "1", "a1")).code).toBe(0);
    const shown = (await lr("show", "1")).out;
    expect(shown).toContain("   ?    Departs: f rounds down (to confirm by the user: no evidence that they agreed)\n");
    expect(shown).toContain("   ?    Assumption: Callers pass small numbers (to confirm by the user: nothing backs it)\n");
    expect(shown).toContain("     ✓  Assumption: Callers pass numbers only\n");
    expect(shown).toContain("     ✓  Departs: f takes no string\n");
    expect(shown).toContain("     ✓  Decision: f stays one line\n");
    expect(shown).toContain("     ✗  Invariant: f of 3 still gives 6 [remark 3, new]\n");
    expect(shown).toContain("     ✗  Evidence expects: It prints 4 cold (failed) [remark 5, new]\n");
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
    repo.write("review/manifest.json", JSON.stringify({ ...MANIFEST, intent: { ...MANIFEST.intent, context: "No slower." }, evidence: [{ proves: ["doubles"], how: "node f.js 2", expect: "It prints 4", shows: "What it prints" }], files: [{ path: "log.txt" }] }));
    repo.write("review/log.txt", "log");
    expect((await lr("analyze", "--manifest", "review/manifest.json")).code).toBe(0);
    await lr("brief", "1", "--agent", "claude=verify");
    const evals = new Evals(repo.dir);
    review(evals, 1);
    await lr("brief", "1", "--agent", "claude=bugs");
    const [reviewer] = evals.brief(1, () => "");
    const prompt = readFileSync(reviewer!.prompt, "utf8");
    expect(prompt).not.toContain("- `context`:");
    const { prompts } = review(evals, 1);
    expect(prompts[0]).toContain("Context that cannot be checked in the branch:\n  No slower.");
    const r = await lr("show", "1");
    expect(r.out).toContain("     ✗  Evidence expects: It prints 4 (passed) [remark 3, new]");
    expect((await lr("analyze", "--manifest", "nope.json")).err).toContain("Cannot read the manifest");
  });

  it("offers one-pass tools only: no lr prepare, no loop option, and the help lists analyze, verify, review, split and submit", async () => {
    setUp();
    const help = (await lr("help")).out;
    for (const cmd of ["analyze", "verify", "review", "split", "submit"]) expect(help).toMatch(new RegExp(`^ {2}lr ${cmd} `, "m"));
    expect(help).not.toMatch(/lr prepare|--acceptance-loop|round/i);
    expect(help).toContain("Each command runs one pass and stops");
    const verifyHelp = (await lr("help", "verify")).out;
    expect(verifyHelp).toMatch(/ {6}checks that the acceptance criteria cover the request and judges the assumptions and the\n {6}decisions, each item ✓ or ✗, with no score;/);
    expect(verifyHelp).toMatch(/To align a branch, ask your agent to "align" it/);
    const prepare = await lr("prepare", "--manifest", "manifest.json");
    expect(prepare.code).toBe(2);
    expect(prepare.err).toContain("lr prepare was removed: lr analyze --manifest FILE records the analysis.");
    expect(prepare.err).toContain("lr install-skills");
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("analyze", "--manifest", "manifest.json", "--acceptance-loop")).err).toContain("Unknown option '--acceptance-loop'");
  });

  it("sends no one to lr prepare: no message, help, page or doc names it", () => {
    const shipped = ["README.md", "GLOSSARY.md", "skills/loopreview/SKILL.md", ...["src/cli", "src/core", "web"].flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".ts")).map((f) => `${d}/${f}`))];
    // main.ts names it once, in the message for the removed command.
    for (const file of shipped) expect(readFileSync(file, "utf8").replace("lr prepare was removed", ""), file).not.toMatch(/\blr prepare\b/);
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
