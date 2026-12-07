import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { main } from "../src/cli/main.ts";
import { readPageData } from "../src/core/page.ts";
import { acceptanceRuns, overall, shownAcceptance } from "../src/core/scores.ts";
import { requestHTML } from "../web/request.ts";
import { reviewHTML } from "../web/review.ts";
import { fakeResult, featureRepo, FIX_AT, MANIFEST, review, type Repo } from "./helpers.ts";

let repo: Repo;
afterEach(() => repo?.cleanup());

const agents = [
  { runner: "claude" as const, criteria: ["bugs" as const] },
  { runner: "codex" as const, model: " o3 ", criteria: ["security" as const, "quality" as const] },
];

describe("Evals.create", () => {
  it("stores the spec with the diff base and numbered agents", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", intent: " Double f ", agents, createdBy: "me", manifest: MANIFEST });
    expect(e.id).toBe(1);
    expect(e.baseSha).toBe(repo.git("rev-parse", "main").trim());
    expect(e.intent).toBe("Double f");
    expect(e.agents.map((a) => [a.id, a.runner, a.model, a.criteria, a.status])).toEqual([
      ["a1", "claude", null, ["bugs"], "waiting"],
      ["a2", "codex", "o3", ["quality", "security"], "waiting"],
    ]);
    expect(evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST }).id).toBe(2);
    expect(evals.list().map((x) => x.id)).toEqual([2, 1]);
  });

  it("refuses unknown branches, empty changes and bad agents", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const create = (over: object) => () => evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST, ...over });
    expect(create({ head: "nope" })).toThrow(/Unknown branch/);
    expect(create({ head: "main" })).toThrow(/no change/);
    expect(create({ agents: [{ runner: "claude", effort: "huge", criteria: ["bugs"] }] })).toThrow(/Unknown reasoning level for claude: huge/);
    expect(create({ agents: [{ runner: "gpt", criteria: ["bugs"] }] })).toThrow(/runner/);
    expect(create({ agents: [{ runner: "claude", criteria: [] }] })).toThrow(/no criterion/);
    expect(create({ agents: [{ runner: "claude", criteria: ["speed"] }] })).toThrow(/Unknown criterion/);
    expect(create({ manifest: undefined })).toThrow(/A manifest is required/);
  });
});

describe("a prepared evaluation", () => {
  it("runs Acceptance first, alone, then the reviewers of the other criteria, each once", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
    expect(e.agents).toEqual([]);
    expect(e.criteria[0]!.id).toBe("acceptance");
    expect(() => evals.brief(e.id, () => "lr submit")).toThrow(/no agent yet/);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/Acceptance comes first/);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["acceptance"] }, { runner: "claude", criteria: ["bugs"] }])).toThrow(/runs alone/);
    evals.setAgents(e.id, [{ runner: "claude", model: "opus", effort: "high", criteria: ["acceptance"] }]);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/still at work/);
    const { prompts } = review(evals, e.id);
    expect(prompts[0]).toContain("## Your check: Acceptance");
    // Acceptance scores no code and reports no finding.
    expect(evals.get(e.id).agents[0]).toMatchObject({ status: "done", model: "opus", effort: "high", result: { findings: [] } });
    evals.setAgents(e.id, agents);
    expect(evals.get(e.id).agents.map((a) => [a.id, a.criteria])).toEqual([["a1", ["acceptance"]], ["a2", ["bugs"]], ["a3", ["quality", "security"]]]);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/still at work/);
    review(evals, e.id);
    expect(() => evals.setAgents(e.id, [{ runner: "claude", criteria: ["bugs"] }])).toThrow(/already evaluated bugs/);
  });
});

/** Runs lr in the test repository, and gives its exit code and what it printed. */
async function lr(...args: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await main(args, { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
  return { code, out };
}

/** Prepares a round from m.json with lr prepare, as the owner does, and gives the evaluation with what lr printed. */
async function prepare(evals: Evals, ...args: string[]) {
  const { code, out } = await lr("prepare", "--manifest", "m.json", ...args);
  expect(code, out).toBe(0);
  return { out, e: evals.list()[0]! };
}

const requestOf = (evals: Evals, id: number) => requestHTML({ project: "p", view: evals.view(id), writtenAt: "", split: null }, new Map());
// A fix of a finding names where it is; an Acceptance item needs no location.
const answers = (points: string[]) => points.map((finding) => ({ finding, status: "fixed", text: "Fixed.", ...(/\.a\d+\./.test(finding) ? { locations: [FIX_AT] } : {}) }));

/** Runs Acceptance on a round with the overall score given, its runs with a screenshot; gives the items it scored. */
function runAcceptance(evals: Evals, id: number, score: number): string[] {
  evals.setAgents(id, [{ runner: "claude", criteria: ["acceptance"] }]);
  const [r] = evals.brief(id, (a) => `lr submit ${id} ${a}`);
  mkdirSync(join(r!.checkout, ".lr-runs"), { recursive: true });
  writeFileSync(join(r!.checkout, ".lr-runs", "shot.png"), "png");
  const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
  const runs = result.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] }));
  evals.submit(id, r!.agent, JSON.stringify({ ...result, runs, summary: [{ criterion: "acceptance", score, summary: "Verdict." }] }));
  return result.context.map((c) => c.item);
}

describe("the rounds after a detailed review", () => {
  it("run the reviewers without Acceptance, show its latest result, and run it once when the series ends", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);

    // Acceptance's loop, before the first detailed review: each round runs its own Acceptance first, and shows no earlier one.
    const first = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
    const items = runAcceptance(evals, first.id, 7);
    expect(() => evals.create({ base: "main", head: "feature", createdBy: "me", acceptanceLoop: true, manifest: { ...MANIFEST, responses: answers(items) } })).toThrow(/--acceptance-loop is for a round after a detailed review/);
    const loop = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, responses: answers(items) } });
    expect(loop.priorAcceptance).toBeUndefined();
    expect(requestOf(evals, loop.id)).toContain("Acceptance · not run yet");
    expect((await lr("show", String(loop.id))).out).toContain("Acceptance: not run yet. Run it first");
    expect(() => evals.setAgents(loop.id, [agents[0]!])).toThrow(/Acceptance comes first/);
    runAcceptance(evals, loop.id, 10);
    evals.setAgents(loop.id, [agents[0]!]);
    review(evals, loop.id);

    // The next round, on a new commit, runs its reviewers without Acceptance: lr show and the Review tab say so before they run.
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    const second = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, responses: answers([...items, `${loop.id}.a2.1`]) } });
    expect(second.carried).toBeUndefined();
    expect(reviewHTML(evals.get(second.id), null)).toContain("No review in this round yet. The branch had a detailed review");
    expect((await lr("show", String(second.id))).out).toContain(`No detailed review in this round yet: the branch had one, so run the reviewers of the last round that had them, as they were (lr show ${loop.id} ends with them`);
    evals.setAgents(second.id, [agents[0]!]);
    review(evals, second.id);
    expect(evals.get(second.id).agents.map((a) => a.criteria)).toEqual([["bugs"]]);

    // Its page, lr show and its JSON give Acceptance's latest result (10, not the 7 of the first round), with its screenshot, and ask no answer to its points.
    const shot = `prior-${loop.id}-a1-run-1-shot.png`;
    expect(readFileSync(evals.file(second.id, shot), "utf8")).toBe("png");
    const shown = shownAcceptance(evals.get(second.id));
    expect(shown.from).toBe(loop.id);
    expect(overall(shown.e).acceptance).toBe(10);
    const html = requestOf(evals, second.id);
    expect(html).toContain(`from #${loop.id}, an earlier round: this one has not run Acceptance`);
    expect(html).toContain(shot);
    expect(html).not.toContain("not run yet");
    const { out } = await lr("show", String(second.id));
    expect(out).toContain(`Acceptance: 10/10 (from evaluation #${loop.id}: this round has not run Acceptance; its points below need no answer)`);
    expect(out).toContain("Checked coverage intent.");
    expect(out).not.toContain("[coverage:intent]");
    expect(readPageData(readFileSync(evals.pageFile(second.id), "utf8")).images?.[shot]).toMatch(/^data:image\/png;base64,/);
    expect(JSON.parse((await lr("show", String(second.id), "--json")).out)).toMatchObject({ scores: { acceptance: 10 }, acceptanceFrom: loop.id });
    expect((await lr("show", String(second.id), "--pr")).out).toContain("- ✅ f of 2 gives 4");

    // When the series ends, Acceptance runs once more, after the reviewers. A round prepared while it is at work shows the one before.
    evals.setAgents(second.id, [{ runner: "claude", criteria: ["acceptance"] }]);
    const pending = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, responses: answers([...items, `${loop.id}.a2.1`]) } });
    expect(pending.priorAcceptance?.from).toBe(loop.id);
    review(evals, second.id);
    expect(shownAcceptance(evals.get(second.id)).from).toBeNull();
    expect(evals.get(second.id).agents.map((a) => a.criteria)).toEqual([["bugs"], ["acceptance"]]);
    expect(requestOf(evals, second.id)).not.toContain(`from #${loop.id}`);
    expect((await lr("show", String(second.id))).out).toContain("\nAcceptance: 10/10\n");

    // At 10, the next round is one of the detailed review again: its reviewers, without Acceptance.
    repo.write("m.json", JSON.stringify({ ...MANIFEST, responses: answers([...items, `${second.id}.a1.1`]) }));
    const next = await prepare(evals);
    expect(next.out).toContain("The branch had a detailed review, so this round runs its reviewers without Acceptance");
    expect(next.out).not.toContain("own loop: run Acceptance alone");
    expect(next.e).toMatchObject({ reviewedBefore: second.id, priorAcceptance: { from: second.id } });

    // A fresh start forgets the detailed review: Acceptance comes first again, and no earlier result shows.
    repo.write("m.json", JSON.stringify(MANIFEST));
    const fresh = await prepare(evals, "--fresh");
    expect(fresh.e.reviewedBefore).toBeUndefined();
    expect(fresh.e.priorAcceptance).toBeUndefined();
    expect(fresh.out).not.toContain("without Acceptance");
    expect(requestOf(evals, fresh.e.id)).toContain("Acceptance · not run yet");
    expect(() => evals.setAgents(fresh.e.id, [agents[0]!])).toThrow(/Acceptance comes first/);
  });

  it("show the evidence an earlier Acceptance did not run again, and run Acceptance's loop when the owner asks for it", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", agents: [{ runner: "claude", criteria: ["acceptance"] }, agents[0]!], createdBy: "me", manifest: MANIFEST });
    review(evals, first.id);
    const items = ["coverage:intent", "acceptance_criterion:doubles", "evidence:doubles"];
    // Same commit: the evidence that passed is carried, and the end-of-series Acceptance does not run it again.
    const second = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, responses: answers([...items, `${first.id}.a2.1`]) } });
    expect(second.carried?.map((c) => c.evidence)).toEqual(["doubles"]);
    evals.setAgents(second.id, [agents[0]!]);
    review(evals, second.id);
    evals.setAgents(second.id, [{ runner: "claude", criteria: ["acceptance"] }]);
    const [r] = evals.brief(second.id, (a) => `lr submit ${second.id} ${a}`);
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
    expect(result.runs).toEqual([]);
    evals.submit(second.id, r!.agent, JSON.stringify({ ...result, summary: [{ criterion: "acceptance", score: 8, summary: "Almost." }] }));

    // On a new commit, the next round carries nothing itself: the evidence shows passed from the earlier Acceptance.
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    const finding = `${second.id}.a1.1`;
    repo.write("m.json", JSON.stringify({ ...MANIFEST, responses: answers([...items, finding]) }));
    const third = await prepare(evals);
    expect(third.e.carried).toBeUndefined();
    const shown = shownAcceptance(third.e);
    expect(shown.from).toBe(second.id);
    expect(acceptanceRuns(shown.e).get("doubles")?.result).toBe("pass");
    // Acceptance ended the series below 10, but only the owner says a round is one of its loop: without it, the reviewers run (the user may have accepted it).
    expect(third.out).toContain("this round runs its reviewers without Acceptance");
    expect(third.out).not.toContain("own loop: run Acceptance alone");

    // A round of Acceptance's own loop runs Acceptance alone, and shows no earlier result.
    const loop = await prepare(evals, "--acceptance-loop");
    expect(loop.out).toContain("This round is one of Acceptance's own loop: run Acceptance alone, with the same agent");
    expect(loop.e).toMatchObject({ acceptanceLoop: true, reviewedBefore: second.id });
    expect(loop.e.priorAcceptance).toBeUndefined();
    expect(requestOf(evals, loop.e.id)).toContain("Acceptance · not run yet");
    expect(reviewHTML(loop.e, null)).toContain("No review in this round: it is one of Acceptance's own loop");
    const shownLoop = (await lr("show", String(loop.e.id))).out;
    expect(shownLoop).toContain("Acceptance: not run yet. Run it first");
    expect(shownLoop).toContain("No detailed review in this round: it is one of Acceptance's own loop");
    expect(() => evals.setAgents(loop.e.id, [agents[0]!])).toThrow(/is a round of Acceptance's own loop/);
    runAcceptance(evals, loop.e.id, 10);

    // No reviewer of No new bugs judged the fix the loop round gave to its finding: the next round answers it again, and its reviewer judges it.
    repo.write("m.json", JSON.stringify({ ...MANIFEST, responses: answers(items) }));
    const refused = await lr("prepare", "--manifest", "m.json");
    expect(refused.code).toBe(1);
    expect(refused.out).toContain(`no response to ${finding} [bugs 2/10] Wrong factor`);
    repo.write("m.json", JSON.stringify({ ...MANIFEST, responses: answers([...items, finding]) }));
    const next = await prepare(evals);
    expect(next.e.responses).toContainEqual(expect.objectContaining({ finding, reason: "unjudged" }));
    evals.setAgents(next.e.id, [agents[0]!]);
    const [b] = evals.brief(next.e.id, (a) => `lr submit ${next.e.id} ${a}`);
    expect(readFileSync(b!.prompt, "utf8")).toContain("Open because: the owner answered it in a round no reviewer ran in, such as one of Acceptance's own loop: judge that answer now.");
  });
});

describe("the reviewers", () => {
  it("each get a checkout of the head and a prompt, and their results are stored", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    const { prompts, checkouts } = review(evals, e.id);
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain("- src/a.ts (modified, +2 −2)");
    expect(prompts[1]).toContain('"enum":["quality","security"]');
    expect(checkouts.map((c) => basename(c))).toEqual([`${e.id}-r1`, `${e.id}-r2`]);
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

  it("keep the checkout a reviewer submits from until the next lr command", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [agents[0]!], createdBy: "me", manifest: MANIFEST });
    const [r] = evals.brief(e.id, () => "lr submit");
    new Evals(r!.checkout).submit(e.id, "a1", JSON.stringify(fakeResult(readFileSync(r!.prompt, "utf8"), ["bugs"])));
    // A fresh start ends the branch's rounds: lr removes their checkouts, but not the one it runs in.
    evals.create({ base: "main", head: "feature", createdBy: "me", fresh: true, manifest: MANIFEST });
    new Evals(r!.checkout).sweep();
    expect(existsSync(r!.checkout)).toBe(true);
    evals.sweep();
    expect(existsSync(r!.checkout)).toBe(false);
  });

  it("refuse a result that is not JSON, or for an agent that does not exist", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [agents[0]!], createdBy: "me", manifest: MANIFEST });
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
      const e = fromLinked.create({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
      expect(new Evals(repo.dir).get(e.id).head).toBe("feature");
    } finally {
      repo.git("worktree", "remove", "--force", linked);
    }
  });
});

describe("Evals.view", () => {
  it("keeps the parts the agents scored even when the branch moves on", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [agents[0]!], createdBy: "me", manifest: MANIFEST });
    const before = evals.view(e.id).files;
    repo.write("src/c.ts", "export const c = 3;\n");
    repo.commit("More");
    expect(evals.view(e.id).files).toEqual(before);
  });
});
