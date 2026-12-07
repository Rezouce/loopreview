import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import { main } from "../src/cli/main.ts";
import { overall, shownAcceptance } from "../src/core/scores.ts";
import { requestHTML } from "../web/request.ts";
import { fakeResult, featureRepo, MANIFEST, review, type Repo } from "./helpers.ts";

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

describe("the rounds after a detailed review", () => {
  it("run the reviewers without Acceptance, show its latest result, and run it once when the series ends", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const first = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
    evals.setAgents(first.id, [{ runner: "claude", criteria: ["acceptance"] }]);
    const [r] = evals.brief(first.id, (a) => `lr submit ${first.id} ${a}`);
    mkdirSync(join(r!.checkout, ".lr-runs"));
    writeFileSync(join(r!.checkout, ".lr-runs", "shot.png"), "png");
    const result = fakeResult(readFileSync(r!.prompt, "utf8"), ["acceptance"]);
    evals.submit(first.id, "a1", JSON.stringify({ ...result, runs: result.runs.map((x) => ({ ...x, media: [".lr-runs/shot.png"] })) }));
    evals.setAgents(first.id, [agents[0]!]);
    review(evals, first.id);

    // The next round answers both, and runs its reviewers without Acceptance.
    const responses = [...result.context.map((c) => c.item), `${first.id}.a2.1`].map((finding) => ({ finding, status: "fixed", text: "Fixed." }));
    const second = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: { ...MANIFEST, responses } });
    evals.setAgents(second.id, [agents[0]!]);
    review(evals, second.id);
    expect(evals.get(second.id).agents.map((a) => a.criteria)).toEqual([["bugs"]]);

    // Its page and lr show give Acceptance's latest result, from the round it ran in, with its screenshot.
    const shot = `prior-${first.id}-a1-run-1-shot.png`;
    expect(readFileSync(evals.file(second.id, shot), "utf8")).toBe("png");
    const shown = shownAcceptance(evals.get(second.id));
    expect(shown.from).toBe(first.id);
    expect(overall(shown.e).acceptance).toBe(10);
    const html = requestHTML({ project: "p", view: evals.view(second.id), writtenAt: "", split: null }, new Map());
    expect(html).toContain(`from #${first.id}`);
    expect(html).toContain(shot);
    expect(html).not.toContain("not run yet");
    let out = "";
    await main(["show", String(second.id)], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    expect(out).toContain(`Acceptance: 10/10 (from evaluation #${first.id}: this round runs the reviewers only`);
    expect(out).toContain("Checked coverage intent.");

    // When the series ends, Acceptance runs once more, after the reviewers: its own result is shown then.
    evals.setAgents(second.id, [{ runner: "claude", criteria: ["acceptance"] }]);
    review(evals, second.id);
    expect(shownAcceptance(evals.get(second.id)).from).toBeNull();
    expect(evals.get(second.id).agents.map((a) => a.criteria)).toEqual([["bugs"], ["acceptance"]]);
    const ended = requestHTML({ project: "p", view: evals.view(second.id), writtenAt: "", split: null }, new Map());
    expect(ended).toMatch(/<span class="mut">Acceptance<\/span>.*10<\/span>/s);
    expect(ended).not.toContain(`from #${first.id}`);
    out = "";
    await main(["show", String(second.id)], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    expect(out).toContain("\nAcceptance: 10/10\n");

    // A fresh start is a new round 1: Acceptance comes first again, and no earlier result is shown.
    const fresh = evals.create({ base: "main", head: "feature", createdBy: "me", fresh: true, manifest: MANIFEST });
    expect(fresh.priorAcceptance).toBeUndefined();
    const restarted = requestHTML({ project: "p", view: evals.view(fresh.id), writtenAt: "", split: null }, new Map());
    expect(restarted).toContain("Acceptance · not run yet");
    expect(restarted).not.toContain("from #");
    out = "";
    await main(["show", String(fresh.id)], { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
    expect(out).toContain("Acceptance: not run yet. Run it first");
    expect(() => evals.setAgents(fresh.id, [agents[0]!])).toThrow(/Acceptance comes first/);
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
    // An owner command cleans up after submission so reviewers cannot remove each other's cwd.
    evals.sweep();
    expect(checkouts.filter(existsSync)).toEqual([]);
    const done = evals.get(e.id);
    expect(done.agents.map((a) => a.status)).toEqual(["done", "done"]);
    expect(overall(done)).toEqual({ bugs: 2, quality: 10, security: 10 });
    expect(done.agents[0]!.result!.findings[0]).toMatchObject({ path: "src/a.ts", lineStart: 4 });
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
