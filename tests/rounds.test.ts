import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { Evals } from "../src/core/evals.ts";
import { readPageData } from "../src/core/page.ts";
import type { Evaluation, ManifestResponse } from "../src/core/model.ts";
import { fixedPoints, openPoints } from "../src/core/rounds.ts";
import { acceptanceRuns, reviewPoints, verdicts } from "../src/core/scores.ts";
import { fakeResult, featureRepo, MANIFEST, review, type FakeVerdict, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const agents = [{ runner: "claude" as const, criteria: ["bugs" as const] }];
/** The items Acceptance scores of the smallest manifest: each a point when it scores below 10. */
const ACCEPTANCE_ITEMS = ["coverage:intent", "acceptance_criterion:doubles", "evidence:doubles"];

describe("rounds", () => {
  it("make the owner answer every point the previous round left, and the reviewers judge each answer", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const round = (responses: ManifestResponse[] = [], declined: string[] = []) =>
      evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses, declined } });

    expect(() => round([{ finding: "1.a1.1", status: "fixed", text: "x" }])).toThrow(/first round of this branch/);
    const first = round();
    review(evals, first.id);
    const found = `${first.id}.a1.1`;

    // Round 2 is refused until every finding of round 1 has a response, and only those.
    expect(() => round()).toThrow(new RegExp(`no response to ${found.replace(/\./g, "\\.")} \\[bugs 2/10\\] Wrong factor \\(src/a\\.ts:4 at [0-9a-f]{10}\\)`));
    expect(() => round([{ finding: "9.a1.1", status: "fixed", text: "x" }])).toThrow(/9\.a1\.1 is not a point evaluation #1 left open/);
    expect(() => round([{ finding: found, status: "fixed", text: "x" }], ["C1"])).toThrow(/Evaluation #1 has no contestation C1/);

    const second = round([{ finding: found, status: "disputed", text: "Doubling is the task." }]);
    expect(second.previous).toBe(first.id);
    expect(second.responses).toMatchObject([{ finding: found, status: "disputed", contest: "C1", reason: "finding", point: { title: "Wrong factor", path: "src/a.ts", lineStart: 4, commit: first.headSha } }]);

    // Its reviewer judges the response, and cannot hand in without a verdict.
    const [r] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    const prompt = readFileSync(r!.prompt, "utf8");
    expect(prompt).toContain("## Your open points");
    expect(prompt).toContain(`one entry per open point listed above (${found} → bugs)`);
    expect(prompt).toContain("## Your two tasks, in this order\n\n1. Check the owner's answer to each of your open points above");
    expect(prompt).toContain("2. Then, with the verdicts done, start over. Hunt for problems in the whole change");
    expect(prompt.indexOf("## Your open points")).toBeLessThan(prompt.indexOf("## Your two tasks"));
    expect(prompt).toContain("The owner disputes the problem:");
    const result = fakeResult(prompt, ["bugs"]);
    expect(() => evals.submit(second.id, "a1", JSON.stringify({ ...result, verdicts: [] }))).toThrow(/no verdict on the owner's responses 1\.a1\.1/);
    const twice = [...result.verdicts, { ...result.verdicts[0]!, verdict: "disagree" }];
    expect(() => evals.submit(second.id, "a1", JSON.stringify({ ...result, verdicts: twice }))).toThrow(/several verdicts on the owner's responses 1\.a1\.1/);
    evals.submit(second.id, "a1", JSON.stringify(result));
    expect(verdicts(evals.get(second.id)).get(found)).toMatchObject([{ agent: "a1", verdict: "agree" }]);

    let out = "";
    await main(["show", String(second.id)], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    // The reviewer agreed: the contestation is closed, and the report does not show it.
    expect(out).not.toContain("Contested by the owner");
    expect(out).toContain(`/10  ${second.id}.a1.1 [No new bugs] Wrong factor`);
    expect(out).toContain('The same reviewers, for a next round: --agent "claude=bugs"');

    // Round 3: the user refused C1, so its point must be fixed, not disputed again.
    const again = `${second.id}.a1.1`;
    expect(() => round([{ finding: again, status: "fixed", text: "x" }, { finding: found, status: "disputed", text: "Still the task." }], ["C1"])).toThrow(
      /the user refused its contestation, so it must be fixed, not disputed again/,
    );
    expect(() => round([{ finding: again, status: "fixed", text: "x" }], ["C1"])).toThrow(/no response to 1\.a1\.1 .*: the user refused its contestation, fix it/);
    const third = round([{ finding: again, status: "fixed", text: "f adds x to itself." }, { finding: found, status: "fixed", text: "Fixed with the other one." }], ["C1"]);
    expect(third.responses!.map((x) => [x.finding, x.reason])).toEqual([[again, "finding"], [found, "declined"]]);
    expect(third.settled).toEqual([]);

    // Its reviewer finds one fix insufficient: round 4 must answer that point again.
    const notFixed: FakeVerdict = (f) => (f === found ? "not_fixed" : "fixed");
    const [r3] = evals.brief(third.id, (a) => `lr submit ${third.id} ${a}`);
    const prompt3 = readFileSync(r3!.prompt, "utf8");
    expect(prompt3).toContain("Open because: the owner disputed it, and the user refused the contestation: it had to be fixed.");
    evals.submit(third.id, "a1", JSON.stringify(fakeResult(prompt3, ["bugs"], notFixed)));
    const fourthFinding = `${third.id}.a1.1`;
    expect(() => round([{ finding: fourthFinding, status: "fixed", text: "x" }])).toThrow(/no response to 1\.a1\.1 .*: the reviewers judged its fix insufficient/);

    // A contestation the reviewers agree with is closed: the later reviewers are told not to raise it again.
    const fourth = round([{ finding: fourthFinding, status: "disputed", text: "By design." }, { finding: found, status: "fixed", text: "Really fixed now." }]);
    review(evals, fourth.id);
    const fifth = round([{ finding: `${fourth.id}.a1.1`, status: "fixed", text: "Done." }]);
    // A fresh start, when the user asks for one, answers nothing: the next round answers it.
    expect(() => evals.create({ base: "main", head: "feature", agents, createdBy: "me", fresh: true, manifest: { ...MANIFEST, responses: [{ finding: found, status: "fixed", text: "x" }] } })).toThrow(/A fresh start answers no earlier round/);
    const fresh = evals.create({ base: "main", head: "feature", createdBy: "me", fresh: true, manifest: MANIFEST });
    expect(fresh).toMatchObject({ previous: null, responses: [], settled: [] });
    expect(fifth.settled).toMatchObject([{ evaluation: fourth.id, contest: "C1", point: { id: fourthFinding }, text: "By design." }]);
    const [r5] = evals.brief(fifth.id, (a) => `lr submit ${fifth.id} ${a}`);
    expect(readFileSync(r5!.prompt, "utf8")).toContain("## Points closed for good\n\nThe owner disputed these, and the dispute was accepted: do not report them again.\n\n- [bugs] Wrong factor");
  });

  it("find the previous round however the base is spelled, skip an abandoned one, and start again after a fresh start", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const round = (base: string, responses: { finding: string | string[]; status: string; text: string }[] = [], fresh = false) =>
      evals.create({ base, head: "feature", agents, createdBy: "me", fresh, manifest: { ...MANIFEST, responses } });
    const first = round("main");
    review(evals, first.id);
    const dispute = [{ finding: [`${first.id}.a1.1`], status: "disputed", text: "By design." }];

    // refs/heads/main is the same target as main: round 1 must be answered.
    expect(() => round("refs/heads/main")).toThrow(/no response to 1\.a1\.1 /);
    // A round whose reviewer never handed in is not the previous one: the next round answers the round before it.
    const abandoned = round("refs/heads/main", dispute);
    expect(abandoned.previous).toBe(first.id);
    const second = round("main", dispute);
    expect(second.previous).toBe(first.id);
    review(evals, second.id);
    const third = round("main", [{ finding: `${second.id}.a1.1`, status: "fixed", text: "Fixed." }]);
    expect(third.settled).toMatchObject([{ evaluation: second.id, contest: "C1", point: { id: `${first.id}.a1.1` } }]);
    review(evals, third.id);

    // A fresh start answers nothing and keeps the points the user closed; its reviewers do not get the rounds before it.
    const fresh = round("main", [], true);
    expect(fresh).toMatchObject({ previous: null, responses: [], fresh: true, settled: third.settled });
    const { prompts } = review(evals, fresh.id);
    expect(prompts[0]).toContain("## Points closed for good");
    // The round after it answers the fresh start, and its reviewers get it alone as history.
    expect(() => round("main", [{ finding: `${third.id}.a1.1`, status: "fixed", text: "x" }])).toThrow(`no response to ${fresh.id}.a1.1 `);
    const next = round("main", [{ finding: `${fresh.id}.a1.1`, status: "fixed", text: "Fixed." }]);
    expect(next.previous).toBe(fresh.id);
    expect(next.responses!.map((r) => r.point.evaluation)).toEqual([fresh.id]);
  });

  it("let a dispute go on until the reviewers agree or the user settles it, Acceptance's points included", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const both = [{ runner: "claude" as const, criteria: ["acceptance"] }, ...agents];
    const round = (responses: ManifestResponse[], declined: string[] = [], accepted: string[] = []) =>
      evals.create({ base: "main", head: "feature", agents: both, createdBy: "me", manifest: { ...MANIFEST, responses, declined, accepted } });
    const first = round([]);
    review(evals, first.id);
    const found = `${first.id}.a2.1`;

    // Acceptance's items below 10 are points to answer, by their item.
    expect(() => round([{ finding: found, status: "fixed", text: "x" }])).toThrow(/no response to coverage:intent \[acceptance 6\/10\] The acceptance criteria cover the intent \(the request\)/);
    const answers = (text: string): ManifestResponse[] => [
      { finding: found, status: "disputed", text },
      { finding: "coverage:intent", status: "other_fix", text: "A test shows it, not a page." },
      { finding: "acceptance_criterion:doubles", status: "fixed", text: "It shows now." },
      { finding: "evidence:doubles", status: "disputed", text: "It shows the request." },
    ];
    const second = round(answers("Doubling is the task."));
    expect(second.responses!.map((r) => [r.finding, r.contest])).toEqual([[found, "C1"], ["coverage:intent", "C2"], ["acceptance_criterion:doubles", null], ["evidence:doubles", "C3"]]);

    // Acceptance judges the answers to its points, the reviewer those to its own; both disagree.
    const { prompts } = review(evals, second.id, (_, d) => (d ? "disagree" : "not_fixed"));
    expect(prompts[0]).toContain("- `verdicts`: one entry per open point listed above (coverage:intent → acceptance, acceptance_criterion:doubles → acceptance, evidence:doubles → acceptance).");
    expect(prompts[0]).toContain("The owner agrees with the problem but not with the proposed fix, and fixed it another way:");
    expect(prompts[1]).toContain(`listed above (${found} → bugs)`);
    expect(prompts[0]).not.toContain(found);
    expect(prompts[1]).not.toContain("coverage:intent [acceptance");
    expect(prompts[1]).not.toContain("A test shows it, not a page.");
    // A fix Acceptance did not accept stays on the Request tab, not among the Review's points to fix.
    expect(reviewPoints(evals.get(second.id)).toFix.map((f) => f.id)).toEqual([`${second.id}.a2.1`]);

    // A disagreement is not closed: the owner answers it again, and sees what the reviewer answered.
    expect(() => round([{ finding: `${second.id}.a2.1`, status: "fixed", text: "x" }, ...ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "x" }))])).toThrow(
      /no response to 1\.a2\.1 .*: the reviewers did not agree with your dispute, answer their reason or fix it/,
    );
    const third = round([{ finding: `${second.id}.a2.1`, status: "fixed", text: "x" }, ...answers("The request says double.")]);
    expect(third.responses!.find((r) => r.finding === found)).toMatchObject({ reason: "disagreed", objection: "Judged point 1.", contest: "C3" });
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
    const fourth = round(
      [{ finding: `${third.id}.a2.1`, status: "fixed", text: "x" }, ...ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "x" }))],
      [],
      ["C3"],
    );
    expect(fourth.settled).toMatchObject([{ evaluation: third.id, contest: "C3", point: { id: found } }]);
    const [acceptancePrompt, bugsPrompt] = evals.brief(fourth.id, (a) => `lr submit ${fourth.id} ${a}`).map((b) => readFileSync(b.prompt, "utf8"));
    expect(bugsPrompt).toContain("## Points closed for good");
    expect(bugsPrompt).toContain("- [bugs] Wrong factor (src/a.ts:4");
    expect(acceptancePrompt).not.toContain("## Points closed for good");
    expect(() => round([], [], ["C9"])).toThrow(/has no contestation C9/);
    // Accepted by the user, a contestation of Acceptance's point needs no answer in the next round either.
    const contests = third.responses!.flatMap((r) => (r.contest ? [r.contest] : []));
    const fixes: ManifestResponse[] = [`${third.id}.a2.1`, "acceptance_criterion:doubles"].map((finding) => ({ finding, status: "fixed", text: "x" }));
    expect(() => round(fixes, [], contests)).not.toThrow();
  });

  it("list every fix of the rounds before, newest first, with the reviewers' verdicts, on the page and in lr show", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const both = [{ runner: "claude" as const, criteria: ["acceptance"] }, ...agents];
    const round = (responses: ManifestResponse[]) => evals.create({ base: "main", head: "feature", agents: both, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const show = async (id: number, ...flags: string[]) => {
      let out = "";
      await main(["show", String(id), ...flags], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
      return out;
    };
    const first = round([]);
    review(evals, first.id);
    const found = `${first.id}.a2.1`;
    const second = round([
      { finding: found, status: "fixed", text: "Commit abc1234: f triples; a test checks f(2)." },
      { finding: "coverage:intent", status: "fixed", text: "A criterion covers the request." },
      { finding: "acceptance_criterion:doubles", status: "fixed", text: "Proved by a test." },
      { finding: "evidence:doubles", status: "other_fix", text: "Ran it on 3 instead: 2 hides the bug." },
    ]);
    review(evals, second.id, (f) => (f === "evidence:doubles" ? "not_fixed" : "fixed"));
    const third = round([
      { finding: `${second.id}.a2.1`, status: "fixed", text: "Commit def5678." },
      { finding: "coverage:intent", status: "fixed", text: "Another criterion." },
      { finding: "acceptance_criterion:doubles", status: "fixed", text: "Proved again." },
      { finding: "evidence:doubles", status: "fixed", text: "Ran on 3." },
    ]);
    review(evals, third.id);

    // A round 1 answers nothing: nothing fixed yet.
    expect(evals.view(first.id).fixed).toEqual([]);
    expect(await show(first.id)).not.toContain("Fixed over the rounds");
    // The latest round lists the fixes of both rounds, but the one its reviewer did not accept.
    const fixed = evals.view(third.id).fixed;
    expect(fixed.map((f) => [f.round, f.response.finding, f.response.status, f.verdicts.map((v) => v.verdict)])).toEqual([
      [3, `${second.id}.a2.1`, "fixed", ["fixed"]],
      [3, "coverage:intent", "fixed", ["fixed"]],
      [3, "acceptance_criterion:doubles", "fixed", ["fixed"]],
      [3, "evidence:doubles", "fixed", ["fixed"]],
      [2, found, "fixed", ["fixed"]],
      [2, "coverage:intent", "fixed", ["fixed"]],
      [2, "acceptance_criterion:doubles", "fixed", ["fixed"]],
    ]);
    expect(fixed[4]!.response.point).toMatchObject({ title: "Wrong factor", path: "src/a.ts", lineStart: 4, commit: expect.stringMatching(/^[0-9a-f]{40}$/) });

    const out = await show(third.id);
    expect(out).toContain("\nFixed over the rounds, newest first:\n");
    expect(out).toContain(`  2/10  ${found} round 2 [No new bugs] Wrong factor: fixed as proposed, fix confirmed (a2)\n        Commit abc1234: f triples; a test checks f(2).\n`);
    expect(out).toContain("  6/10  coverage:intent round 3 [Acceptance] The acceptance criteria cover the intent: fixed as proposed, fix confirmed (a1)\n");
    const page = readPageData(readFileSync(evals.pageFile(third.id), "utf8"));
    expect(page.view.fixed).toHaveLength(7);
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
        { finding: `${first.id}.a2.1`, status: "fixed", text: "Commit abc1234." },
        ...ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "Done." })),
        { finding: "decision:d1", status: "fixed", text: "Asked the requester." },
        { finding: "decision:d2", status: "fixed", text: "Explained." },
      ] },
    });
    review(evals, second.id);
    expect(evals.view(second.id).fixed).not.toEqual([]);

    let md = "";
    await main(["show", String(second.id), "--markdown"], { cwd: repo.dir, env: {}, out: (s) => (md += s), err: () => {}, assets: { js: "", css: "" } });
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
    const responses = many.findings.map((_, i) => ({ finding: `${first.id}.a1.${i + 1}`, status: "fixed" as const, text: "Fixed." }));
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
    const responses = result.findings.map((_, i) => ({ finding: `${first.id}.a1.${i + 1}`, status: "fixed" as const, text: "Fixed." }));
    const second = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["acceptance"] }], acceptanceLoop: true, createdBy: "me", manifest: { ...MANIFEST, responses } });
    const [r2] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    evals.submit(second.id, "a1", JSON.stringify(fakeResult(readFileSync(r2!.prompt, "utf8"), ["acceptance"])));
    const answers = ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed" as const, text: "Fixed." }));
    let out = "";
    const prepare = async (responses: object[]) => {
      repo.write("m.json", JSON.stringify({ ...MANIFEST, responses }));
      out = "";
      return main(["prepare", "--manifest", "m.json"], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    };
    // Round 2 is one of Acceptance's own loop, so no reviewer ran: the fix given there to its finding is still to be judged, so it is answered again.
    expect(await prepare(answers)).toBe(1);
    expect(out).toContain(`no response to ${first.id}.a1.1 [bugs 2/10] Wrong factor`);
    expect(out).toContain("it was answered in a round no reviewer ran in, such as one of Acceptance's own loop, so give your response again");
    expect(await prepare([...answers, ...responses])).toBe(0);
    expect(evals.list()[0]!.responses).toContainEqual(expect.objectContaining({ finding: `${first.id}.a1.1`, reason: "unjudged" }));
    // Nobody judged the fix given in round 2: it is not among the points fixed.
    expect(evals.fixed(evals.get(second.id)).map((f) => f.response.finding)).not.toContain(`${first.id}.a1.1`);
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
    const second = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["regressions"] }], createdBy: "me", manifest: { ...MANIFEST, responses: [{ finding: found, status: "fixed", text: "Fixed." }] } });
    review(evals, second.id);
    const done = evals.get(second.id);
    expect(evals.openPoints(done).map((o) => o.point.id)).not.toContain(found);
    expect(fixedPoints([evals.get(first.id), done]).map((f) => f.response.finding)).toContain(found);
  });
  it("keep open a fix given in a round that ran Acceptance alone, even without --acceptance-loop", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    review(evals, first.id);
    const found = `${first.id}.a1.1`;
    // The owner forgot --acceptance-loop, and ran only Acceptance: nobody judged the fix.
    const second = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude" as const, criteria: ["acceptance"] }], createdBy: "me", manifest: { ...MANIFEST, responses: [{ finding: found, status: "fixed", text: "Fixed." }] } });
    review(evals, second.id);
    const done = evals.get(second.id);
    expect(evals.openPoints(done)).toContainEqual(expect.objectContaining({ point: expect.objectContaining({ id: found }), reason: "unjudged" }));
    expect(evals.fixed(done).map((f) => f.response.finding)).not.toContain(found);
  });
  it("keep a refused contestation refused past a round of Acceptance's own loop", () => {
    const point = { id: "3.a1.1", evaluation: 3, criterion: "bugs", score: 2, title: "Wrong factor", path: "", lineStart: 0, lineEnd: 0 };
    const loop = { id: 5, agents: [], acceptanceLoop: true, responses: [{ finding: point.id, status: "fixed", text: "Fixed.", point, reason: "declined", contest: null }] } as unknown as Evaluation;
    const [open] = openPoints(loop, { declined: [], accepted: [] });
    expect(open).toMatchObject({ point: { id: point.id }, reason: "declined" });
  });
  it("keep Acceptance's checkout for all the rounds of a branch, with what it installed", () => {
    repo = featureRepo();
    repo.write(".gitignore", "deps/\n");
    repo.commit("Ignore the dependencies");
    const evals = new Evals(repo.dir);
    const only = [{ runner: "claude" as const, criteria: ["acceptance"] }];
    const round = (responses: ManifestResponse[] = [], fresh = false) =>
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
    repo.write("src/a.ts", "export const a = 3;\n");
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
    const round = (responses: ManifestResponse[] = [], fresh = false, agents = two) =>
      evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses }, fresh });
    const brief = (id: number) => evals.brief(id, (a) => `lr submit ${id} ${a}`);
    const submitAll = (id: number, ready: { agent: string; prompt: string }[]) => {
      const e = evals.get(id);
      for (const r of ready) evals.submit(id, r.agent, JSON.stringify(fakeResult(readFileSync(r.prompt, "utf8"), e.agents.find((a) => a.id === r.agent)!.criteria)));
    };
    const answers = (id: number) => evals.openPoints(evals.get(id)).map((p) => ({ finding: p.point.id, status: "fixed" as const, text: "x" }));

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
    repo.write("src/a.ts", "export const a = 3;\n");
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
    const round = (responses: ManifestResponse[] = [], agents = two) => evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: { ...MANIFEST, responses } });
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
    repo.write("src/a.ts", "export const a = 3;\n");
    repo.commit("Fix");
    const answers = (id: number) => evals.openPoints(evals.get(id)).map((p) => ({ finding: p.point.id, status: "fixed" as const, text: "x" }));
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
    repo.write("src/a.ts", "export const a = 4;\n");
    repo.commit("Fix again");
    const third = round(answers(second.id));
    expect(() => brief(third.id)).toThrow(/Could not clean the reviewer checkout at .*index\.lock/s);
    rmSync(lock);

    // A reviewer whose round was left for a later one cannot hand in from the checkout the later round took.
    const [b3] = brief(third.id);
    repo.write("src/a.ts", "export const a = 6;\n");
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
    repo.write("src/a.ts", "export const a = 5;\n");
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
    const answers: ManifestResponse[] = ACCEPTANCE_ITEMS.map((finding) => ({ finding, status: "fixed", text: "x" }));
    const round = (responses: ManifestResponse[] = []) =>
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
    const answers: ManifestResponse[] = items.map((finding) => ({ finding, status: "fixed", text: "x" }));
    const round = (proves: string[], responses: ManifestResponse[] = [], doubles = "f of 2 gives 4") =>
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

describe("the points fixed over the rounds", () => {
  const point = (id: string) => ({ id, evaluation: 1, criterion: "bugs" as const, score: 5, title: id, detail: "", path: null, lineStart: null, lineEnd: null, version: null });
  const otherFix = (id: string, contest: string) => ({ finding: id, status: "other_fix" as const, text: "Done another way.", point: point(id), contest, reason: "finding" as const });
  const judged = (verdict: "fixed" | "not_fixed", ...ids: string[]) =>
    [{ id: "a1", status: "done", criteria: ["bugs"], result: { verdicts: ids.map((finding) => ({ finding, criterion: "bugs", verdict, note: "" })) } }];
  const round = (id: number, responses: unknown[], agents: unknown[], rulings = { declined: [] as string[], accepted: [] as string[] }) =>
    ({ id, responses, agents, manifest: rulings }) as unknown as Evaluation;

  it("follow the user's rulings on another fix: a refused one is left out, an accepted one is kept over the reviewers", () => {
    const rounds = [
      round(1, [], []),
      round(2, [otherFix("1.a1.1", "C1"), otherFix("1.a1.2", "C2")], judged("fixed", "1.a1.1").concat(judged("not_fixed", "1.a1.2"))),
      round(3, [], [], { declined: ["C1"], accepted: ["C2"] }),
    ];
    expect(fixedPoints(rounds).map((f) => [f.response.finding, f.verdicts.map((v) => v.verdict), f.acceptedByUser])).toEqual([["1.a1.2", ["not_fixed"], true]]);
    expect(fixedPoints(rounds.slice(0, 2)).map((f) => f.response.finding)).toEqual(["1.a1.1"]);
  });
});
