// Starts an agent CLI headless in its own disposable checkout, and returns its structured answer.
// The agent can run the project's tools there (install, tests, build); it is told not to commit,
// push or touch anything outside its checkout. Neither runner is sandboxed: Codex's sandbox runs
// commands without the user's PATH on Windows, so the project's tools would not be found.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunnerId } from "./model.ts";
import { extractJson } from "./prompt.ts";

export interface LaunchSpec {
  runner: RunnerId;
  model: string | null;
  /** Reasoning level; null keeps the runner's default. */
  effort: string | null;
  /** The checkout the agent reads. */
  cwd: string;
  /** The folder of the files the owner attached (screenshots, documents), outside the checkout; null without any. */
  attachments: string | null;
  /** The attached images, to show the agent. */
  images: string[];
  prompt: string;
  schema: object;
  /** A folder of this run for temporary files. */
  workDir: string;
  log: (text: string) => void;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface LaunchResult {
  output: unknown;
  costUsd: number | null;
}

export type Launch = (spec: LaunchSpec) => Promise<LaunchResult>;

export const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

/** Remote URL prefixes an agent may not push to: every push to them is rewritten to a URL git cannot reach. */
const PUSH_PREFIXES = ["https://", "http://", "ssh://", "git://", "git@", "file://"];

/**
 * Environment variables that make git refuse to push, whatever the agent runs: each remote URL is
 * rewritten for push only (url.<x>.pushInsteadOf), through git's GIT_CONFIG_* variables, which add
 * to the ones already set.
 */
export function noPushEnv(env: Record<string, string | undefined>): Record<string, string> {
  const from = Number(env.GIT_CONFIG_COUNT) || 0;
  const out: Record<string, string> = { GIT_CONFIG_COUNT: String(from + PUSH_PREFIXES.length) };
  PUSH_PREFIXES.forEach((prefix, i) => {
    out[`GIT_CONFIG_KEY_${from + i}`] = "url.lr-push-blocked:.pushInsteadOf";
    out[`GIT_CONFIG_VALUE_${from + i}`] = prefix;
  });
  return out;
}

/** The agent reads and searches the code, runs commands (tests, builds…) and may write in its checkout. */
const CLAUDE_TOOLS = ["Read", "Grep", "Glob", "Bash", "Edit", "Write"];

function killTree(pid: number) {
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
  else
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }
}

function run(cmd: string, args: string[], spec: LaunchSpec): Promise<string> {
  return new Promise((resolve, reject) => {
    spec.log(`$ ${cmd} ${args.map((a) => (a.length > 120 ? `${a.slice(0, 117)}...` : a)).join(" ")}\n`);
    let child;
    try {
      child = spawn(cmd, args, {
        cwd: spec.cwd,
        env: { ...process.env, ...noPushEnv(process.env) },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch (e) {
      return reject(new Error(`Could not start ${cmd}: ${(e as Error).message}`));
    }
    let out = "";
    let stopped: string | null = null;
    const stop = (why: string) => {
      stopped ??= why;
      if (child.pid) killTree(child.pid);
    };
    const timer = setTimeout(() => stop(`The agent took longer than ${Math.round(spec.timeoutMs / 60000)} minutes.`), spec.timeoutMs);
    const onAbort = () => stop("Cancelled.");
    spec.signal.addEventListener("abort", onAbort);
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
      spec.log(d.toString("utf8"));
    });
    child.stderr.on("data", (d: Buffer) => spec.log(d.toString("utf8")));
    child.stdin.on("error", () => {});
    child.stdin.end(spec.prompt);
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      spec.signal.removeEventListener("abort", onAbort);
      reject(new Error(e.code === "ENOENT" ? `${cmd} is not installed or not on the PATH.` : `${cmd}: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      spec.signal.removeEventListener("abort", onAbort);
      if (stopped) reject(new Error(stopped));
      else if (code !== 0) reject(new Error(`${cmd} exited with code ${code}. See the log.`));
      else resolve(out);
    });
  });
}

async function claude(spec: LaunchSpec): Promise<LaunchResult> {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--json-schema",
    JSON.stringify(spec.schema),
    "--permission-mode",
    "acceptEdits",
    "--disallowedTools",
    "Bash(git push:*)",
    "--allowedTools",
    ...CLAUDE_TOOLS,
  ];
  if (spec.model) args.push("--model", spec.model);
  if (spec.effort) args.push("--effort", spec.effort);
  // Claude reads the attached files (images included) with its Read tool, from their folder.
  if (spec.attachments) args.push("--add-dir", spec.attachments);
  const out = await run(process.env.LR_CLAUDE || "claude", args, spec);
  const res = extractJson(out) as { is_error?: boolean; result?: string; structured_output?: unknown; total_cost_usd?: number };
  if (res.is_error) throw new Error(`Claude Code failed: ${res.result ?? "no detail"}`);
  const output = res.structured_output ?? extractJson(res.result ?? "");
  return { output, costUsd: typeof res.total_cost_usd === "number" ? res.total_cost_usd : null };
}

async function codex(spec: LaunchSpec): Promise<LaunchResult> {
  const schemaFile = join(spec.workDir, "schema.json");
  const lastFile = join(spec.workDir, "last-message.txt");
  writeFileSync(schemaFile, JSON.stringify(spec.schema));
  writeFileSync(lastFile, "");
  const args = ["exec", ...spec.images.flatMap((img) => ["--image", img]), "--dangerously-bypass-approvals-and-sandbox", "--skip-git-repo-check", "--ephemeral", "-C", spec.cwd, "--output-schema", schemaFile, "-o", lastFile];
  if (spec.model) args.push("-m", spec.model);
  if (spec.effort) args.push("-c", `model_reasoning_effort="${spec.effort}"`);
  args.push("-");
  await run(process.env.LR_CODEX || "codex", args, spec);
  return { output: extractJson(readFileSync(lastFile, "utf8")), costUsd: null };
}

export const launchAgent: Launch = (spec) => (spec.runner === "codex" ? codex(spec) : claude(spec));
