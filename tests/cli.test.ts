import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, parseAgent } from "../src/cli/main.ts";
import { fakeLaunch, featureRepo, MANIFEST, type Repo } from "./helpers.ts";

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
  const code = await main(argv, { cwd: repo.dir, env: { LR_HOME: home }, out: (s) => (out += s), err: (s) => (err += s), launch });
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
    expect(r.out).toContain("/e/1");

    const one = await lr("eval", "--manifest", "manifest.json", "--one-agent", "--runner", "codex", "--model", "o3", "--json");
    expect(one.launch.calls.map((c) => [c.runner, c.model])).toEqual([["codex", "o3"]]);
    expect(JSON.parse(one.out).agents[0].criteria).toHaveLength(6);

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
    expect(parseAgent("codex:o3=bugs,security")).toEqual({ runner: "codex", model: "o3", criteria: ["bugs", "security"] });
    expect(parseAgent("claude=intent")).toEqual({ runner: "claude", model: null, criteria: ["intent"] });
    expect(() => parseAgent("claude")).toThrow(/Invalid/);
    expect(() => parseAgent("claude=speed")).toThrow(/Unknown criterion/);
  });

  it("prints its usage", async () => {
    repo = featureRepo();
    home = mkdtempSync(join(tmpdir(), "lr-home-"));
    expect((await lr("help")).out).toContain("lr eval");
    expect((await lr("help", "manifest")).out).toContain('"decisions"');
    expect((await lr("nope")).code).toBe(2);
  });
});
