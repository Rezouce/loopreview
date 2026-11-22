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

export type Exec = (cmd: string, args: string[], opts: { env: Env; shell?: boolean }) => ExecResult;

export const runCommand: Exec = (cmd, args, opts) => {
  const res = spawnSync(cmd, args, { env: opts.env, shell: opts.shell, encoding: "utf8", windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error as NodeJS.ErrnoException | undefined };
};

const SAFE_ARG = /^[\w@./=-]+$/;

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

export function npmFailure(res: ExecResult): string {
  if (res.error?.code === "ENOENT") return "npm was not found in the PATH";
  if (res.error) return res.error.message;
  return res.stderr.trim() || res.stdout.trim() || `code ${res.status}`;
}

export function npmLatest(exec: Exec, env: Env): string {
  const res = npm(exec, ["view", `${PACKAGE}@latest`, "version"], env);
  if (res.error || res.status !== 0) throw new Error(`npm view ${PACKAGE}@latest version failed: ${npmFailure(res)}`);
  const version = res.stdout.trim().split(/\r?\n/).pop()?.trim().replace(/^['"]|['"]$/g, "") ?? "";
  if (!parseVersion(version)) throw new Error(`npm view ${PACKAGE}@latest version: unexpected response (${res.stdout.trim() || "empty"})`);
  return version;
}

export function installedBin(npmRoot: string): string {
  return join(npmRoot, PACKAGE, "dist", "lr.js");
}
