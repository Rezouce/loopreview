import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, parseAgent } from "../src/cli/main.ts";
import { CRITERIA } from "../src/core/model.ts";
import { fakeLaunch, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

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
  const launch = fakeLaunch();
  const opened: string[] = [];
  const code = await main(argv, { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (err += s), launch, assets: ASSETS, open: (p) => opened.push(p) });
  return { code, out, err, launch };
}

describe("lr", () => {
  it("evaluates the current branch against the default one, one agent per criterion by default", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    expect((await lr("eval")).err).toContain("Pass --manifest");
    const r = await lr("eval", "--manifest", "manifest.json", "--criteria", "bugs,security", "--intent", "Double f");
    expect(r.code).toBe(0);
    expect(r.launch.calls.map((c) => c.runner)).toEqual(["claude", "claude"]);
    expect(r.out).toContain("Evaluation #1: feature → main (done)");
    expect(r.out).toMatch(/3\/10 {2}No new bugs/);
    expect(r.out).toContain("[No new bugs] Wrong factor (P1 line 4)");
    expect(r.out).toContain("Verification:\n  –/10  f(2) is 4");
    expect(r.out).toMatch(/Page: .*loopreview[\\/]evals[\\/]1[\\/]index\.html\n {6}file:\/\/\//);

    const one = await lr("eval", "--manifest", "manifest.json", "--one-agent", "--runner", "codex", "--model", "o3", "--json");
    expect(one.launch.calls.map((c) => [c.runner, c.model])).toEqual([["codex", "o3"]]);
    expect(JSON.parse(one.out).agents[0].criteria).toHaveLength(CRITERIA.length);

    expect((await lr("list")).out).toMatch(/#2 {2}feature → main {2}done/);
    expect((await lr("show", "1")).out).toContain("Evaluation #1");
    expect((await lr("show", "9")).code).toBe(1);
  });

  it("reads a manifest from a file, its paths relative to it, and prints the items judged weak", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    repo.write("review/manifest.json", JSON.stringify({ task: "Double f.", proofs: [{ title: "f(2) is 4", command: "node f.js 2", output: "4" }], notes: [{ id: "speed", text: "No slower." }], files: [{ path: "log.txt" }] }));
    repo.write("review/log.txt", "log");
    const r = await lr("eval", "--criteria", "intent,bugs", "--one-agent", "--manifest", "review/manifest.json");
    expect(r.code).toBe(0);
    expect(r.launch.calls[0]!.prompt).toContain("- note:speed: No slower.");
    expect(r.out).toContain("What the owner provided, judged weak:");
    expect(r.out).toContain("Verification:\n  6/10  f(2) is 4");
    expect(r.out).toMatch(/6\/10 {2}\[Does the job\] note:speed No slower\./);
    expect((await lr("eval", "--manifest", "nope.json")).err).toContain("Cannot read the manifest");
  });

  it("reads --agent specs and refuses bad ones", () => {
    expect(parseAgent("codex:o3=bugs,security")).toEqual({ runner: "codex", model: "o3", effort: null, criteria: ["bugs", "security"] });
    expect(parseAgent("claude=intent")).toEqual({ runner: "claude", model: null, effort: null, criteria: ["intent"] });
    expect(parseAgent("claude:opus@max=bugs")).toEqual({ runner: "claude", model: "opus", effort: "max", criteria: ["bugs"] });
    expect(parseAgent("codex@high=bugs")).toEqual({ runner: "codex", model: null, effort: "high", criteria: ["bugs"] });
    expect(() => parseAgent("claude")).toThrow(/Invalid/);
    expect(() => parseAgent("claude=speed")).toThrow(/Unknown criterion/);
  });

  it("prepares an evaluation for a human, then waits for it, or runs it from the terminal", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    const prepared = await lr("prepare", "--manifest", "manifest.json");
    expect(prepared.code).toBe(0);
    expect(prepared.out).toContain("Evaluation #1 prepared.\nPage: ");
    const pageFile = prepared.out.split("\n")[1]!.replace("Page: ", "").trim();
    const html = readFileSync(pageFile, "utf8");
    expect(html).toContain('<script id="lr-data" type="application/json">');
    expect(html).toContain("/*app*/");
    expect(JSON.parse(/<script id="lr-data" type="application\/json">(.*?)<\/script>/s.exec(html)![1]!).view.evaluation.agents).toEqual([]);
    expect(prepared.launch.calls).toHaveLength(0);
    expect((await lr("list")).out).toMatch(/#1 {2}feature → main {2}draft/);

    // lr wait gives up when nobody starts it in time.
    let out = "";
    let err = "";
    const waitIo = { cwd: repo.dir, env: {}, assets: ASSETS, out: (s: string) => (out += s), err: (s: string) => (err += s), pollMs: 5 };
    expect(await main(["wait", "1", "--timeout", "0.0001"], waitIo)).toBe(3);
    expect(err).toContain("still waiting for its agents");

    const run = await lr("run", "1", "--agent", "claude:opus@max=bugs", "--agent", "codex=security");
    expect(run.code).toBe(0);
    expect(run.launch.calls.map((c) => [c.runner, c.model, c.effort])).toEqual([["claude", "opus", "max"], ["codex", null, null]]);
    expect(run.out).toContain("agent a1 (claude opus effort max, bugs): done");
    expect((await lr("run", "1", "--criteria", "bugs")).err).toContain("already has its agents");

    out = "";
    expect(await main(["wait", "1"], waitIo)).toBe(0);
    expect(out).toContain("Evaluation #1: feature → main (done)");
    expect((await lr("run", "1", "--effort", "huge")).err).toMatch(/already has its agents|Unknown reasoning level/);
  });

  it("prints its usage", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    expect((await lr("help")).out).toContain("lr eval");
    expect((await lr("help", "manifest")).out).toContain('"decisions"');
    expect((await lr("nope")).code).toBe(2);
  });
});

describe("lr page", () => {
  it("writes the page again, and opens it when asked", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    repo.write("manifest.json", JSON.stringify(MANIFEST));
    await lr("prepare", "--manifest", "manifest.json");
    const r = await lr("page", "1", "--open");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/index\.html\nfile:\/\/\//);
    expect((await lr("page", "7")).err).toContain("not found");
    expect((await lr("wait", "1", "--timeout", "soon")).err).toContain("--timeout takes a number of minutes");
  });
});
