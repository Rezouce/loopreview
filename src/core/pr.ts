import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behindAdvice, prBody } from "./agents.ts";
import * as g from "./git.ts";
import type { Review, ReviewSummary } from "./model.ts";
import { ReviewError, type Reviews } from "./reviews.ts";
import { Share } from "./share.ts";

/**
 * Creating the GitHub pull request, shared by `lr create-pr` and the web UI's "Create PR" button:
 * same refusals, same body, same gh command, then sharing of the review.
 */

export interface PrPlan {
  review: Review;
  summary: ReviewSummary;
  /** PR body (Markdown). */
  body: string;
  /** gh arguments, without the body (`--body-file` is added at creation). */
  args: string[];
  /** The command as displayed, with `--body-file <body>`. */
  command: string;
  /** Why the branch is not ready to be the PR head (not pushed, not up to date), or null. */
  notPushed: string | null;
}

/** Runs gh: replaced in tests, which have no GitHub. */
export type GhRunner = (args: string[], cwd: string) => { status: number | null; stdout: string; stderr: string; error?: NodeJS.ErrnoException };

export const runGh: GhRunner = (args, cwd) => {
  const res = spawnSync("gh", args, { cwd, encoding: "utf8", windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error as NodeJS.ErrnoException | undefined };
};

/** Is the branch pushed and up to date on its upstream? If not, the command that does it. */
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

/**
 * What creating the PR would do: refused if the local branch is behind the published head or if the
 * review is not ready (the message says why). An unpushed branch is not a refusal here (the preview
 * flags it), only at creation.
 */
export function planPr(reviews: Reviews, r: Review): PrPlan {
  const s = reviews.summary(r);
  // Without a branch, there is no upstream and no PR head: it must be linked first.
  if (s.branchMissing) {
    throw new ReviewError(
      `The branch ${r.head} no longer exists here: link the review to a local branch (Activity tab of lr serve, ` +
        "or lr publish --key <key> --file p.json --branch <branch>), then create the PR.",
      409,
    );
  }
  // Nothing is lost, but the PR would start from a branch that lacks what was reviewed.
  if (s.branchBehind) {
    const head = r.revisions.find((x) => x.n === s.published)!.head;
    throw new ReviewError(`The local branch ${r.head} is behind the published head. ${behindAdvice(head)}`, 409);
  }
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
  /** Sharing of the review after the PR: a failure is reported, it does not cancel the PR. */
  share: { remote: string | null } | { error: string };
}

/** Creates the PR with gh, then pushes the review (`Share.push`). */
export function createPr(reviews: Reviews, r: Review, gh: GhRunner = runGh): PrResult {
  const plan = planPr(reviews, r);
  if (plan.notPushed) throw new ReviewError(plan.notPushed, 409);
  const dir = mkdtempSync(join(tmpdir(), "lr-pr-"));
  const file = join(dir, "body.md");
  writeFileSync(file, plan.body);
  let url: string;
  try {
    const res = gh([...plan.args, "--body-file", file], reviews.root);
    if (res.error?.code === "ENOENT") {
      throw new ReviewError("gh (GitHub CLI) not found: install it (https://cli.github.com), sign in with gh auth login, then try again.", 503);
    }
    if (res.error) throw new ReviewError(`Cannot run gh: ${res.error.message}`, 503);
    if (res.status !== 0) throw new ReviewError(res.stderr.trim() || "gh pr create failed.", 502);
    url = res.stdout.trim().split("\n").pop()?.trim() ?? "";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  let share: PrResult["share"];
  try {
    const report = new Share(reviews).push([r.id]);
    share = report.errors.length ? { error: report.errors[0]!.message } : { remote: report.remote };
  } catch (e) {
    share = { error: (e as Error).message };
  }
  return { url, share };
}
