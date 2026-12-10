// The agent skills that come with lr, copied where every harness looks for them:
// .claude/skills (Claude Code) and .agents/skills (Codex, Gemini CLI, OpenCode, Cursor…).
// With them, the Claude Code agent the skill launches the reviewers as: a subagent with only the
// tools a reviewer uses, so that its context holds no other tool.

import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LrError } from "./model.ts";
import { packageRoot } from "./version.ts";

export const SKILLS = ["loopreview"];
/** Skills of earlier versions, removed where lr installs: the one skill is now "loopreview", and the reviewers read the prompt lr brief writes. */
export const RETIRED_SKILLS = ["loopreview-owner", "loopreview-reviewer"];

export const AGENTS = ["lr-reviewer"];

export const skillHomes = (root: string) => [join(root, ".claude", "skills"), join(root, ".agents", "skills")];
export const agentHome = (root: string) => join(root, ".claude", "agents");

/** The folder of this lr's package that holds what it installs, checked by one file it must hold. */
function packageFolder(name: string, file: string): string {
  const root = packageRoot();
  const dir = root ? join(root, name) : null;
  if (!dir || !existsSync(join(dir, file))) throw new LrError(`The ${name} of this lr are missing: reinstall it.`);
  return dir;
}

export const skillsSource = () => packageFolder("skills", join(SKILLS[0]!, "SKILL.md"));
export const agentsSource = () => packageFolder("agents", `${AGENTS[0]!}.md`);

export interface Installed {
  targets: string[];
  written: string[];
  removed: string[];
}

/** Copies the agents into the target, replacing older copies. */
export function installAgents(target: string, src = agentsSource()): string[] {
  mkdirSync(target, { recursive: true });
  return AGENTS.map((name) => {
    const dest = join(target, `${name}.md`);
    cpSync(join(src, `${name}.md`), dest);
    return dest;
  });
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

export const defaultHome = () => homedir();
