import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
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

function run(cwd: string, args: string[], input?: string | Buffer, env?: Record<string, string>): Buffer {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd,
    input,
    env: env ? { ...ENV, ...env } : ENV,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) throw new GitError(`Could not run git: ${r.error.message}`, null, "");
  if (r.status !== 0) {
    const stderr = r.stderr.toString("utf8").trim();
    throw new GitError(`git ${args.join(" ")}: ${stderr || `code ${r.status}`}`, r.status, stderr);
  }
  return r.stdout;
}

export function git(cwd: string, args: string[], input?: string | Buffer, env?: Record<string, string>): string {
  return run(cwd, args, input, env).toString("utf8");
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch (e) {
    if (e instanceof GitError && e.status !== null) return null;
    throw e;
  }
}

export function repoDirs(cwd: string): { root: string; common: string } {
  const out = tryGit(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
  if (out === null) throw new GitError("This folder is not in a git repository.", 128, "");
  const [root = "", common = ""] = out.split("\n").map((l) => l.trim());
  return { root, common };
}

export interface RepoIdentity {
  root: string;
  common: string;
  gitDir: string;
  origin: string | null;
}

export function repoIdentity(cwd: string): RepoIdentity {
  const out = tryGit(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"]);
  if (out === null) throw new GitError("This folder is not in a git repository.", 128, "");
  const [root = "", common = "", gitDir = ""] = out.split("\n").map((l) => l.trim());
  const origin = tryGit(cwd, ["config", "--get", "remote.origin.url"])?.trim() || null;
  return { root, common, gitDir, origin };
}

export function commonDir(cwd: string): string {
  return git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
}

const refs = new AsyncLocalStorage<Map<string, string | null>>();

export function sameRefs<T>(operation: () => T): T {
  return refs.getStore() ? operation() : refs.run(new Map(), operation);
}

export function outsideRefs<T>(work: () => T): T {
  return refs.exit(work);
}

export function revParse(cwd: string, ref: string): string | null {
  if (!ref || ref.startsWith("-")) return null;
  const key = `${cwd}\0${ref}`;
  const seen = refs.getStore();
  if (seen?.has(key)) return seen.get(key)!;
  const out = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const sha = out ? out.trim() : null;
  seen?.set(key, sha);
  return sha;
}

export function mergeBase(cwd: string, a: string, b: string): string {
  const args = ["merge-base", a, b];
  const key = `${cwd}\0${args.join("\0")}`;
  const keep = settledHistory(cwd, a, b);
  if (keep && memo.has(key)) return remember(key, () => "");
  const out = tryGit(cwd, args);
  if (!out) throw new GitError(`No common ancestor between ${a} and ${b}.`, 1, "");
  return keep ? remember(key, () => out.trim()) : out.trim();
}

/**
 * The commits the base branch stands for: the local branch and its remote-tracking branch (the upstream,
 * or `<remote>/<base>` on each remote when the branch has none or does not exist locally). Duplicates are
 * dropped; the local one comes first.
 */
export function baseCommits(cwd: string, base: string): string[] {
  if (!base || base.startsWith("-")) return [];
  const key = `${cwd}\0base\0${base}`;
  const seen = refs.getStore();
  if (seen?.has(key)) return seen.get(key)?.split(" ").filter(Boolean) ?? [];
  const out = base.startsWith("refs/")
    ? ""
    : (tryGit(cwd, ["for-each-ref", "--format=%(refname) %(objectname) %(upstream)", `refs/heads/${base}`, `refs/remotes/*/${base}`]) ?? "");
  const found = new Map<string, { sha: string; upstream: string }>();
  for (const line of out.split("\n")) {
    const [name, sha, upstream = ""] = line.trim().split(" ");
    if (name && sha) found.set(name, { sha, upstream });
  }
  const local = found.get(`refs/heads/${base}`);
  const shas = [local?.sha ?? revParse(cwd, base)];
  if (local?.upstream) shas.push(found.get(local.upstream)?.sha ?? revParse(cwd, local.upstream));
  else for (const [name, b] of found) if (name === `refs/remotes/${name.split("/")[2]}/${base}`) shas.push(b.sha);
  const list = [...new Set(shas.filter((s): s is string => !!s))];
  seen?.set(key, list.join(" "));
  return list;
}

/**
 * The base of the diff between `base` and `headSha`: of the merge-bases of the head with the base's
 * commits ({@link baseCommits}), the one that leaves the fewest commits to review. A branch that merged
 * `origin/main` while the local `main` is behind does not show `origin/main`'s commits as its own.
 * Null when no commit of the base is known; throws when none shares history with the head.
 */
export function diffBase(cwd: string, base: string, headSha: string): string | null {
  const bases = new Set<string>();
  let unrelated: unknown = null;
  for (const sha of baseCommits(cwd, base)) {
    try {
      bases.add(mergeBase(cwd, sha, headSha));
    } catch (e) {
      unrelated ??= e;
    }
  }
  if (!bases.size && unrelated) throw unrelated;
  if (bases.size < 2) return [...bases][0] ?? null;
  const left = (mb: string) => countCommits(cwd, mb, headSha) ?? Infinity;
  return [...bases].reduce((a, b) => (left(b) < left(a) ? b : a));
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

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const memo = new Map<string, unknown>();
const MEMO_MAX = 200;
function remember<T>(key: string, compute: () => T): T {
  if (memo.has(key)) {
    const v = memo.get(key) as T;
    memo.delete(key);
    memo.set(key, v);
    return v;
  }
  const v = compute();
  memo.set(key, v);
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
  return v;
}
const immutable = (...shas: string[]) => shas.every((s) => FULL_SHA.test(s));

const shallowFiles = new Map<string, string | null>();
function shallow(cwd: string): boolean {
  if (!shallowFiles.has(cwd)) {
    const common = tryGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    shallowFiles.set(cwd, common ? join(common.trim(), "shallow") : null);
  }
  const file = shallowFiles.get(cwd);
  return file === null || file === undefined || existsSync(file);
}
const settledHistory = (cwd: string, ...shas: string[]) => immutable(...shas) && !shallow(cwd);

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
  return immutable(from, to) ? remember(`${cwd}\0${args.join("\0")}`, () => git(cwd, args)) : git(cwd, args);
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

const lineCounts = new Map<string, number>();
export function blobLineCounts(cwd: string, blobs: string[]): Map<string, number> {
  const res = new Map<string, number>();
  const all = [...new Set(blobs.filter((b) => b && !/^0+$/.test(b)))];
  const wanted: string[] = [];
  for (const b of all) {
    const n = FULL_SHA.test(b) ? lineCounts.get(`${cwd}\0${b}`) : undefined;
    if (n === undefined) wanted.push(b);
    else res.set(b, n);
  }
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
    if (FULL_SHA.test(sha)) {
      lineCounts.set(`${cwd}\0${sha}`, count);
      if (lineCounts.size > 20000) lineCounts.delete(lineCounts.keys().next().value!);
    }
  }
  return res;
}

export function commitsBetween(cwd: string, from: string, to: string): CommitInfo[] {
  const args = ["log", "--format=%H%x09%s%x09%an%x09%aI", `${from}..${to}`];
  const out = settledHistory(cwd, from, to) ? remember(`${cwd}\0${args.join("\0")}`, () => git(cwd, args)) : git(cwd, args);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, subject, author, at] = l.split("\t");
      return { sha: sha!, subject: subject!, author: author!, at: at! };
    });
}

export function countCommits(cwd: string, from: string, to: string): number | null {
  const args = ["rev-list", "--count", `${from}..${to}`];
  const key = `${cwd}\0${args.join("\0")}`;
  const keep = settledHistory(cwd, from, to);
  if (keep && memo.has(key)) return remember(key, () => 0);
  const out = tryGit(cwd, args);
  if (out === null) return null;
  const n = Number(out.trim());
  return keep ? remember(key, () => n) : n;
}

export function isAncestor(cwd: string, a: string, b: string): boolean {
  const args = ["merge-base", "--is-ancestor", a, b];
  const key = `${cwd}\0${args.join("\0")}`;
  const keep = settledHistory(cwd, a, b);
  if (keep && memo.has(key)) return remember(key, () => false);
  let yes: boolean;
  try {
    git(cwd, args);
    yes = true;
  } catch (e) {
    if (!(e instanceof GitError) || e.status === null) throw e;
    if (e.status !== 1) return false;
    yes = false;
  }
  return keep ? remember(key, () => yes) : yes;
}

const knownCommits = new Set<string>();
export function hasCommit(cwd: string, sha: string): boolean {
  if (!/^[0-9a-f]{4,64}$/.test(sha)) return false;
  const key = `${cwd}\0${sha}`;
  if (knownCommits.has(key)) return true;
  const ok = tryGit(cwd, ["cat-file", "-e", `${sha}^{commit}`]) !== null;
  if (ok && FULL_SHA.test(sha)) {
    knownCommits.add(key);
    if (knownCommits.size > 20000) knownCommits.clear();
  }
  return ok;
}

export function branchesContaining(cwd: string, sha: string): string[] {
  if (!hasCommit(cwd, sha)) return [];
  const out = tryGit(cwd, ["for-each-ref", "--contains", sha, "refs/heads", "--format=%(refname:short)"]);
  return (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

export function refsContaining(cwd: string, sha: string, prefixes: string[]): string[] {
  if (!hasCommit(cwd, sha)) return [];
  const out = tryGit(cwd, ["for-each-ref", "--contains", sha, "--format=%(refname)", ...prefixes]);
  return (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

export function reflog(cwd: string, ref: string): string[] {
  const out = tryGit(cwd, ["reflog", "show", "--format=%H", ref, "--"]);
  return (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

export function remotes(cwd: string): string[] {
  return git(cwd, ["remote"]).split("\n").map((l) => l.trim()).filter(Boolean);
}

export function configValue(cwd: string, key: string): string | null {
  const out = tryGit(cwd, ["config", "--get", key]);
  return out?.trim() || null;
}

export function readRef(cwd: string, ref: string): string | null {
  const out = tryGit(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  return out ? out.trim() : null;
}

export function catBlobs(cwd: string, shas: string[]): Map<string, Buffer> {
  const res = new Map<string, Buffer>();
  const wanted = [...new Set(shas)];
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
    res.set(sha, Buffer.from(out.subarray(pos, pos + size)));
    pos += size + 1;
  }
  return res;
}

export function existingObjects(cwd: string, shas: string[]): Set<string> {
  const wanted = [...new Set(shas)];
  if (!wanted.length) return new Set();
  const out = git(cwd, ["cat-file", "--batch-check"], wanted.join("\n") + "\n");
  const res = new Set<string>();
  for (const l of out.split("\n")) {
    const m = /^([0-9a-f]+) (\w+) \d+$/.exec(l);
    if (m && m[2] !== "missing") res.add(m[1]!);
  }
  return res;
}
