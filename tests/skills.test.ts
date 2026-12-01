import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/cli/main.ts";
import { MANIFEST_HELP } from "../src/cli/manifest-help.ts";

let home: string;
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("lr install-skills", () => {
  it("installs the loopreview skill for every harness, removes the retired skills, and remembers where", async () => {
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
    for (const h of [".claude", ".agents"]) expect(readFileSync(join(home, h, "skills", "loopreview", "SKILL.md"), "utf8")).toContain("name: loopreview\n");
    expect(existsSync(old)).toBe(false);
    expect(existsSync(owner)).toBe(false);
    expect(out).toContain("Retired skills removed");
    expect(JSON.parse(readFileSync(join(home, ".lr", "skills.json"), "utf8")).targets).toEqual([join(home, ".claude", "skills"), join(home, ".agents", "skills")]);
  });

  it("ships a skill that uses the commands lr has", () => {
    home = mkdtempSync(join(tmpdir(), "lr-skills-"));
    const skill = readFileSync("skills/loopreview/SKILL.md", "utf8");
    expect(skill).toContain("lr eval --manifest");
    expect(skill).not.toMatch(/lr (publish|resume|start-reviewing)/);
    expect(MANIFEST_HELP).toContain('"proofs"');
  });
});
