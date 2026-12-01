// The agent skills that come with lr, copied where every harness looks for them:
// .claude/skills (Claude Code) and .agents/skills (Codex, Gemini CLI, OpenCode, Cursor…).

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LrError } from "./model.ts";
import { configDir } from "./projects.ts";
import { packageRoot } from "./version.ts";

export const SKILLS = ["loopreview"];
/** Skills of earlier versions, removed where lr installs: the one skill is now "loopreview", and LoopReview launches the reviewers itself. */
export const RETIRED_SKILLS = ["loopreview-owner", "loopreview-reviewer"];

export const skillHomes = (root: string) => [join(root, ".claude", "skills"), join(root, ".agents", "skills")];

export function skillsSource(): string {
  const root = packageRoot();
  const dir = root ? join(root, "skills") : null;
  if (!dir || !existsSync(join(dir, SKILLS[0]!, "SKILL.md"))) throw new LrError("The skills of this lr are missing: reinstall it.");
  return dir;
}

export interface Installed {
  targets: string[];
  written: string[];
  removed: string[];
}

/** Copies the skills into each target, replacing older copies, and removes the retired ones. */
export function installSkills(targets: string[], src = skillsSource()): Installed {
  const written: string[] = [];
  const removed: string[] = [];
  for (const target of targets) {
    mkdirSync(target, { recursive: true });
    for (const name of SKILLS) {
      const dest = join(target, name);
      rmSync(dest, { recursive: true, force: true });
      cpSync(join(src, name), dest, { recursive: true });
      written.push(join(dest, "SKILL.md"));
    }
    for (const name of RETIRED_SKILLS) {
      const dest = join(target, name);
      if (!existsSync(dest)) continue;
      rmSync(dest, { recursive: true, force: true });
      removed.push(dest);
    }
  }
  return { targets, written, removed };
}

/** Where the skills were installed before, so that an update reinstalls them there. */
export function rememberedTargets(env: Record<string, string | undefined>): string[] {
  try {
    const d = JSON.parse(readFileSync(join(configDir(env), "skills.json"), "utf8")) as { targets?: unknown };
    return Array.isArray(d.targets) ? d.targets.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export function rememberTargets(env: Record<string, string | undefined>, targets: string[]): void {
  const all = [...new Set([...rememberedTargets(env), ...targets])];
  const dir = configDir(env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "skills.json"), JSON.stringify({ targets: all }, null, 1));
}

export const defaultHome = () => homedir();
