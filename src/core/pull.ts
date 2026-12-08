// A pull request named by its number or its address, brought into the repository so that lr can
// evaluate it like a branch: its head is the local branch it comes from when that branch has its
// commits, else a ref lr fetches it into.

import { spawnSync } from "node:child_process";
import * as g from "./git.ts";
import { LrError, PULL_REFS } from "./model.ts";

/** What lr needs to know of a pull request, as the forge gives it. */
export interface PullRequest {
  number: number;
  url: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  /** True when its head branch is in another repository (a fork). */
  isCrossRepository: boolean;
}

/** Looks a pull request up on the forge, in the repository at root. */
export type LookUpPull = (root: string, ref: string) => PullRequest;

const PULL_URL = /^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+?)\/pull\/(\d+)(?:\/(?:files|commits|checks)?)*\/?(?:[?#]\S*)?$/;

/**
 * A pull request's number ("12", "#12") or address, as gh takes it: the address of one of its
 * tabs (…/pull/12/files) stands for the pull request. Null for anything else.
 */
export function pullArg(arg: string): string | null {
  const t = arg.trim();
  if (/^#?\d+$/.test(t)) return Number(t.replace("#", "")) > 0 ? t.replace("#", "") : null;
  const m = PULL_URL.exec(t);
  return m ? `${t.slice(0, t.indexOf("://") + 3)}${m[1]}/${m[2]}/${m[3]}/pull/${m[4]}` : null;
}

/** What running a command gave: its output, or why it could not run. */
export interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

const FIELDS = "number,url,baseRefName,headRefName,headRefOid,isCrossRepository";

/** Runs a command in a folder, without a shell. */
const run = (cwd: string, cmd: string, args: string[]): Ran => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", windowsHide: true });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error };
};

/** Looks pull requests up with the GitHub CLI (gh), which knows the repository from its remotes when given a number. */
export const ghLookUp =
  (exec: (cwd: string, cmd: string, args: string[]) => Ran = run): LookUpPull =>
  (root, ref) => {
    const r = exec(root, "gh", ["pr", "view", ref, "--json", FIELDS]);
    if (r.error) throw new LrError(`A pull request is looked up with the GitHub CLI (gh), which could not run: ${r.error.message}. Install it and log in (gh auth login).`);
    if (r.status !== 0) throw new LrError(`gh could not find pull request ${ref}: ${r.stderr.trim() || `code ${r.status}`}`);
    return readPull(r.stdout, ref);
  };

export const ghPull: LookUpPull = ghLookUp();

/** gh's answer, checked: lr fetches and names refs from it. */
export function readPull(text: string, ref: string): PullRequest {
  let pr: Partial<PullRequest>;
  try {
    pr = JSON.parse(text) as Partial<PullRequest>;
  } catch {
    throw new LrError(`gh gave no pull request for ${ref}: ${text.trim().slice(0, 200)}`);
  }
  const named = (s: unknown) => typeof s === "string" && s.length > 0;
  if (!Number.isInteger(pr.number) || !named(pr.url) || !named(pr.baseRefName) || !named(pr.headRefName) || !/^[0-9a-f]{40,64}$/.test(pr.headRefOid ?? "") || typeof pr.isCrossRepository !== "boolean")
    throw new LrError(`gh gave an incomplete pull request for ${ref}: it needs ${FIELDS}.`);
  return pr as PullRequest;
}

/** The repository a pull request's address names: host, owner and name, lower case. */
function repositoryOf(url: string): { host: string; path: string } {
  const m = PULL_URL.exec(url.trim());
  if (!m) throw new LrError(`Not the address of a pull request: ${url}.`);
  return { host: m[1]!.toLowerCase(), path: `${m[2]}/${m[3]}`.toLowerCase() };
}

/** The repository a remote's address points at, in any of git's spellings (https, ssh, scp-like), lower case. */
export function remoteRepository(address: string): { host: string; path: string } | null {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i.exec(address.trim());
  return m ? { host: m[1]!.toLowerCase(), path: m[2]!.replace(/^\/+/, "").toLowerCase() } : null;
}

/** The remote of this repository that points at the pull request's repository. */
function remoteOf(root: string, url: string): string {
  const want = repositoryOf(url);
  const remotes = g.git(root, ["remote"]).split(/\r?\n/).filter(Boolean);
  const found = remotes.find((r) => {
    const at = remoteRepository(g.git(root, ["config", "--get", `remote.${r}.url`]));
    return at?.host === want.host && at.path === want.path;
  });
  if (!found) throw new LrError(`Pull request ${url} is of ${want.host}/${want.path}, which no remote of this repository points at.`);
  return found;
}

/** Whether a is b or one of its ancestors; false when either is unknown here. */
function isAncestor(root: string, a: string, b: string): boolean {
  try {
    g.git(root, ["merge-base", "--is-ancestor", a, b]);
    return true;
  } catch (e) {
    if (e instanceof g.GitError) return false;
    throw e;
  }
}

/**
 * The head and base lr evaluates a pull request at, and the ref lr fetches it into when it has to.
 * The head is the local branch the pull request comes from, when that branch has its commits: the
 * branch's evaluation is the pull request's. A branch of this repository that lacks some of them
 * is refused: analyzed elsewhere, the pull request would get a second evaluation. Otherwise the
 * pull request is fetched from its remote into fetchedInto, with its base branch.
 */
export function bringPull(root: string, pr: PullRequest): { head: string; base: string; fetchedInto: string } {
  const remote = remoteOf(root, pr.url);
  const fetchedInto = `${PULL_REFS}${remote}/${pr.number}`;
  const branch = `refs/heads/${pr.headRefName}`;
  if (g.revParse(root, branch)) {
    if (isAncestor(root, pr.headRefOid, branch)) return { head: pr.headRefName, base: baseName(root, remote, pr), fetchedInto };
    // A fork's branch of the same name is likely another branch: the pull request is fetched.
    if (!pr.isCrossRepository)
      throw new LrError(
        `Branch ${pr.headRefName} lacks commits of pull request ${pr.url} (its head is ${pr.headRefOid.slice(0, 10)}): bring it up to date (git pull) and run lr analyze again. lr does not move your branches.`,
      );
  }
  try {
    g.git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, `+refs/pull/${pr.number}/head:${fetchedInto}`, `+refs/heads/${pr.baseRefName}:refs/remotes/${remote}/${pr.baseRefName}`]);
  } catch (e) {
    if (e instanceof g.GitError) throw new LrError(`Could not fetch pull request ${pr.url} from ${remote}: ${e.stderr || e.message}`);
    throw e;
  }
  return { head: fetchedInto, base: baseName(root, remote, pr), fetchedInto };
}

/** The base branch: the local one when there is one (lr compares it with its upstream), else the remote's. */
const baseName = (root: string, remote: string, pr: PullRequest) => (g.revParse(root, `refs/heads/${pr.baseRefName}`) ? pr.baseRefName : `${remote}/${pr.baseRefName}`);
