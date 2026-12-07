import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { findingsDir, fileLink, pointFile, writePage } from "../src/core/page.ts";
import { DEFAULT_CRITERIA, type Evaluation } from "../src/core/model.ts";
import { openPoints } from "../src/core/rounds.ts";
import { acceptanceRuns, verdicts } from "../src/core/scores.ts";
import { fakeResult, featureRepo, FIX_AT, MANIFEST, review, type FakeVerdict, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const agents = [{ runner: "claude" as const, criteria: ["bugs" as const] }];
/** The items Acceptance scores of the smallest manifest: each a point when it scores below 10. */
const ACCEPTANCE_ITEMS = ["coverage:intent", "acceptance_criterion:doubles", "evidence:doubles"];

/** A response as the owner writes it in the manifest. */
type Response = { finding: string | string[]; status: "fixed" | "other_fix" | "disputed"; text: string; locations?: unknown[] };
/** A fix of a point, with where it is in the new head (a point of the code needs it). */
const fix = (finding: string, text = "Fixed."): Response => ({ finding, status: "fixed", text, locations: [FIX_AT] });
/** A fix of Acceptance's items, which are about the request: no location. */
const acceptanceFixes = (text = "x"): Response[] => ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed", text }));

async function show(dir: string, id: number, ...flags: string[]): Promise<string> {
  let out = "";
  await main(["show", String(id), ...flags], { cwd: dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
  return out;
}

describe("rounds", () => {
  it("make the owner answer every point the previous round left, and the reviewers judge each answer", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const round = (responses: Response[] = [], declined: number[] = []) =>
      evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses, declined } });

    expect(() => round([fix("1.a1.1")])).toThrow(/first round of this branch/);
    const first = round();
    review(evals, first.id);
    const found = `${first.id}.a1.1`;

    // Round 2 is refused until every finding of round 1 has a response, and only those.
    expect(() => round()).toThrow(new RegExp(`no response to ${found.replace(/\./g, "\\.")} \\[bugs 2/10\\] Wrong factor \\(src/a\\.ts:4\\)`));
    expect(() => round([fix("9.a1.1")])).toThrow(/9\.a1\.1 is not a point evaluation #1 left open/);
    expect(() => round([fix(found)], [1])).toThrow(/Point 1 of evaluation #1 is no contestation the user may settle/);
    // A fix of the code says where it is, at lines the new head has.
    expect(() => round([{ finding: found, status: "fixed", text: "x" }])).toThrow(/responses\[0\]\.locations: is required for a fix/);
    expect(() => round([{ ...fix(found), locations: [{ ...FIX_AT, line_start: 90, line_end: 99 }] }])).toThrow(
      /the response to 1\.a1\.1, location 1: lines 90-99 of "src\/a\.ts" fall outside the file, which has 5 lines in the head/,
    );

    const second = round([{ finding: found, status: "disputed", text: "Doubling is the task.", locations: [{ ...FIX_AT, note: "The request." }] }]);
    expect(second.previous).toBe(first.id);
    expect(second.responses).toMatchObject([
      {
        finding: found,
        status: "disputed",
        reason: "finding",
        point: { title: "Wrong factor", locations: [{ path: "src/a.ts", lineStart: 4, side: "head", role: "problem", commit: first.headSha, lines: [{ t: "+", n: 4, text: "  return x * 2;" }] }] },
        locations: [{ path: "src/a.ts", lineStart: 1, role: "context", commit: second.headSha, lines: [{ t: "+", text: "export const a = 2;" }] }],
      },
    ]);

    // Its reviewer judges the response, with the code of both, and cannot hand in without a verdict.
    const [r] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    const prompt = readFileSync(r!.prompt, "utf8");
    expect(prompt).toContain("## Your open points");
    expect(prompt).toContain(`one entry per open point listed above (${found} → bugs)`);
    expect(prompt).toContain("## Your two tasks, in this order\n\n1. Check the owner's answer to each of your open points above");
    expect(prompt).toContain("2. Then, with the verdicts done, start over. Hunt for problems in the whole change");
    expect(prompt.indexOf("## Your open points")).toBeLessThan(prompt.indexOf("## Your two tasks"));
    expect(prompt).toContain("The owner disputes the problem:");
    expect(prompt).toContain("4 +   return x * 2;");
    expect(prompt).toContain("1 + export const a = 2;");
    const result = fakeResult(prompt, ["bugs"]);
    expect(() => evals.submit(second.id, "a1", JSON.stringify({ ...result, verdicts: [] }))).toThrow(/no verdict on the owner's responses 1\.a1\.1/);
    const twice = [...result.verdicts, { ...result.verdicts[0]!, verdict: "disagree" }];
    expect(() => evals.submit(second.id, "a1", JSON.stringify({ ...result, verdicts: twice }))).toThrow(/several verdicts on the owner's responses 1\.a1\.1/);
    evals.submit(second.id, "a1", JSON.stringify(result));
    expect(verdicts(evals.get(second.id)).get(found)).toMatchObject([{ agent: "a1", verdict: "agree" }]);

    // The reviewer agreed: the contestation is closed in this round, and the user may still refuse it.
    expect(evals.points(evals.get(second.id))!.map((p) => [p.number, p.id, p.status, p.previous])).toEqual([
      [1, `${second.id}.a1.1`, "new", null],
      [2, found, "contestation accepted", 1],
    ]);
    const out = await show(repo.dir, second.id);
    expect(out).toContain(`/10  1.   [No new bugs] Wrong factor (src/a.ts:4) · new · ${second.id}.a1.1`);
    expect(out).toContain(`\nClosed in this round:\n`);
    expect(out).toContain(`/10  2.   [No new bugs] Wrong factor (src/a.ts:4) · contestation accepted · ${found}`);
    expect(out).toContain("Contestations the user may settle when asking for the next round, by number: 2.");
    expect(out).toContain('The same reviewers, for a next round: --agent "claude=bugs"');

    // Round 3: the user refused point 2, so it must be fixed, not disputed again.
    const again = `${second.id}.a1.1`;
    expect(() => round([fix(again), { finding: found, status: "disputed", text: "Still the task." }], [2])).toThrow(
      /the user refused its contestation, so it must be fixed, not disputed again/,
    );
    expect(() => round([fix(again)], [2])).toThrow(/no response to 1\.a1\.1 .*: the user refused its contestation, fix it/);
    const third = round([fix(again, "f adds x to itself."), fix(found, "Fixed with the other one.")], [2]);
    expect(third.responses!.map((x) => [x.finding, x.reason])).toEqual([[again, "finding"], [found, "declined"]]);
    expect(third.settled).toEqual([]);

    // Its reviewer finds one fix insufficient, and says where it still fails: round 4 must answer that point again.
    const notFixed: FakeVerdict = (f) => (f === found ? "not_fixed" : "fixed");
    const [r3] = evals.brief(third.id, (a) => `lr submit ${third.id} ${a}`);
    const prompt3 = readFileSync(r3!.prompt, "utf8");
    expect(prompt3).toContain("Open because: the owner disputed it, and the user refused the contestation: it had to be fixed.");
    evals.submit(third.id, "a1", JSON.stringify(fakeResult(prompt3, ["bugs"], notFixed)));
    expect(evals.points(evals.get(third.id))!.map((p) => [p.number, p.id, p.status, p.previous])).toEqual([
      [1, `${third.id}.a1.1`, "new", null],
      [2, found, "not fixed", 2],
      [3, again, "fixed", 1],
    ]);
    const fourthFinding = `${third.id}.a1.1`;
    expect(() => round([fix(fourthFinding)])).toThrow(/no response to 1\.a1\.1 .*: the reviewers judged its fix insufficient/);

    // A contestation the reviewers agree with is closed: the later reviewers are told not to raise it again.
    const fourth = round([{ finding: fourthFinding, status: "disputed", text: "By design." }, fix(found, "Really fixed now.")]);
    review(evals, fourth.id);
    const fifth = round([fix(`${fourth.id}.a1.1`, "Done.")]);
    // A fresh start, when the user asks for one, answers nothing: the next round answers it.
    expect(() => evals.create({ base: "main", head: "feature", agents, createdBy: "me", fresh: true, manifest: { ...MANIFEST, responses: [fix(found)] } })).toThrow(/A fresh start answers no earlier round/);
    const fresh = evals.create({ base: "main", head: "feature", createdBy: "me", fresh: true, manifest: MANIFEST });
    expect(fresh).toMatchObject({ previous: null, responses: [], settled: [] });
    expect(fifth.settled).toMatchObject([{ evaluation: fourth.id, response: { point: { id: fourthFinding }, text: "By design." }, byUser: false }]);
    const [r5] = evals.brief(fifth.id, (a) => `lr submit ${fifth.id} ${a}`);
    expect(readFileSync(r5!.prompt, "utf8")).toContain("## Points closed for good\n\nThe owner disputed these, and the dispute was accepted: do not report them again.\n\n- [bugs] Wrong factor");
  });

  it("find the previous round however the base is spelled, skip an abandoned one, and start again after a fresh start", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const round = (base: string, responses: Response[] = [], fresh = false) =>
      evals.create({ base, head: "feature", agents, createdBy: "me", fresh, manifest: { ...MANIFEST, responses } });
    const first = round("main");
    review(evals, first.id);
    const dispute: Response[] = [{ finding: [`${first.id}.a1.1`], status: "disputed", text: "By design." }];

    // refs/heads/main is the same target as main: round 1 must be answered.
    expect(() => round("refs/heads/main")).toThrow(/no response to 1\.a1\.1 /);
    // A round whose reviewer never handed in is not the previous one: the next round answers the round before it.
    const abandoned = round("refs/heads/main", dispute);
    expect(abandoned.previous).toBe(first.id);
    const second = round("main", dispute);
    expect(second.previous).toBe(first.id);
    review(evals, second.id);
    const third = round("main", [fix(`${second.id}.a1.1`)]);
    expect(third.settled).toMatchObject([{ evaluation: second.id, response: { point: { id: `${first.id}.a1.1` } } }]);
    review(evals, third.id);

    // A fresh start answers nothing and keeps the points closed; its reviewers do not get the rounds before it.
    const fresh = round("main", [], true);
    expect(fresh).toMatchObject({ previous: null, responses: [], fresh: true, settled: third.settled });
    const { prompts } = review(evals, fresh.id);
    expect(prompts[0]).toContain("## Points closed for good");
    // The round after it answers the fresh start, and its reviewers get it alone as history.
    expect(() => round("main", [fix(`${third.id}.a1.1`)])).toThrow(`no response to ${fresh.id}.a1.1 `);
    const next = round("main", [fix(`${fresh.id}.a1.1`)]);
    expect(next.previous).toBe(fresh.id);
    expect(next.responses!.map((r) => r.point.evaluation)).toEqual([fresh.id]);
  });

  it("let a dispute go on until the reviewers agree or the user settles it by number, Acceptance's points included", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const both = [{ runner: "claude" as const, criteria: ["acceptance"] }, ...agents];
    const round = (responses: Response[], declined: number[] = [], accepted: number[] = []) =>
      evals.create({ base: "main", head: "feature", agents: both, createdBy: "me", manifest: { ...MANIFEST, responses, declined, accepted } });
    const first = round([]);
    review(evals, first.id);
    const found = `${first.id}.a2.1`;

    // Acceptance's items below 10 are points to answer, by their item, with no location.
    expect(() => round([fix(found)])).toThrow(/no response to coverage:intent \[acceptance 6\/10\] The acceptance criteria cover the intent \(the request\)/);
    const answers = (text: string): Response[] => [
      { finding: found, status: "disputed", text },
      { finding: "coverage:intent", status: "other_fix", text: "A test shows it, not a page." },
      { finding: "acceptance_criterion:doubles", status: "fixed", text: "It shows now." },
      { finding: "evidence:doubles", status: "disputed", text: "It shows the request." },
    ];
    const second = round(answers("Doubling is the task."));
    expect(second.responses!.map((r) => [r.finding, r.status])).toEqual([["coverage:intent", "other_fix"], ["acceptance_criterion:doubles", "fixed"], ["evidence:doubles", "disputed"], [found, "disputed"]]);

    // Acceptance judges the answers to its points, the reviewer those to its own; both disagree.
    const { prompts } = review(evals, second.id, (_, d) => (d ? "disagree" : "not_fixed"));
    expect(prompts[0]).toContain("- `verdicts`: one entry per open point listed above (coverage:intent → acceptance, acceptance_criterion:doubles → acceptance, evidence:doubles → acceptance).");
    expect(prompts[0]).toContain("The owner agrees with the problem but not with the proposed fix, and fixed it another way:");
    expect(prompts[1]).toContain(`listed above (${found} → bugs)`);
    expect(prompts[0]).not.toContain(found);
    expect(prompts[1]).not.toContain("coverage:intent [acceptance");
    expect(prompts[1]).not.toContain("A test shows it, not a page.");
    // The contestations are the points answered by a dispute or another fix: the user settles them by number.
    // Acceptance's points come first: they keep their numbers when the reviewers' join the round.
    expect(evals.points(evals.get(second.id))!.map((p) => [p.number, p.id, p.status])).toEqual([
      [1, "coverage:intent", "contested, reviewer disagrees"],
      [2, "acceptance_criterion:doubles", "not fixed"],
      [3, "evidence:doubles", "contested, reviewer disagrees"],
      [4, `${second.id}.a2.1`, "new"],
      [5, found, "contested, reviewer disagrees"],
    ]);
    const shown = await show(repo.dir, second.id);
    expect(shown).toContain("by number: 1, 3, 5.");
    // The summary counts the reviewers' contestations; Acceptance's are on its own lines.
    expect(shown).toMatch(/Review: 2 to fix · 0 minor · 1 contested\n/);
    // A point to fix shows what the reviewers still say of the owner's answer.
    expect(shown).toContain(`· contested, reviewer disagrees · ${found}\n        Judged point 1.\n`);

    // A disagreement is not closed: the owner answers it again, and sees what the reviewer answered.
    expect(() => round([fix(`${second.id}.a2.1`), ...acceptanceFixes()])).toThrow(/no response to 1\.a2\.1 .*: the reviewers did not agree with your dispute, answer their reason or fix it/);
    expect(() => round([fix(`${second.id}.a2.1`), ...answers("x")], [2])).toThrow(/Point 2 of evaluation #2 is no contestation the user may settle \(its contestations: 1, 3, 5\)/);
    const third = round([fix(`${second.id}.a2.1`), ...answers("The request says double.")]);
    expect(third.responses!.find((r) => r.finding === found)).toMatchObject({ reason: "disagreed", objection: "Judged point 1." });
    expect(third.settled).toEqual([]);
    // On the same commit, the evidence that passed and did not change is not run again.
    expect(third.carried).toMatchObject([{ evidence: "doubles", result: "pass" }]);
    const [a3, r3] = evals.brief(third.id, (a) => `lr submit ${third.id} ${a}`);
    const acceptance3 = readFileSync(a3!.prompt, "utf8");
    expect(acceptance3).toContain(
      "## Evidence already run on this commit\n\nThey passed in the previous round, on this same commit, and have not changed since. Do not run them again: score them from this run.\n\n- evidence:doubles: passed\n  Output: Ran doubles.",
    );
    expect(acceptance3).toContain("- `runs`: one entry per evidence item (none):");
    expect(readFileSync(r3!.prompt, "utf8")).toContain("Open because: the owner disputed it, and the reviewers did not agree.\n  What the reviewers answered last:\n  Judged point 1.");

    // The user settles it: accepted, it is closed for good, whatever the reviewers said.
    review(evals, third.id, (_, d) => (d ? "disagree" : "fixed"));
    const third3 = evals.points(evals.get(third.id))!;
    expect(third3.map((p) => [p.number, p.id, p.status])).toEqual([
      [1, "coverage:intent", "contested, reviewer agrees"],
      [2, "acceptance_criterion:doubles", "not fixed"],
      [3, "evidence:doubles", "contested, reviewer disagrees"],
      [4, `${third.id}.a2.1`, "new"],
      [5, found, "contested, reviewer disagrees"],
      [6, `${second.id}.a2.1`, "fixed"],
    ]);
    const fourth = round([fix(`${third.id}.a2.1`), ...acceptanceFixes()], [], [5]);
    expect(fourth.settled).toMatchObject([{ evaluation: third.id, response: { point: { id: found } }, byUser: true }]);
    const [acceptancePrompt, bugsPrompt] = evals.brief(fourth.id, (a) => `lr submit ${fourth.id} ${a}`).map((b) => readFileSync(b.prompt, "utf8"));
    expect(bugsPrompt).toContain("## Points closed for good");
    expect(bugsPrompt).toContain("- [bugs] Wrong factor (src/a.ts:4");
    expect(acceptancePrompt).not.toContain("## Points closed for good");
    expect(() => round([], [], [9])).toThrow(/Point 9 of evaluation #3 is no contestation/);
    // Accepted by the user, a contestation of Acceptance's point needs no answer in the next round either.
    const fixes: Response[] = [fix(`${third.id}.a2.1`), { finding: "acceptance_criterion:doubles", status: "fixed", text: "x" }];
    expect(() => round(fixes, [], [1, 3, 5])).not.toThrow();
  });

  it("list the points the user accepted among those closed in the round, and write a page for each point", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const round = (responses: Response[], accepted: number[] = []) =>
      evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses, accepted } });
    const first = round([]);
    review(evals, first.id);
    const found = `${first.id}.a1.1`;
    const second = round([{ finding: found, status: "other_fix", text: "Tripled instead.", locations: [FIX_AT] }]);
    review(evals, second.id, () => "not_fixed");
    const third = round([fix(`${second.id}.a1.1`)], [2]);
    review(evals, third.id);
    expect(evals.points(evals.get(third.id))!.map((p) => [p.number, p.id, p.status, p.open, p.previous])).toEqual([
      [1, `${third.id}.a1.1`, "new", true, null],
      [2, `${second.id}.a1.1`, "fixed", false, 1],
      [3, found, "accepted by the user", false, 2],
    ]);

    // Each point has its page, next to the evaluation's: its code, and for an earlier point the answer and the verdicts.
    const page = writePage(evals, third.id, { js: "", css: "" });
    expect(readdirSync(findingsDir(page)).sort()).toEqual(["1.html", "2.html", "3.html"]);
    const p1 = readFileSync(pointFile(page, 1), "utf8");
    expect(p1).toContain("Wrong factor");
    expect(p1).toContain("src/a.ts:4");
    expect(p1).toContain("return x * 2;");
    expect(p1).toContain('href="../index.html"');
    expect(p1).toContain('href="2.html"');
    expect(p1).not.toContain('href="0.html"');
    const p2 = readFileSync(pointFile(page, 2), "utf8");
    expect(p2).toContain("Point 1 in the previous round");
    expect(p2).toContain("Before: where the point was");
    expect(p2).toContain("After: the code the owner points at");
    expect(p2).toContain("fix confirmed");
    const p3 = readFileSync(pointFile(page, 3), "utf8");
    expect(p3).toContain("accepted by the user");
    expect(p3).toContain("The user accepted the owner's answer.");
    expect(p3).not.toContain('href="4.html"');

    // lr show --markdown: the points as a table, each number a link to its page.
    const md = await show(repo.dir, third.id, "--markdown");
    expect(md).toBe(
      "| Id | Score | Criterion | Title | Status |\n|---|---|---|---|---|\n" +
        `| [1](${fileLink(pointFile(page, 1))}) | 2 | No new bugs | Wrong factor | new |\n` +
        `| [2](${fileLink(pointFile(page, 2))}) | 2 | No new bugs | Wrong factor | fixed |\n` +
        `| [3](${fileLink(pointFile(page, 3))}) | 2 | No new bugs | Wrong factor | accepted by the user |\n`,
    );

    // A round with fewer points leaves no page of a point it no longer has.
    writeFileSync(join(findingsDir(page), "9.html"), "stale");
    writePage(evals, third.id, { js: "", css: "" });
    expect(readdirSync(findingsDir(page)).sort()).toEqual(["1.html", "2.html", "3.html"]);
  });

  it("print as a pull request description what its reader needs, and nothing about the evaluation", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const both = [{ runner: "claude" as const, criteria: ["acceptance"] }, ...agents];
    const manifest = {
      ...MANIFEST,
      intent: { request: "Double f.\nKeep it fast.", link: "https://tracker.example/ABC-1", why: "Callers need twice the value." },
      decisions: [
        { what: "Zero stays zero", why: "Callers pass zero.", agreed: "The requester, on the ticket.", departs: true },
        { what: "f stays a plain function", why: "Its callers do not change." },
      ],
    };
    const first = evals.create({ base: "main", head: "feature", agents: both, createdBy: "me", manifest });
    for (const r of evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`)) {
      const criteria = evals.get(first.id).agents.find((a) => a.id === r.agent)!.criteria;
      const result = fakeResult(readFileSync(r.prompt, "utf8"), criteria);
      mkdirSync(join(r.checkout, ".lr-runs"), { recursive: true });
      writeFileSync(join(r.checkout, ".lr-runs", "f.png"), "png");
      evals.submit(first.id, r.agent, JSON.stringify({ ...result, runs: result.runs.map((run) => ({ ...run, media: [".lr-runs/f.png"] })) }));
    }
    const second = evals.create({
      base: "main", head: "feature", agents: both, createdBy: "me",
      manifest: { ...manifest, responses: [
        fix(`${first.id}.a2.1`, "Commit abc1234."),
        ...ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "Done." })),
        { finding: "decision:d1", status: "fixed" as const, text: "Asked the requester." },
        { finding: "decision:d2", status: "fixed" as const, text: "Explained." },
      ] },
    });
    review(evals, second.id);
    const md = await show(repo.dir, second.id, "--pr");
    expect(md).toBe(
      "> Double f.\n> Keep it fast.\n>\n> https://tracker.example/ABC-1\n\nCallers need twice the value.\n\n" +
        "### Where the change departs from the request\n\n- **Zero stays zero**: Callers pass zero.\n  Agreed: The requester, on the ticket.\n\n" +
        "### Acceptance criteria\n\n- ✅ f of 2 gives 4\n\n" +
        `### Screenshots\n\n- It prints 4: ${evals.file(second.id, acceptanceRuns(evals.get(second.id)).get("doubles")!.media[0]!)}\n`,
    );
  });

  it("let the manifest hold as many responses as there are points", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    const [r] = evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`);
    const many = { ...fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"]) };
    many.findings = Array.from({ length: 35 }, (_, i) => ({ ...many.findings[0]!, title: `F${i}` }));
    evals.submit(first.id, "a1", JSON.stringify(many));
    const responses = many.findings.map((_, i) => fix(`${first.id}.a1.${i + 1}`));
    repo.write("m.json", JSON.stringify({ ...MANIFEST, responses }));
    let out = "";
    const code = await main(["prepare", "--manifest", "m.json"], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    expect(out).toContain("It answers evaluation #1.");
    expect(out).toContain("this round runs its reviewers without Acceptance: the reviewers of the last round that had them, as they were (lr show 1");
    expect(out).toContain("When the series of rounds ends (nothing blocks, the rounds asked for are done, or you stop), run Acceptance once on its last round");
    expect(out).not.toContain("ask for each criterion");
    expect(code).toBe(0);
    writeFileSync(`${repo.dir}/m.json`, JSON.stringify({ ...MANIFEST, responses: [...responses, responses[0]] }));
    expect(await main(["prepare", "--manifest", "m.json"], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } })).toBe(1);
    expect(out).toContain('"1.a1.1" is answered twice');
  });
  it("ask for each criterion again when the previous round ran only Acceptance", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["acceptance"] }], createdBy: "me", manifest: MANIFEST });
    const [r] = evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`);
    evals.submit(first.id, "a1", JSON.stringify(fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"])));
    const responses = ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "Fixed." }));
    repo.write("m.json", JSON.stringify({ ...MANIFEST, responses }));
    let out = "";
    const code = await main(["prepare", "--manifest", "m.json"], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    expect(out).toContain("It answers evaluation #1.");
    expect(out).toContain("ask for each criterion whether to evaluate it");
    expect(out).not.toContain("without Acceptance");
    expect(code).toBe(0);
  });
  it("reuse the reviewers of the last round that had a detailed review, past an Acceptance-only round", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    const [r] = evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"]);
    evals.submit(first.id, "a1", JSON.stringify(result));
    const responses = result.findings.map((_, i) => fix(`${first.id}.a1.${i + 1}`));
    const second = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["acceptance"] }], acceptanceLoop: true, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const [r2] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    evals.submit(second.id, "a1", JSON.stringify(fakeResult(readFileSync(r2!.prompt, "utf8"), ["acceptance"])));
    const answers = ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "Fixed." }));
    const prepare = async (responses: Response[]) => {
      repo.write("m.json", JSON.stringify({ ...MANIFEST, responses }));
      let out = "";
      await main(["prepare", "--manifest", "m.json"], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
      return out;
    };
    // Round 2 is one of Acceptance's own loop, so no reviewer ran: the fix given there is still to be judged, and answered again.
    expect(evals.points(evals.get(second.id))!.find((p) => p.id === `${first.id}.a1.1`)).toMatchObject({ status: "fixed, not checked", open: true });
    expect(await show(repo.dir, second.id)).toContain(`Waiting for a reviewer's verdict (answer each one again in the next round):\n  `);
    expect(await prepare(answers)).toContain(`no response to ${first.id}.a1.1 [bugs 2/10] Wrong factor (src/a.ts:4): it was answered in a round no reviewer ran in, such as one of Acceptance's own loop, so give your response again`);
    const out = await prepare([...answers, ...responses]);
    expect(evals.list()[0]!.responses).toContainEqual(expect.objectContaining({ finding: `${first.id}.a1.1`, reason: "unjudged" }));
    expect(out).toContain("It answers evaluation #2.");
    expect(out).toContain("reviewers of the last round that had them, as they were (lr show 1");
  });
  it("close a fix whose criterion the next round no longer has, as before", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    review(evals, first.id);
    const found = `${first.id}.a1.1`;
    // The user drops No new bugs: round 2 runs another reviewer, and the fix it was given closes the point.
    const second = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["regressions"] }], createdBy: "me", manifest: { ...MANIFEST, responses: [fix(found)] } });
    review(evals, second.id);
    const done = evals.get(second.id);
    expect(openPoints(done).map((o) => o.point.id)).not.toContain(found);
    expect(evals.points(done)!.find((p) => p.id === found)).toMatchObject({ status: "fixed", open: false });
  });
  it("keep open a fix given in a round that ran Acceptance alone, even without --acceptance-loop", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    review(evals, first.id);
    const found = `${first.id}.a1.1`;
    // The owner forgot --acceptance-loop, and ran only Acceptance: nobody judged the fix.
    const second = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["acceptance"] }], createdBy: "me", manifest: { ...MANIFEST, responses: [fix(found)] } });
    review(evals, second.id);
    const done = evals.get(second.id);
    expect(openPoints(done)).toContainEqual(expect.objectContaining({ point: expect.objectContaining({ id: found }), reason: "unjudged" }));
    expect(evals.points(done)!.find((p) => p.id === found)).toMatchObject({ status: "fixed, not checked", open: true });
  });
  it("keep a refused contestation refused past a round of Acceptance's own loop", () => {
    const point = { id: "3.a1.1", evaluation: 3, criterion: "bugs", score: 2, title: "Wrong factor", detail: "", fix: "", locations: [] };
    const acceptance = { id: "a1", runner: "claude", model: null, criteria: ["acceptance"], status: "done", result: { summary: [], findings: [], context: [], verdicts: [] } };
    const loop = { id: 5, criteria: DEFAULT_CRITERIA, agents: [acceptance], acceptanceLoop: true, responses: [{ finding: point.id, status: "fixed", text: "Fixed.", point, reason: "declined", locations: [] }] } as unknown as Evaluation;
    const [open] = openPoints(loop);
    expect(open).toMatchObject({ point: { id: point.id }, reason: "declined" });
  });
  it("keep Acceptance's checkout for all the rounds of a branch, with what it installed", () => {
    repo = featureRepo();
    repo.write(".gitignore", "deps/\n");
    repo.commit("Ignore the dependencies");
    const evals = new Evals(repo.dir);
    const only = [{ runner: "claude" as const, criteria: ["acceptance"] }];
    const round = (responses: Response[] = [], fresh = false) =>
      evals.create({ base: "main", head: "feature", agents: only, createdBy: "me", manifest: { ...MANIFEST, responses }, fresh });
    const first = round();
    const [r1] = evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`);
    expect(r1!.checkout.endsWith(`${first.id}-acceptance`)).toBe(true);
    mkdirSync(join(r1!.checkout, "deps"));
    writeFileSync(join(r1!.checkout, "deps", "kept.txt"), "installed");
    mkdirSync(join(r1!.checkout, ".lr-runs"));
    writeFileSync(join(r1!.checkout, ".lr-runs", "old.png"), "png");
    evals.submit(first.id, "a1", JSON.stringify(fakeResult(readFileSync(r1!.prompt, "utf8"), ["acceptance"])));
    evals.sweep();
    expect(existsSync(r1!.checkout)).toBe(true);

    // The next round, at a new commit: the same checkout moves to it, keeping what git ignores.
    repo.write("src/a.ts", "export const a = 3;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
    repo.commit("Fix");
    const second = round(ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "x" })));
    const [r2] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    expect(r2).toMatchObject({ checkout: r1!.checkout, reusedFrom: first.headSha });
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: r2!.checkout, encoding: "utf8" }).trim()).toBe(second.headSha);
    expect(readFileSync(join(r2!.checkout, "deps", "kept.txt"), "utf8")).toBe("installed");
    expect(existsSync(join(r2!.checkout, ".lr-runs"))).toBe(false);
    expect(readFileSync(r2!.prompt, "utf8")).toContain("An earlier reviewer of this branch used your checkout");

    // A fresh start starts new rounds: the old checkout goes.
    evals.submit(second.id, "a1", JSON.stringify(fakeResult(readFileSync(r2!.prompt, "utf8"), ["acceptance"])));
    round([], true);
    evals.sweep();
    expect(existsSync(r1!.checkout)).toBe(false);
  });
  it("keep each reviewer slot's checkout for all the rounds of a branch, cleaned of what the previous reviewer changed", () => {
    repo = featureRepo();
    repo.write(".gitignore", "deps/\n");
    repo.commit("Ignore the dependencies");
    const evals = new Evals(repo.dir);
    const two = [{ runner: "claude" as const, criteria: ["bugs"] }, { runner: "claude" as const, criteria: ["tests"] }];
    const round = (responses: Response[] = [], fresh = false, agents = two) =>
      evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses }, fresh });
    const brief = (id: number) => evals.brief(id, (a) => `lr submit ${id} ${a}`);
    const submitAll = (id: number, ready: { agent: string; prompt: string }[]) => {
      const e = evals.get(id);
      for (const r of ready) evals.submit(id, r.agent, JSON.stringify(fakeResult(readFileSync(r.prompt, "utf8"), e.agents.find((a) => a.id === r.agent)!.criteria)));
    };
    const answers = (id: number) => openPoints(evals.get(id)).map((p) => fix(p.point.id));

    const first = round();
    const [r1, r2] = brief(first.id);
    submitAll(first.id, [r1!, r2!]);
    expect([r1!.checkout, r2!.checkout].map((c) => basename(c))).toEqual([`${first.id}-r1`, `${first.id}-r2`]);
    // The bugs reviewer installed, changed a tracked file and left a file of its own.
    mkdirSync(join(r1!.checkout, "deps"));
    writeFileSync(join(r1!.checkout, "deps", "kept.txt"), "installed");
    writeFileSync(join(r1!.checkout, "src", "a.ts"), "broken\n");
    writeFileSync(join(r1!.checkout, "probe.ts"), "probe\n");
    evals.sweep();
    expect(existsSync(r1!.checkout)).toBe(true);

    // The next round, on the same commit, with one reviewer more: the slot's checkout comes back
    // clean, with what git ignores, and the new slot gets a new checkout.
    const second = round(answers(first.id), false, [...two, { runner: "claude" as const, criteria: ["quality"] }]);
    const ready2 = brief(second.id);
    const bugs2 = ready2[0]!;
    expect(bugs2).toMatchObject({ checkout: r1!.checkout, reusedFrom: first.headSha });
    expect(ready2[1]).toMatchObject({ checkout: r2!.checkout, reusedFrom: first.headSha });
    expect(basename(ready2[2]!.checkout)).toBe(`${first.id}-r3`);
    expect(ready2[2]!.reusedFrom).toBeUndefined();
    expect(readFileSync(ready2[2]!.prompt, "utf8")).not.toContain("An earlier reviewer of this branch used your checkout");
    expect(readFileSync(join(r1!.checkout, "deps", "kept.txt"), "utf8")).toBe("installed");
    expect(readFileSync(join(r1!.checkout, "src", "a.ts"), "utf8")).not.toBe("broken\n");
    expect(existsSync(join(r1!.checkout, "probe.ts"))).toBe(false);
    expect(readFileSync(bugs2.prompt, "utf8")).toContain(`Your own checkout of the head of the change is ${r1!.checkout}`);
    expect(readFileSync(bugs2.prompt, "utf8")).toContain("An earlier reviewer of this branch used your checkout");
    // Briefed again before it hands in, the same reviewer keeps what it did.
    writeFileSync(join(r1!.checkout, "probe.ts"), "probe\n");
    expect(brief(second.id).find((r) => r.agent === bugs2.agent)).toMatchObject({ checkout: r1!.checkout, reusedFrom: first.headSha });
    expect(existsSync(join(r1!.checkout, "probe.ts"))).toBe(true);
    submitAll(second.id, ready2);

    // At a new commit, the checkout moves to it.
    repo.write("src/a.ts", "export const a = 3;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
    repo.commit("Fix");
    const third = round(answers(second.id));
    const ready3 = brief(third.id);
    expect(ready3.filter((r) => r.checkout === r1!.checkout || r.checkout === r2!.checkout)).toHaveLength(2);
    expect(execFileSync("git", ["rev-parse", "HEAD"], { cwd: r1!.checkout, encoding: "utf8" }).trim()).toBe(third.headSha);
    expect(existsSync(join(r1!.checkout, "probe.ts"))).toBe(false);
    expect(readFileSync(join(r1!.checkout, "deps", "kept.txt"), "utf8")).toBe("installed");
    submitAll(third.id, ready3);

    // A fresh start gets new checkouts, and the old ones go.
    const fresh = round([], true);
    evals.sweep();
    expect(existsSync(r1!.checkout)).toBe(false);
    expect(existsSync(r2!.checkout)).toBe(false);
    const ready4 = brief(fresh.id);
    expect(ready4.every((r) => !r.reusedFrom && r.checkout.includes(`${fresh.id}-`))).toBe(true);
  });

  it("keep a reviewer's checkout while it works, and refuse one moved away or taken by a later round", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const two = [{ runner: "claude" as const, criteria: ["bugs"] }, { runner: "claude" as const, criteria: ["tests"] }];
    const round = (responses: Response[] = [], agents = two) => evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const brief = (id: number) => evals.brief(id, (a) => `lr submit ${id} ${a}`);
    const submit = (id: number, r: { agent: string; prompt: string }) =>
      evals.submit(id, r.agent, JSON.stringify(fakeResult(readFileSync(r.prompt, "utf8"), evals.get(id).agents.find((a) => a.id === r.agent)!.criteria)));
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

    // Briefed again in the first round, before it hands in: it keeps its work, and is not told of an earlier reviewer.
    const first = round();
    const [b1, t1] = brief(first.id);
    writeFileSync(join(b1!.checkout, "probe.ts"), "probe\n");
    const again = brief(first.id);
    expect(existsSync(join(b1!.checkout, "probe.ts"))).toBe(true);
    expect(again[0]!.reusedFrom).toBeUndefined();
    expect(readFileSync(again[0]!.prompt, "utf8")).not.toContain("An earlier reviewer of this branch used your checkout");
    // Moved to another commit by its reviewer, it is refused rather than briefed on the wrong code.
    git(b1!.checkout, "checkout", "-q", "--detach", "HEAD~1");
    expect(() => brief(first.id)).toThrow(/is not a detached checkout of the expected commit/);
    git(b1!.checkout, "checkout", "-q", "--detach", first.headSha);
    submit(first.id, b1!);
    submit(first.id, t1!);

    // The next round: a checkout its reviewer left on a branch is detached and moved; the prompt names its old commit.
    git(b1!.checkout, "checkout", "-q", "-b", "leftover");
    repo.write("src/a.ts", "export const a = 3;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
    repo.commit("Fix");
    const answers = (id: number) => openPoints(evals.get(id)).map((p) => fix(p.point.id));
    const second = round(answers(first.id));
    const [b2, t2] = brief(second.id);
    expect(b2).toMatchObject({ checkout: b1!.checkout, reusedFrom: first.headSha });
    expect(git(b1!.checkout, "rev-parse", "HEAD")).toBe(second.headSha);
    expect(git(b1!.checkout, "branch", "--show-current")).toBe("");
    expect(readFileSync(b2!.prompt, "utf8")).toContain(`An earlier reviewer of this branch used your checkout, at ${first.headSha.slice(0, 10)}`);
    expect(readFileSync(b2!.prompt, "utf8")).toContain(`--stat ${first.headSha.slice(0, 10)} HEAD`);

    // A move git cannot make stops lr brief: the reviewer would read the old commit.
    submit(second.id, b2!);
    submit(second.id, t2!);
    const lock = join(git(b1!.checkout, "rev-parse", "--absolute-git-dir"), "index.lock");
    writeFileSync(lock, "");
    repo.write("src/a.ts", "export const a = 4;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
    repo.commit("Fix again");
    const third = round(answers(second.id));
    expect(() => brief(third.id)).toThrow(/Could not clean the reviewer checkout at .*index\.lock/s);
    rmSync(lock);

    // A reviewer whose round was left for a later one cannot hand in from the checkout the later round took.
    const [b3] = brief(third.id);
    repo.write("src/a.ts", "export const a = 6;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
    repo.commit("Fix once more");
    const fourth = round(answers(second.id), [two[0]!]);
    brief(fourth.id);
    expect(() => submit(third.id, b3!)).toThrow(new RegExp(`Your checkout went to reviewer a1 of evaluation #${fourth.id}, a later round`));
    // Nor can lr brief give it back to that reviewer, while the later round works there.
    writeFileSync(join(b1!.checkout, "probe.ts"), "probe\n");
    expect(() => brief(third.id)).toThrow(new RegExp(`went to evaluation #${fourth.id}, a later round: brief that one instead`));
    expect(existsSync(join(b1!.checkout, "probe.ts"))).toBe(true);
    rmSync(join(b1!.checkout, "probe.ts"));

    // A branch deleted while its reviewers work: the checkout of one still at work stays, at the same
    // place, until it hands in; the one a round left for a later one goes.
    git(repo.dir, "checkout", "-q", "main");
    git(repo.dir, "branch", "-D", "feature");
    evals.sweep();
    expect(existsSync(b1!.checkout)).toBe(true);
    expect(existsSync(t1!.checkout)).toBe(false);
    const [b4] = brief(fourth.id);
    expect(b4!.checkout).toBe(b1!.checkout);
    submit(fourth.id, b4!);
    evals.sweep();
    expect(existsSync(b1!.checkout)).toBe(false);
    expect(existsSync(t1!.checkout)).toBe(false);
  });

  it("number the reviewer slots apart from Acceptance, and keep a detached review's checkouts from another's", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["acceptance"] }], createdBy: "me", manifest: MANIFEST });
    review(evals, e.id);
    evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }, { runner: "claude", criteria: ["tests"] }]);
    const ready = evals.brief(e.id, (a) => `lr submit ${e.id} ${a}`);
    expect(ready.map((r) => [r.agent, basename(r.checkout)])).toEqual([["a2", `${e.id}-r1`], ["a3", `${e.id}-r2`]]);

    // Two reviews of a detached HEAD, on different commits, are unrelated: the second leaves the first's reviewer at work.
    repo.git("checkout", "-q", "--detach", "feature");
    const one = evals.create({ base: "main", head: "HEAD", agents: [{ runner: "claude" as const, criteria: ["bugs"] }], createdBy: "me", manifest: MANIFEST });
    const [r1] = evals.brief(one.id, (a) => `lr submit ${one.id} ${a}`);
    repo.write("src/a.ts", "export const a = 5;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
    repo.commit("Other work");
    const other = evals.create({ base: "main", head: "HEAD", agents: [{ runner: "claude" as const, criteria: ["bugs"] }], createdBy: "me", manifest: MANIFEST });
    expect(other.headSha).not.toBe(one.headSha);
    evals.sweep();
    expect(existsSync(r1!.checkout)).toBe(true);
  });

  it("run evidence again when a file it needs changed, even on the same commit", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const dir = mkdtempSync(join(tmpdir(), "lr-files-"));
    writeFileSync(join(dir, "run.sh"), "echo 4");
    const only = [{ runner: "claude" as const, criteria: ["acceptance"] }];
    let file = "run.sh";
    const answers: Response[] = ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed", text: "x" }));
    const round = (responses: Response[] = []) =>
      evals.create({ base: "main", head: "feature", agents: only, createdBy: "me", manifest: { ...MANIFEST, evidence: [{ ...MANIFEST.evidence[0]!, files: [file] }], responses }, manifestDir: dir });
    review(evals, round().id);
    const second = round(answers);
    expect(second.carried).toMatchObject([{ evidence: "doubles" }]);
    review(evals, second.id);
    // Renamed, with the same content: run again.
    writeFileSync(join(dir, "run.ps1"), "echo 4");
    file = "run.ps1";
    const third = round(answers).id;
    expect(evals.get(third).carried).toBeUndefined();
    review(evals, third);
    // Changed content: run again.
    writeFileSync(join(dir, "run.ps1"), "echo 5");
    expect(round(answers).carried).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  it("run evidence again when the criteria it proves change", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const only = [{ runner: "claude" as const, criteria: ["acceptance"] }];
    const items = ["coverage:intent", "acceptance_criterion:doubles", "acceptance_criterion:eight", "evidence:doubles", "evidence:eight"];
    const answers: Response[] = items.map((finding) => ({ finding, status: "fixed", text: "x" }));
    const round = (proves: string[], responses: Response[] = [], doubles = "f of 2 gives 4") =>
      evals.create({
        base: "main", head: "feature", agents: only, createdBy: "me",
        manifest: {
          ...MANIFEST,
          acceptance_criteria: [{ id: "doubles", what: doubles }, { id: "eight", what: "f of 4 gives 8" }],
          evidence: [{ ...MANIFEST.evidence[0]!, proves }, { id: "eight", proves: ["eight"], how: "node -e f(4)", expect: "It prints 8" }],
          responses,
        },
      });
    review(evals, round(["doubles"]).id);
    // Same steps, but it now proves one more criterion: only the evidence that did not change is carried.
    const second = round(["doubles", "eight"], answers);
    expect(second.carried).toMatchObject([{ evidence: "eight" }]);
    review(evals, second.id);
    // Same evidence, but the criterion it proves now says something else: its run shows the old claim, so it runs again.
    const reworded = round(["doubles", "eight"], answers, "f of 2 gives 4 and f of 3 gives 6");
    expect(reworded.carried).toMatchObject([{ evidence: "eight" }]);
  });
});
