import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behindAdvice, prBody } from "./agents.ts";
import * as g from "./git.ts";
import type { Review, ReviewSummary } from "./model.ts";
import { ReviewError, type Reviews } from "./reviews.ts";
import { Share } from "./share.ts";

export interface PrPlan {
  review: Review;
  summary: ReviewSummary;
  body: string;
  args: string[];
  command: string;
  notPushed: string | null;
}

export type GhRunner = (args: string[], cwd: string) => { status: number | null; stdout: string; stderr: string; error?: NodeJS.ErrnoException };

export const runGh: GhRunner = (args, cwd) => {
  const res = spawnSync("gh", args, { cwd, encoding: "utf8", windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error as NodeJS.ErrnoException | undefined };
};

export function branchPushed(root: string, branch: string): string | null {
  let upstream: string;
  try {
    upstream = g.git(root, ["rev-parse", "--abbrev-ref", `${branch}@{upstream}`]).trim();
  } catch (e) {
    if (e instanceof g.GitError && e.status !== null) return `the branch ${branch} is not pushed: git push -u origin ${branch}`;
    throw e;
  }
  if (g.revParse(root, upstream) !== g.revParse(root, branch)) return `the branch ${branch} is not up to date on ${upstream}: git push`;
  return null;
}

export function planPr(reviews: Reviews, r: Review): PrPlan {
  const s = reviews.summary(r);
  if (s.branchMissing) {
    throw new ReviewError(
      `The branch ${r.head} no longer exists here: link the review to a local branch (History tab of lr serve, ` +
        "or lr publish --key <key> --file p.json --branch <branch>), then create the PR.",
      409,
    );
  }
  if (s.branchBehind) {
    const head = r.revisions.find((x) => x.n === s.published)!.head;
    throw new ReviewError(`The local branch ${r.head} is behind the published head. ${behindAdvice(head)}`, 409);
  }
  if (r.pr) throw new ReviewError(`Review #${r.id} already has its pull request: ${r.pr.url}`, 409);
  if (!s.readyForPr) throw new ReviewError(`Review #${r.id} is not ready for PR: ${s.notReady}.`, 409);
  const args = ["pr", "create", "--base", r.base, "--head", r.head, "--title", r.title];
  return {
    review: r,
    summary: s,
    body: prBody(r, s),
    args,
    command: `gh ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")} --body-file <body>`,
    notPushed: branchPushed(reviews.root, r.head),
  };
}

export interface PrResult {
  url: string;
  /** gh found a pull request already open for the branch: it is recorded instead of a new one. */
  existing?: true;
  share: { remote: string | null } | { error: string };
}

/**
 * Pushes the review's branch to origin, setting its upstream: what the user asked for when they let lr create the PR
 * (the page's "Push and create PR", or "Create the PR once ready").
 */
export function pushBranch(root: string, branch: string): void {
  const remotes = g.git(root, ["remote"]).split(/\r?\n/).map((x) => x.trim());
  if (!remotes.includes("origin")) throw new ReviewError(`No origin remote to push ${branch} to: add one (git remote add origin <url>), then try again.`, 409);
  try {
    g.git(root, ["push", "-u", "origin", branch]);
  } catch (e) {
    throw new ReviewError(`git push -u origin ${branch} failed: ${(e as Error).message}`, 502);
  }
}

export function createPr(reviews: Reviews, r: Review, gh: GhRunner = runGh, opts: { push?: boolean } = {}): PrResult {
  let plan = planPr(reviews, r);
  if (plan.notPushed && opts.push) {
    pushBranch(reviews.root, r.head);
    plan = planPr(reviews, r);
  }
  if (plan.notPushed) throw new ReviewError(plan.notPushed, 409);
  const dir = mkdtempSync(join(tmpdir(), "lr-pr-"));
  const file = join(dir, "body.md");
  writeFileSync(file, plan.body);
  let url: string;
  let existing = false;
  try {
    const res = gh([...plan.args, "--body-file", file], reviews.root);
    if (res.error?.code === "ENOENT") {
      throw new ReviewError("gh (GitHub CLI) not found: install it (https://cli.github.com), sign in with gh auth login, then try again.", 503);
    }
    if (res.error) throw new ReviewError(`Cannot run gh: ${res.error.message}`, 503);
    const open = res.status !== 0 ? (existingPrUrl(res.stderr) ?? branchPrUrl(gh, reviews.root, r.head)) : null;
    if (res.status !== 0 && !open) throw new ReviewError(res.stderr.trim() || "gh pr create failed.", 502);
    existing = open !== null;
    url = open ?? res.stdout.trim().split("\n").pop()?.trim() ?? "";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  reviews.setPr(r.id, url);
  let share: PrResult["share"];
  try {
    const report = new Share(reviews).push([r.id]);
    share = report.errors.length ? { error: report.errors[0]!.message } : { remote: report.remote };
  } catch (e) {
    share = { error: (e as Error).message };
  }
  return { url, share, ...(existing ? { existing: true as const } : {}) };
}

/**
 * The open or merged pull request of the branch, when gh pr create failed for a reason that names none: a merged PR
 * makes it fail with "No commits between…". A closed, unmerged PR does not count: the branch may get a new one.
 */
export function branchPrUrl(gh: GhRunner, root: string, branch: string): string | null {
  const res = gh(["pr", "view", branch, "--json", "url,state"], root);
  if (res.error || res.status !== 0) return null;
  try {
    const pr = JSON.parse(res.stdout) as { url?: unknown; state?: unknown };
    return typeof pr.url === "string" && /^https?:\/\//.test(pr.url) && (pr.state === "OPEN" || pr.state === "MERGED") ? pr.url : null;
  } catch {
    return null;
  }
}

/** gh refuses a second pull request for the same branch and names the one already open: its URL. */
export function existingPrUrl(stderr: string): string | null {
  if (!/already exists/i.test(stderr)) return null;
  return /https?:\/\/\S+\/pull\/\d+/.exec(stderr)?.[0] ?? null;
}
