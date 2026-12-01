import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Evals } from "../src/core/evals.ts";
import type { Launch } from "../src/core/runner.ts";
import { overall } from "../src/core/scores.ts";
import { fakeLaunch, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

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
      ["a1", "claude", null, ["bugs"], "queued"],
      ["a2", "codex", "o3", ["quality", "security"], "queued"],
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
  it("waits for its agents, takes them once, then runs", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST });
    expect(e.agents).toEqual([]);
    await expect(evals.run(e.id, { launch: fakeLaunch() })).rejects.toThrow(/no agent yet/);
    evals.setAgents(e.id, [{ runner: "claude", model: "opus", effort: "high", criteria: ["bugs"] }]);
    expect(() => evals.setAgents(e.id, agents)).toThrow(/already has its agents/);
    const launch = fakeLaunch();
    const done = await evals.run(e.id, { launch });
    expect(launch.calls.map((c) => [c.model, c.effort])).toEqual([["opus", "high"]]);
    expect(done.agents[0]).toMatchObject({ status: "done", effort: "high" });
  });
});

describe("Evals.run", () => {
  it("runs every agent on a checkout of the head and stores their results", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    const launch = fakeLaunch();
    let changes = 0;
    const done = await evals.run(e.id, { launch, onChange: () => changes++ });
    expect(done.agents.map((a) => a.status)).toEqual(["done", "done"]);
    expect(launch.calls.map((c) => [c.runner, c.model])).toEqual([["claude", null], ["codex", "o3"]]);
    // The agent read the head, in a checkout that is gone once the run ended.
    const cwd = launch.calls[0]!.cwd;
    expect(existsSync(cwd)).toBe(false);
    expect(launch.calls[0]!.prompt).toContain("### P1 · src/a.ts");
    expect(overall(done)).toEqual({ bugs: 3, quality: 10, security: 10 });
    expect(done.agents[0]!.result!.findings[0]).toMatchObject({ part: "P1", lineStart: 4 });
    expect(done.agents[0]!.costUsd).toBe(0.01);
    expect(changes).toBeGreaterThan(2);
    const view = evals.view(e.id);
    expect(view.files.map((f) => [f.path, f.skipped])).toEqual([
      ["package-lock.json", "generated"],
      ["src/a.ts", null],
      ["src/b.ts", null],
    ]);
    expect(view.commits.map((c) => c.subject)).toEqual(["Double f"]);
  });

  it("marks an agent failed with the reason, keeps a log, and runs it again alone", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents, createdBy: "me", manifest: MANIFEST });
    const failing: Launch = async (spec) => {
      spec.log("starting\n");
      if (spec.runner === "codex") throw new Error("codex is not installed or not on the PATH.");
      return fakeLaunch()(spec);
    };
    const first = await evals.run(e.id, { launch: failing });
    expect(first.agents.map((a) => a.status)).toEqual(["done", "failed"]);
    expect(first.agents[1]!.error).toMatch(/not installed/);
    expect(evals.log(e.id, "a2")).toContain("starting");
    const launch = fakeLaunch();
    const again = await evals.run(e.id, { launch }, ["a2"]);
    expect(launch.calls).toHaveLength(1);
    expect(again.agents.map((a) => a.status)).toEqual(["done", "done"]);
  });

  it("cancels a running agent", async () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [agents[0]!], createdBy: "me", manifest: MANIFEST });
    const slow: Launch = (spec) =>
      new Promise((_, reject) => spec.signal.addEventListener("abort", () => reject(new Error("Cancelled."))));
    const run = evals.run(e.id, { launch: slow });
    await new Promise((r) => setTimeout(r, 50));
    expect(evals.get(e.id).agents[0]!.status).toBe("running");
    evals.cancel(e.id, "a1");
    expect((await run).agents[0]!.status).toBe("cancelled");
  });

  it("shows a run whose lr process died as interrupted", () => {
    repo = featureRepo();
    const evals = new Evals(repo.dir);
    const e = evals.create({ base: "main", head: "feature", agents: [agents[0]!], createdBy: "me", manifest: MANIFEST });
    const file = join(evals.dir, String(e.id), "agents", "a1.json");
    writeFileSync(file, JSON.stringify({ status: "running", startedAt: null, endedAt: null, pid: 999999, error: null, costUsd: null, result: null }));
    const a = evals.get(e.id).agents[0]!;
    expect(a.status).toBe("failed");
    expect(a.error).toMatch(/Interrupted/);
    expect(JSON.parse(readFileSync(file, "utf8")).status).toBe("running");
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
