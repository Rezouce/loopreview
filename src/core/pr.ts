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
      `The branch ${r.head} no longer exists here: link the review to a local branch (Activity tab of lr serve, ` +
        "or lr publish --key <key> --file p.json --branch <branch>), then create the PR.",
      409,
    );
  }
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
  share: { remote: string | null } | { error: string };
}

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
