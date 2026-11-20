import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import type { CommitInfo } from "./model.ts";

export class GitError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

function run(cwd: string, args: string[], input?: string | Buffer): Buffer {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd,
    input,
    env: ENV,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) throw new GitError(`Impossible de lancer git : ${r.error.message}`, null, "");
  if (r.status !== 0) {
    const stderr = r.stderr.toString("utf8").trim();
    throw new GitError(`git ${args.join(" ")} : ${stderr || `code ${r.status}`}`, r.status, stderr);
  }
  return r.stdout;
}

export function git(cwd: string, args: string[], input?: string): string {
  return run(cwd, args, input).toString("utf8");
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch (e) {
    if (e instanceof GitError && e.status !== null) return null;
    throw e;
  }
}

export function repoRoot(cwd: string): string {
  const out = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (out === null) throw new GitError("Ce dossier n'est pas dans un dépôt git.", 128, "");
  return out.trim();
}

/** Dossier git commun à tous les worktrees : les revues y sont partagées. */
export function commonDir(cwd: string): string {
  return git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
}

export function revParse(cwd: string, ref: string): string | null {
  if (!ref || ref.startsWith("-")) return null;
  const out = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return out ? out.trim() : null;
}

export function mergeBase(cwd: string, a: string, b: string): string {
  const out = tryGit(cwd, ["merge-base", a, b]);
  if (!out) throw new GitError(`Aucun ancêtre commun entre ${a} et ${b}.`, 1, "");
  return out.trim();
}

export function currentBranch(cwd: string): string | null {
  const out = tryGit(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return out ? out.trim() : null;
}

export interface BranchInfo {
  name: string;
  sha: string;
  date: string;
}

export function branches(cwd: string): BranchInfo[] {
  const out = git(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)%09%(objectname)%09%(committerdate:iso-strict)",
    "refs/heads",
  ]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [name, sha, date] = l.split("\t");
      return { name: name!, sha: sha!, date: date! };
    });
}

/** Tête de chaque branche locale, en un seul appel. */
export function branchHeads(cwd: string): Map<string, string> {
  return new Map(branches(cwd).map((b) => [b.name, b.sha]));
}

export function defaultBase(cwd: string): string | null {
  const origin = tryGit(cwd, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  if (origin) {
    const name = origin.trim().replace(/^origin\//, "");
    if (revParse(cwd, name)) return name;
  }
  for (const name of ["main", "master", "develop", "trunk"]) if (revParse(cwd, name)) return name;
  return null;
}

export function userName(cwd: string): string {
  const out = tryGit(cwd, ["config", "user.name"]);
  return out?.trim() || userInfo().username;
}

export function diff(cwd: string, from: string, to: string, opts: { context?: number; paths?: string[] } = {}): string {
  const args = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--full-index",
    "--find-renames",
    `-U${opts.context ?? 3}`,
    from,
    to,
  ];
  if (opts.paths?.length) args.push("--", ...opts.paths);
  return git(cwd, args);
}

export function showFile(cwd: string, sha: string, path: string): string | null {
  return tryGit(cwd, ["show", `${sha}:${path}`]);
}

export function fileLines(content: string): string[] {
  if (content === "") return [];
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** Nombre de lignes de plusieurs blobs, en un seul processus git. */
export function blobLineCounts(cwd: string, blobs: string[]): Map<string, number> {
  const res = new Map<string, number>();
  const wanted = [...new Set(blobs.filter((b) => b && !/^0+$/.test(b)))];
  if (!wanted.length) return res;
  const out = run(cwd, ["cat-file", "--batch"], wanted.join("\n") + "\n");
  let pos = 0;
  for (const sha of wanted) {
    const nl = out.indexOf(10, pos);
    if (nl < 0) break;
    const header = out.subarray(pos, nl).toString("utf8");
    pos = nl + 1;
    const m = /^([0-9a-f]+) \w+ (\d+)$/.exec(header);
    if (!m) continue;
    const size = Number(m[2]);
    const body = out.subarray(pos, pos + size);
    pos += size + 1;
    let count = 0;
    for (const byte of body) if (byte === 10) count++;
    if (size > 0 && body[size - 1] !== 10) count++;
    res.set(sha, count);
  }
  return res;
}

export function commitsBetween(cwd: string, from: string, to: string): CommitInfo[] {
  const out = git(cwd, ["log", "--format=%H%x09%s%x09%an%x09%aI", `${from}..${to}`]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, subject, author, at] = l.split("\t");
      return { sha: sha!, subject: subject!, author: author!, at: at! };
    });
}

export function countCommits(cwd: string, from: string, to: string): number | null {
  const out = tryGit(cwd, ["rev-list", "--count", `${from}..${to}`]);
  return out === null ? null : Number(out.trim());
}

export function isAncestor(cwd: string, a: string, b: string): boolean {
  return tryGit(cwd, ["merge-base", "--is-ancestor", a, b]) !== null;
}
