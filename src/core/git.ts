import { AsyncLocalStorage } from "node:async_hooks";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { userInfo } from "node:os";
import { randomUUID } from "node:crypto";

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

export interface GitOptions {
  input?: string | Buffer;
  /** Added to the environment, such as GIT_INDEX_FILE for a temporary index. */
  env?: Record<string, string>;
}

/**
 * The git commands that only read, whose answer a command can keep: a git process costs 20 to 30 ms
 * on Windows, and one lr command reads the same refs and config dozens of times. Any other command
 * may write (a ref, the config, a worktree), so it empties what was kept.
 */
function onlyReads(args: string[]): boolean {
  const [cmd, ...rest] = args;
  switch (cmd) {
    case "rev-parse":
    case "merge-base":
    case "rev-list":
    case "for-each-ref":
    case "ls-tree":
    case "cat-file":
    case "log":
    case "diff":
    case "check-ref-format":
      return true;
    case "config":
      return rest[0] === "--get" || rest[0] === "--get-all";
    case "symbolic-ref":
      // With a second name, symbolic-ref sets the ref.
      return rest.filter((a) => !a.startsWith("-")).length === 1;
    case "remote":
      return rest.length === 0;
    case "worktree":
      return rest[0] === "list";
    default:
      return false;
  }
}

/** What git answered to the reads of the current command, by folder and arguments: its output, or the error it ended with. */
const kept = new AsyncLocalStorage<Map<string, Buffer | GitError>>();

/**
 * Runs `fn` keeping what git answers to its reads, so that a read asked again is not run again; a
 * command that may write empties what was kept. `fn` sees the refs and the config as they were when
 * it first read them, unless it writes: changes made meanwhile by others (the user, an agent,
 * another lr) are not seen, so `fn` must be one short command, never one that waits for a change.
 * Inside another such run, `fn` shares what it keeps.
 */
export function keepingReads<T>(fn: () => T): T {
  return kept.getStore() ? fn() : kept.run(new Map(), fn);
}

/** Git's output as bytes, for a diff that must be written back exactly, whatever its files' encoding. */
export function gitBytes(cwd: string, args: string[], options: GitOptions = {}): Buffer {
  const reads = kept.getStore();
  if (!reads) return runGit(cwd, args, options);
  // A read under another index or with an input is not the repository's.
  if (options.input !== undefined || options.env || !onlyReads(args)) {
    reads.clear();
    return runGit(cwd, args, options);
  }
  const key = `${cwd}\0${args.join("\0")}`;
  let answer = reads.get(key);
  if (!answer) {
    try {
      answer = runGit(cwd, args, options);
    } catch (e) {
      // Git could not start: nothing to keep.
      if (!(e instanceof GitError) || e.status === null) throw e;
      answer = e;
    }
    reads.set(key, answer);
  }
  if (answer instanceof GitError) throw answer;
  return answer;
}

function runGit(cwd: string, args: string[], options: GitOptions): Buffer {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd,
    input: options.input,
    env: options.env ? { ...ENV, ...options.env } : ENV,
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

export function git(cwd: string, args: string[], options: GitOptions = {}): string {
  return gitBytes(cwd, args, options).toString("utf8");
}

/** Runs neither the repository's hooks nor its file system monitor: LoopReview's own checkouts, indexes and commits are not the user's. */
export const NO_HOOKS = ["-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`, "-c", "core.fsmonitor=false"];

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch (e) {
    if (e instanceof GitError && e.status !== null) return null;
    throw e;
  }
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

/** The path of every file and submodule a commit holds, from the root of the repository: no folder. */
/** The regular files (no link, no folder, no submodule) of `git ls-tree -z` output: each blob with its path. */
export function regularFiles(lsTree: string): { blob: string; path: string }[] {
  return lsTree.split("\0").flatMap((entry) => {
    const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    return match ? [{ blob: match[1]!, path: match[2]! }] : [];
  });
}

export function trackedPaths(cwd: string, sha: string): Set<string> {
  // ls-tree reads the tree only: a submodule's commit, which is not in this repository, is listed too.
  return new Set((tryGit(cwd, ["ls-tree", "-r", "-z", "--name-only", sha]) ?? "").split("\0").filter(Boolean));
}

/** A file's text at a commit, or null when the commit holds no such file (a folder, a submodule). */
export function fileAt(cwd: string, sha: string, path: string): string | null {
  try {
    return git(cwd, ["cat-file", "blob", `${sha}:${path}`]);
  } catch (e) {
    if (e instanceof GitError && e.status !== null) return null;
    throw e;
  }
}

export function revParse(cwd: string, ref: string): string | null {
  if (!ref || ref.startsWith("-")) return null;
  const out = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return out ? out.trim() : null;
}

export function mergeBase(cwd: string, a: string, b: string): string | null {
  return tryGit(cwd, ["merge-base", a, b])?.trim() || null;
}

/**
 * A local base can lag behind its configured upstream. If none is configured, use origin's
 * matching branch. Explicit commit and remote-tracking refs stand on their own.
 */
function baseCommits(cwd: string, base: string): string[] {
  const direct = revParse(cwd, base);
  if (!direct) return [];
  const local = base.startsWith("refs/heads/") ? base : `refs/heads/${base}`;
  if (revParse(cwd, local) !== direct) return [direct];
  const upstreams = git(cwd, ["for-each-ref", "--format=%(refname)%09%(upstream)", local]);
  const row = upstreams.split("\n").find((line) => line.split("\t")[0] === local);
  const upstream = row?.split("\t")[1] || `refs/remotes/origin/${local.slice("refs/heads/".length)}`;
  const remote = revParse(cwd, upstream);
  return remote && remote !== direct ? [direct, remote] : [direct];
}

/**
 * The base of the diff and the base commit it comes from: of the merge-bases of the head with the
 * base's commits (the local branch, its upstream), the one that leaves the fewest commits.
 */
export function pickBase(cwd: string, base: string, headSha: string): { tip: string; sha: string } | null {
  const picks = baseCommits(cwd, base).flatMap((tip) => {
    const sha = mergeBase(cwd, tip, headSha);
    return sha ? [{ tip, sha }] : [];
  });
  if (picks.length < 2) return picks[0] ?? null;
  const left = (mb: string) => countCommits(cwd, mb, headSha) ?? Infinity;
  return picks.reduce((a, b) => (left(b.sha) < left(a.sha) ? b : a));
}

export const diffBase = (cwd: string, base: string, headSha: string) => pickBase(cwd, base, headSha)?.sha ?? null;

/**
 * The ref a base name stands for: the local branch first, then a remote-tracking branch, so that
 * a tag of the same name cannot take their place. A full ref, a tag or a commit stands for itself.
 */
export function resolveBase(cwd: string, base: string): string {
  if (base.startsWith("refs/")) return base;
  return [`refs/heads/${base}`, `refs/remotes/${base}`].find((ref) => revParse(cwd, ref)) ?? base;
}

/** The local branch a name stands for, however it is spelled (feature, heads/feature, refs/heads/feature); null for a commit, a tag or a remote branch. */
export function localBranchNamed(cwd: string, name: string): string | null {
  const full = tryGit(cwd, ["rev-parse", "--verify", "--quiet", "--symbolic-full-name", name])?.trim() ?? "";
  return full.startsWith("refs/heads/") ? full.slice("refs/heads/".length) : null;
}

/**
 * The local branch a base name stands for: the branch itself, or for a remote-tracking branch
 * (origin/main) the local branch of the same name, once an alias (origin/HEAD) is followed. Null
 * for a tag or a commit.
 */
export function localBranchOf(cwd: string, base: string): string | null {
  const named = tryGit(cwd, ["rev-parse", "--verify", "--quiet", "--symbolic-full-name", base])?.trim() || resolveBase(cwd, base);
  const ref = named.startsWith("refs/") ? (symbolicTarget(cwd, named) ?? named) : named;
  if (ref.startsWith("refs/heads/")) return ref.slice("refs/heads/".length);
  if (!ref.startsWith("refs/remotes/")) return null;
  const name = ref.slice("refs/remotes/".length);
  const remote = (tryGit(cwd, ["remote"]) ?? "").split(/\r?\n/).find((r) => r && name.startsWith(`${r}/`));
  return remote ? name.slice(remote.length + 1) : null;
}

/**
 * The target a base name stands for, however it is spelled: main, refs/heads/main and origin/main
 * are the local branch main; a local branch named origin/x stays its own. A tag or a commit stands
 * for itself.
 */
export const targetName = (cwd: string, base: string): string => localBranchOf(cwd, base.trim()) ?? base.trim();

/** The git config key of a local branch's mark: git removes it with the branch, and moves it when the branch is renamed. */
const markKey = (branch: string) => `branch.${branch}.loopreview`;

/** The mark lr gave a local branch the first time it evaluated it; null for a branch it has not marked. */
export function branchMark(cwd: string, branch: string): string | null {
  return (tryGit(cwd, ["config", "--get-all", markKey(branch)]) ?? "").split(/\r?\n/).find(Boolean) ?? null;
}

/**
 * The branch's mark, given now when it has none. Of two lr commands marking it at once, both add
 * theirs and both take the first: one mark.
 */
export function markBranch(cwd: string, branch: string): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    const mark = branchMark(cwd, branch);
    if (mark) return mark;
    // Fails while another git command holds the config's lock: the next attempt reads or adds again.
    tryGit(cwd, ["config", "--add", markKey(branch), randomUUID()]);
  }
  throw new Error(`Could not write the git config of branch ${branch}.`);
}

export function symbolicTarget(cwd: string, ref: string): string | null {
  return tryGit(cwd, ["symbolic-ref", "-q", ref])?.trim() || null;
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
  const out = git(cwd, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%09%(objectname)%09%(committerdate:iso-strict)", "refs/heads"]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [name, sha, date] = l.split("\t");
      return { name: name!, sha: sha!, date: date! };
    });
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
  return tryGit(cwd, ["config", "--get", "user.name"])?.trim() || userInfo().username;
}

/**
 * What every diff of the branch keeps, lr's and the reviewers': no program the branch's attributes
 * or the user's settings choose, and a submodule change as one "Subproject commit" line, whatever
 * the repository or the user set to hide or expand it.
 */
export const SAFE_DIFF_OPTIONS = ["--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=none"];

/** The branch diff the review reads and the split cuts: full blob ids and renames. */
export const BRANCH_DIFF_OPTIONS = ["--no-color", "--full-index", "--find-renames", "-U3", ...SAFE_DIFF_OPTIONS];

export function diff(cwd: string, from: string, to: string): string {
  return git(cwd, ["diff", ...BRANCH_DIFF_OPTIONS, from, to]);
}

export function commitsBetween(cwd: string, from: string, to: string): { sha: string; subject: string }[] {
  return git(cwd, ["log", "--format=%H%x09%s", `${from}..${to}`])
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, ...subject] = l.split("\t");
      return { sha: sha!, subject: subject.join("\t") };
    });
}

export function countCommits(cwd: string, from: string, to: string): number | null {
  const out = tryGit(cwd, ["rev-list", "--count", `${from}..${to}`]);
  return out === null ? null : Number(out.trim());
}

/** Checks the commit out, detached, in a new worktree at `dir` (replacing a leftover one). */
export function addWorktree(cwd: string, dir: string, sha: string): void {
  removeWorktree(cwd, dir);
  // A folder left behind by a crash, which git no longer knows: git worktree add refuses it.
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  // Creating a review checkout must not invoke the repository's checkout hook.
  git(cwd, [...NO_HOOKS, "worktree", "add", "--detach", "--force", dir, sha]);
}

/** Moves a review checkout to another commit, detached: what git ignores (dependencies, builds) stays, the rest goes. */
export function moveWorktree(dir: string, sha: string): void {
  git(dir, [...NO_HOOKS, "checkout", "--detach", "--force", sha]);
  git(dir, ["clean", "-fdq"]);
}

/**
 * The branches in use in a worktree of the repository, the main one included: checked out, or being
 * rebased or bisected there (git shows such a worktree as detached, but still refuses to move its branch),
 * or to be moved at the end of a `rebase --update-refs`.
 */
export function checkedOutBranches(cwd: string): Set<string> {
  const out = git(cwd, ["worktree", "list", "--porcelain"]);
  const branches = new Set(out.split(/\r?\n/).filter((l) => l.startsWith("branch refs/heads/")).map((l) => l.slice("branch refs/heads/".length).trim()));
  const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
  for (const dir of [common, ...subfolders(join(common, "worktrees"))]) {
    for (const file of ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"]) {
      const name = readOrNull(join(dir, file))?.trim().replace(/^refs\/heads\//, "");
      // BISECT_START holds a commit id when the bisect started from a detached head.
      if (name && !/^[0-9a-f]{40,64}$/.test(name)) branches.add(name);
    }
    // Three lines per branch: its ref, then its old and new commits.
    for (const line of (readOrNull(join(dir, "rebase-merge/update-refs")) ?? "").split(/\r?\n/)) {
      if (line.startsWith("refs/heads/")) branches.add(line.slice("refs/heads/".length).trim());
    }
  }
  return branches;
}

function subfolders(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * Whether git can hold `name` as a branch. `check-ref-format --branch` alone expands `@{-1}` to the
 * previous branch and accepts it, so the full ref name is checked too.
 */
export function validBranchName(cwd: string, name: string): boolean {
  if (name.startsWith("-")) return false;
  return tryGit(cwd, ["check-ref-format", "--branch", name]) !== null && tryGit(cwd, ["check-ref-format", `refs/heads/${name}`]) !== null;
}

export function removeWorktree(cwd: string, dir: string): void {
  tryGit(cwd, ["worktree", "remove", "--force", dir]);
  tryGit(cwd, ["worktree", "prune"]);
}

/** The remote of the repository a pull request is in ("owner/repo", from its link): the one whose URL names it; origin when it is not known. */
export function pullRequestRemote(cwd: string, repo: string | null): string {
  const remotes = (tryGit(cwd, ["remote"]) ?? "").split(/\r?\n/).filter(Boolean);
  const named = (r: string) => (tryGit(cwd, ["config", "--get", `remote.${r}.url`]) ?? "").trim().toLowerCase().replace(/\\/g, "/").replace(/\.git$/, "").replace(/\/$/, "");
  const wanted = repo?.toLowerCase();
  const remote = wanted ? remotes.find((r) => named(r).endsWith(`/${wanted}`) || named(r).endsWith(`:${wanted}`)) : remotes.find((r) => r === "origin");
  if (!remote) throw new GitError(wanted ? `No remote of this repository is ${repo}: add it with git remote add.` : "No remote named origin: give the pull request's URL.", null, "");
  return remote;
}

/** The local branch lr keeps a pull request's head in: fetched again on each lr review, so that its evaluation follows the pull request. */
export const pullRequestBranch = (number: number) => `lr/pr-${number}`;

/** The git config key that marks a branch lr fetched a pull request into: git removes it with the branch. */
const pullRequestKey = (branch: string) => `branch.${branch}.loopreviewPullRequest`;

/** Whether lr fetched a pull request into this branch: its code may not be the user's. */
export const isPullRequestBranch = (cwd: string, branch: string) => !!tryGit(cwd, ["config", "--get", pullRequestKey(branch)])?.trim();

/**
 * Fetches a pull request's head (GitHub's refs/pull/N/head) into its local branch, marks the branch
 * as a fetched pull request, and returns it. Refused while a checkout has that branch: git would not move it.
 */
export function fetchPullRequest(cwd: string, remote: string, number: number): string {
  const branch = pullRequestBranch(number);
  if (checkedOutBranches(cwd).has(branch))
    throw new GitError(`${branch} is checked out: switch that checkout to another branch (git switch --detach), then run lr review again.`, null, "");
  git(cwd, ["fetch", "--quiet", "--no-tags", remote, `+refs/pull/${number}/head:refs/heads/${branch}`]);
  git(cwd, ["config", pullRequestKey(branch), String(number)]);
  return branch;
}

/** Fetches a branch of a remote into its remote-tracking branch, and returns that one (origin/main). */
export function fetchRemoteBranch(cwd: string, remote: string, branch: string): string {
  git(cwd, ["fetch", "--quiet", "--no-tags", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`]);
  return `${remote}/${branch}`;
}
