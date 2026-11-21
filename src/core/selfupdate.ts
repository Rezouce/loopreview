import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { PACKAGE, parseVersion } from "./update.ts";

type Env = Record<string, string | undefined>;

export interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

/** Runs a command and waits for it to end (tests replace it: no real command runs). */
export type Exec = (cmd: string, args: string[], opts: { env: Env; shell?: boolean }) => ExecResult;

export const runCommand: Exec = (cmd, args, opts) => {
  const res = spawnSync(cmd, args, { env: opts.env, shell: opts.shell, encoding: "utf8", windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error as NodeJS.ErrnoException | undefined };
};

/** Fixed npm arguments: no text from the user goes through the shell. */
const SAFE_ARG = /^[\w@./=-]+$/;

/**
 * npm from the PATH. On Windows it is `npm.cmd`, which only runs through the shell: the whole line
 * is written out (Node does not quote arguments passed with `shell`, and advises against it), hence
 * the closed list of allowed characters (constants, in practice).
 */
export function npm(exec: Exec, args: string[], env: Env): ExecResult {
  for (const a of args) if (!SAFE_ARG.test(a)) throw new Error(`npm argument rejected: ${a}`);
  if (process.platform === "win32") return exec(["npm.cmd", ...args].join(" "), [], { env, shell: true });
  return exec("npm", args, { env });
}

export type InstallMode =
  | { kind: "global"; root: string; npmRoot: string }
  | { kind: "dev"; root: string }
  | { kind: "local"; root: string; npmRoot: string };

const real = (p: string) => {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
};
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * Install mode of the running copy of lr (`root`: the folder of its package.json).
 * - dev: a clone (git folder), or a copy outside any node_modules (`npm link` points to the clone:
 *   Node runs the real file, not the link);
 * - global: the loopreview folder of `npm root -g`;
 * - local: a node_modules of a project or of the npx cache, which `npm install -g` would not update.
 */
export function installMode(root: string, exec: Exec, env: Env): InstallMode {
  const dir = real(root);
  if (existsSync(join(dir, ".git"))) return { kind: "dev", root: dir };
  if (!dir.split(sep).some((part) => part.toLowerCase() === "node_modules")) return { kind: "dev", root: dir };
  const res = npm(exec, ["root", "-g"], env);
  if (res.error?.code === "ENOENT") throw new Error("npm was not found in the PATH: install Node.js (with npm), then try again.");
  if (res.error) throw new Error(`Could not run npm: ${res.error.message}`);
  if (res.status !== 0) throw new Error(`npm root -g failed: ${res.stderr.trim() || `code ${res.status}`}`);
  const npmRoot = res.stdout.trim().split(/\r?\n/).pop()!.trim();
  if (npmRoot && same(real(join(npmRoot, PACKAGE)), dir)) return { kind: "global", root: dir, npmRoot };
  return { kind: "local", root: dir, npmRoot };
}

/** Failure message of an npm call. */
export function npmFailure(res: ExecResult): string {
  if (res.error?.code === "ENOENT") return "npm was not found in the PATH";
  if (res.error) return res.error.message;
  return res.stderr.trim() || res.stdout.trim() || `code ${res.status}`;
}

/**
 * Latest version as seen by npm itself (`npm view loopreview@latest version`): same registry, same
 * proxy and same authentication (.npmrc) as the install that follows.
 */
export function npmLatest(exec: Exec, env: Env): string {
  const res = npm(exec, ["view", `${PACKAGE}@latest`, "version"], env);
  if (res.error || res.status !== 0) throw new Error(`npm view ${PACKAGE}@latest version failed: ${npmFailure(res)}`);
  const version = res.stdout.trim().split(/\r?\n/).pop()?.trim().replace(/^['"]|['"]$/g, "") ?? "";
  if (!parseVersion(version)) throw new Error(`npm view ${PACKAGE}@latest version: unexpected response (${res.stdout.trim() || "empty"})`);
  return version;
}

/** The binary installed by npm, to run after the update (not the code already in memory). */
export function installedBin(npmRoot: string): string {
  return join(npmRoot, PACKAGE, "dist", "lr.js");
}
