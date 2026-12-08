// A pull request named by its number or its address, brought into the repository so that lr can
// evaluate it like a branch: its head is the local branch it comes from when that branch has its
// commits, else a ref lr fetches it into.

import { spawnSync } from "node:child_process";
import * as g from "./git.ts";
import { LrError } from "./model.ts";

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

/** Where lr fetches the head of a pull request that has no local branch: never a branch of the user. */
export const PULL_REFS = "refs/loopreview/pull/";

const PULL_URL = /^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+?)\/pull\/(\d+)\/?(?:[?#]\S*)?$/;

/** A pull request's number ("12", "#12") or address ("https://github.com/acme/app/pull/12"); null for anything else. */
export function pullArg(arg: string): string | null {
  const t = arg.trim();
  if (/^#?\d+$/.test(t) && Number(t.replace("#", "")) > 0) return t.replace("#", "");
  return PULL_URL.test(t) ? t : null;
}

/** Asks the GitHub CLI (gh), which knows the repository from its remotes when given a number. */
export const ghPull: LookUpPull = (root, ref) => {
  const r = spawnSync("gh", ["pr", "view", ref, "--json", "number,url,baseRefName,headRefName,headRefOid,isCrossRepository"], { cwd: root, encoding: "utf8", windowsHide: true });
  if (r.error) throw new LrError(`A pull request is looked up with the GitHub CLI (gh), which could not run: ${r.error.message}. Install it and log in (gh auth login).`);
  if (r.status !== 0) throw new LrError(`gh could not find pull request ${ref}: ${(r.stderr || "").trim() || `code ${r.status}`}`);
  return JSON.parse(r.stdout) as PullRequest;
};

/** The repository a pull request's address names: host, owner and name, lower case. */
function repositoryOf(url: string): { host: string; path: string } {
  const m = PULL_URL.exec(url.trim());
  if (!m) throw new LrError(`Not the address of a pull request: ${url}.`);
  return { host: m[1]!.toLowerCase(), path: `${m[2]}/${m[3]}`.toLowerCase() };
}

/** The repository a remote's address points at, in any of git's spellings (https, ssh, scp-like). */
function remoteRepository(address: string): { host: string; path: string } | null {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?\/?$/i.exec(address.trim());
  return m ? { host: m[1]!.toLowerCase(), path: m[2]!.replace(/^\/+/, "").toLowerCase() } : null;
}

/** The remote of this repository that points at the pull request's repository. */
function remoteOf(root: string, url: string): string {
  const want = repositoryOf(url);
  const remotes = g.git(root, ["remote"]).split(/\r?\n/).filter(Boolean);
  const found = remotes.find((r) => {
    const address = g.git(root, ["config", "--get", `remote.${r}.url`]).trim();
    const at = remoteRepository(address);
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
 * The head and base lr evaluates a pull request at. The local branch it comes from, when it is of
 * this repository and has the pull request's commits: the branch's evaluation is the pull request's.
 * Otherwise its head is fetched from the remote into a ref of lr (PULL_REFS), with its base branch.
 */
export function bringPull(root: string, pr: PullRequest): { head: string; base: string; fetched: boolean } {
  const remote = remoteOf(root, pr.url);
  const local = !pr.isCrossRepository && g.revParse(root, `refs/heads/${pr.headRefName}`);
  if (local && isAncestor(root, pr.headRefOid, `refs/heads/${pr.headRefName}`)) return { head: pr.headRefName, base: baseName(root, remote, pr), fetched: false };
  const head = `${PULL_REFS}${remote}/${pr.number}`;
  try {
    g.git(root, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, `+refs/pull/${pr.number}/head:${head}`, `+refs/heads/${pr.baseRefName}:refs/remotes/${remote}/${pr.baseRefName}`]);
  } catch (e) {
    if (e instanceof g.GitError) throw new LrError(`Could not fetch pull request ${pr.url} from ${remote}: ${e.stderr || e.message}`);
    throw e;
  }
  return { head, base: baseName(root, remote, pr), fetched: true };
}

/** The base branch: the local one when there is one (lr compares it with its upstream), else the remote's. */
const baseName = (root: string, remote: string, pr: PullRequest) => (g.revParse(root, `refs/heads/${pr.baseRefName}`) ? pr.baseRefName : `${remote}/${pr.baseRefName}`);

/** Whether a head is one lr fetched a pull request into. */
export const isPullHead = (head: string) => head.startsWith(PULL_REFS);
