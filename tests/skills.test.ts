import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main, USAGE } from "../src/cli/main.ts";
import { MANIFEST_HELP } from "../src/cli/manifest-help.ts";

let home = "";
afterEach(() => {
  // A test that makes no home of its own, run alone, leaves none to remove.
  if (home) rmSync(home, { recursive: true, force: true });
  home = "";
});

describe("lr install-skills", () => {
  it("installs the loopreview skill for every harness, removes the retired skills", async () => {
    home = mkdtempSync(join(tmpdir(), "lr-skills-"));
    const old = join(home, ".claude", "skills", "loopreview-reviewer");
    const owner = join(home, ".agents", "skills", "loopreview-owner");
    for (const d of [old, owner]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "SKILL.md"), "old");
    }
    let out = "";
    const code = await main(["install-skills"], { cwd: home, env: { LR_HOME: join(home, ".lr") }, home, out: (s) => (out += s), err: (s) => (out += s) });
    expect(code).toBe(0);
    for (const h of [".claude", ".agents"]) expect(readFileSync(join(home, h, "skills", "loopreview", "SKILL.md"), "utf8").replace(/\r\n/g, "\n")).toContain("name: loopreview\n");
    expect(existsSync(old)).toBe(false);
    expect(existsSync(owner)).toBe(false);
    expect(out).toContain("Retired skills removed");
    const agent = readFileSync(join(home, ".claude", "agents", "lr-reviewer.md"), "utf8").replace(/\r\n/g, "\n");
    expect(agent).toContain("name: lr-reviewer\n");
    expect(agent).toMatch(/^tools: Bash, PowerShell, Read, Grep, Glob, Write, Edit, Skill$/m);
  });

  it("installs the skill and the agent in the project with --local", async () => {
    home = mkdtempSync(join(tmpdir(), "lr-skills-"));
    const project = join(home, "project");
    mkdirSync(project);
    const code = await main(["install-skills", "--local"], { cwd: project, env: { LR_HOME: join(home, ".lr") }, home, out: () => {}, err: () => {} });
    expect(code).toBe(0);
    expect(existsSync(join(project, ".claude", "agents", "lr-reviewer.md"))).toBe(true);
    expect(existsSync(join(project, ".claude", "skills", "loopreview", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("installs only the skill with --dir", async () => {
    home = mkdtempSync(join(tmpdir(), "lr-skills-"));
    const code = await main(["install-skills", "--dir", "d"], { cwd: home, env: { LR_HOME: join(home, ".lr") }, home, out: () => {}, err: () => {} });
    expect(code).toBe(0);
    expect(existsSync(join(home, "d", "loopreview", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".claude", "agents"))).toBe(false);
  });

  it("publishes the skills and the agents it installs", () => {
    home = mkdtempSync(join(tmpdir(), "lr-skills-"));
    const files: string[] = JSON.parse(readFileSync("package.json", "utf8")).files;
    expect(files).toEqual(expect.arrayContaining(["skills", "agents"]));
  });

  it("ships a skill that uses the commands lr has", () => {
    home = mkdtempSync(join(tmpdir(), "lr-skills-"));
    const skill = readFileSync("skills/loopreview/SKILL.md", "utf8");
    expect(skill).toContain("lr analyze --manifest");
    expect(skill).toContain("lr brief --agent");
    expect(skill).toContain("`lr-reviewer`");
    expect(skill).not.toMatch(/lr (brief|show|page) <id>/);
    // Every command the skill names is one lr has.
    const named = new Set([...skill.matchAll(/lr ([a-z-]+)/g)].map((m) => m[1]!));
    for (const cmd of named) expect(USAGE, cmd).toContain(`lr ${cmd}`);
    expect(MANIFEST_HELP).toContain('"acceptance_criteria"');
  });

  it("ships a skill description that Codex reads whole", () => {
    const skill = readFileSync("skills/loopreview/SKILL.md", "utf8");
    const description = /^description: (.*)$/m.exec(skill)?.[1] ?? "";
    expect(description).not.toBe("");
    // Codex cuts a skill's description after 1024 characters.
    expect(description.length).toBeLessThanOrEqual(1024);
  });

  it("ships a skill that turns align into analyze, impact, then verify until no verify remark is open, whatever its verdict", () => {
    const skill = readFileSync("skills/loopreview/SKILL.md", "utf8");
    const row = skill.split("\n").find((l) => l.startsWith('| "aligne ma branche"')) ?? "";
    expect(row).toContain("| analyze, impact, then verify in a loop until a pass leaves no verify remark open, answering verify's remarks between passes |");
    // The loop stops on the remarks, not on verify's verdict: a dispute accepted closes a remark.
    expect(skill).toMatch(/"Align" carries its own condition: verify loops until a pass leaves none of its remarks\s+open/);
    expect(skill).toMatch(/1\. \*\*Check its condition\*\* with `lr show`: verify's open remarks/);
  });
});
