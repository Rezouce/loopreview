import { reviewTypeOf } from "./manifest.ts";
import type { Actor, Participant, ReadinessReason, Review, ReviewerInfo, ReviewSummary, Round, Thread, Uid, Verdict } from "./model.ts";
import { plural, shortSha } from "./text.ts";

export function sameActor(a: Actor, b: Actor): boolean {
  if (a.pid || b.pid) return a.pid === b.pid;
  return a.name === b.name;
}

/** The human who reviews in the web UI: no key, not an agent. */
export const isHuman = (a: Actor) => !a.agent && !a.pid;

export function nameIn(participants: Participant[] | undefined, a: Actor): string {
  return (a.pid && participants?.find((p) => p.pid === a.pid)?.name) || a.name;
}
export const displayName = (r: Pick<Review, "participants">, a: Actor) => nameIn(r.participants, a);
export const actorKey = (a: Actor) => (a.pid ? `pid:${a.pid}` : `name:${a.name}`);

export const ownerOf = (r: Review): Participant | null => r.participants?.find((p) => p.role === "owner") ?? null;
export const reviewersOf = (r: Review): Participant[] => (r.participants ?? []).filter((p) => p.role === "reviewer");

export function publications(r: Review): Round[] {
  const o = ownerOf(r);
  return o ? r.rounds.filter((x) => x.role === "author" && x.author.pid === o.pid) : [];
}

export const lastPublication = (r: Review): Round | null => publications(r).at(-1) ?? null;

export const DEFAULT_MAX_ROUNDS = 3;

/** The rounds that count toward the limit: an approval does not. */
/**
 * The rounds a reviewer used (ADR 0022): its `changes` and `comment` rounds since the human last requested changes.
 * A human who does not approve sends the branch back for more work, so every reviewer gets its rounds back.
 */
const reviewerRounds = (r: Pick<Review, "rounds">, pid: Uid): number => {
  const reset = r.rounds.findLastIndex((x) => x.role === "reviewer" && isHuman(x.author) && x.verdict === "changes");
  return r.rounds.slice(reset + 1).filter((x) => x.role === "reviewer" && x.author.pid === pid && x.verdict !== "approve").length;
};

/** A fix the owner says is done, of any kind: nobody verified it yet, so it blocks readiness (ADR 0005). */
const isToVerify = (t: Thread) => !t.draft && t.status === "fixed";

/** What blocks readiness: an open `fix` thread, or a fixed thread of any kind still to verify. */
export const isBlocking = (t: Thread) => isToVerify(t) || (!t.draft && t.kind === "fix" && t.status === "open");

const removedPids = (r: Pick<Review, "participants">) => new Set((r.participants ?? []).filter((p) => p.stopped?.reason === "removed").map((p) => p.pid));

/** A removed reviewer's threads stay visible but no longer block. */
export const byRemovedReviewer = (r: Pick<Review, "participants">, t: Pick<Thread, "author">) => !!t.author.pid && removedPids(r).has(t.author.pid);

export function blockingCount(r: Pick<Review, "threads" | "participants">): number {
  const gone = removedPids(r);
  return r.threads.filter((t) => isBlocking(t) && !(t.author.pid && gone.has(t.author.pid))).length;
}

/** The fixed threads still to verify, except those of a removed reviewer. */
export function toVerifyThreads<T extends Thread>(r: Pick<Review, "participants"> & { threads: T[] }): T[] {
  const gone = removedPids(r);
  return r.threads.filter((t) => isToVerify(t) && !(t.author.pid && gone.has(t.author.pid)));
}

export const toVerifyText = (n: number) => plural(n, "fix to verify", "fixes to verify");

/** Why a fixed thread waits for the human: its author no longer reviews, used its rounds, or is the human. */
export type OrphanReason = "stopped" | "unreachable" | "relaunched" | "round-limit" | "human";

/**
 * Fixed threads no agent will verify: their author stopped, is unreachable, was relaunched (or joined before the
 * relaunch), used its rounds (it is asked nothing more), or is the human. Only the human can resolve (or reopen)
 * them now.
 */
export function orphanFixes<T extends Thread>(
  r: Pick<Review, "participants" | "relaunchedAt" | "rounds" | "maxRounds"> & { threads: T[] },
): { thread: T; author: string; reason: OrphanReason }[] {
  return toVerifyThreads(r).flatMap((t): { thread: T; author: string; reason: OrphanReason }[] => {
    if (isHuman(t.author)) return [{ thread: t, author: t.author.name, reason: "human" }];
    const p = t.author.pid ? r.participants?.find((x) => x.pid === t.author.pid) : undefined;
    if (!p || p.role !== "reviewer") return [];
    if (p.stopped) return p.stopped.reason === "removed" ? [] : [{ thread: t, author: p.name, reason: p.stopped.reason }];
    if (!counted(r, p)) return [{ thread: t, author: p.name, reason: "relaunched" }];
    if (atRoundLimit({ rounds: reviewerRounds(r, p.pid) }, r.maxRounds)) return [{ thread: t, author: p.name, reason: "round-limit" }];
    return [];
  });
}

export const pendingReviewers = (l: ReviewerInfo[]) => l.filter((x) => x.counted && x.state === "active" && x.verdict !== "approve");

export const atRoundLimit = (x: Pick<ReviewerInfo, "rounds">, maxRounds: number) => x.rounds >= maxRounds;

/** A reviewer is asked to review each new publication while it still reviews, has not approved and has rounds left. */
export const askedToReview = (x: ReviewerInfo, maxRounds: number) => pendingReviewers([x]).length > 0 && !atRoundLimit(x, maxRounds);

export const reviewedLatest = (r: Review, pid: Uid) => r.rounds.some((x) => x.role === "reviewer" && x.author.pid === pid && onLastPublication(r, x));

function roundLimitReached(maxRounds: number, reviewers: ReviewerInfo[]): ReviewerInfo[] | null {
  const pending = pendingReviewers(reviewers);
  return pending.length && pending.every((x) => atRoundLimit(x, maxRounds)) ? pending : null;
}

export const roundsUsed = (l: ReviewerInfo[]) => Math.max(0, ...l.filter((x) => x.counted).map((x) => x.rounds));

export const ROUND_LIMIT_REACHED = "round limit reached";

const roundLimitText = (maxRounds: number, l: { name: string }[]) =>
  `${names(l)} used ${l.length > 1 ? "their" : "its"} ${plural(maxRounds, "round")} without approving`;

export function publishedRevision(r: Review): number {
  return lastPublication(r)?.revision ?? r.revisions[r.revisions.length - 1]!.n;
}

export function onLastPublication(r: Review, x: Round): boolean {
  if (r.relaunchedAt && x.at < r.relaunchedAt) return false;
  const pub = lastPublication(r);
  if (x.publication) return x.publication === pub?.uid;
  if (pub && r.rounds.indexOf(x) <= r.rounds.indexOf(pub)) return false;
  if (pub && (x.scope ?? "code") !== (pub.scope ?? "code")) return false;
  return x.revision >= publishedRevision(r);
}

export const beforeRelaunch = (r: Pick<Review, "relaunchedAt">, p: Participant) =>
  p.role === "reviewer" && !!r.relaunchedAt && (p.knownRelaunch ?? "") < r.relaunchedAt;

export const counted = (r: Pick<Review, "relaunchedAt">, p: Participant) => p.stopped?.reason !== "relaunched" && p.stopped?.reason !== "removed" && !beforeRelaunch(r, p);

function lastVerdict(r: Review, match: (x: Round) => boolean): Verdict | null {
  let v: Verdict | null = null;
  for (const x of r.rounds) {
    if (x.role !== "reviewer" || !match(x) || !onLastPublication(r, x)) continue;
    if (x.verdict !== "comment" || v === null) v = x.verdict;
  }
  return v;
}

/** The publication a reviewer approved, when that approval was its last verdict and a newer publication voided it. */
export function voidedApproval(r: Review, pid: Uid): number | null {
  let last: Round | null = null;
  for (const x of r.rounds) {
    if (x.role !== "reviewer" || x.author.pid !== pid || x.verdict === "comment") continue;
    if (r.relaunchedAt && x.at < r.relaunchedAt) continue;
    last = x;
  }
  if (!last || last.verdict !== "approve" || !last.publication || onLastPublication(r, last)) return null;
  const n = publications(r).findIndex((x) => x.uid === last.publication) + 1;
  return n > 0 ? n : null;
}

export function reviewerInfos(r: Review): ReviewerInfo[] {
  return reviewersOf(r).map((p) => ({
    pid: p.pid,
    name: p.name,
    state: p.stopped?.reason ?? "active",
    counted: counted(r, p),
    verdict: lastVerdict(r, (x) => x.author.pid === p.pid),
    rounds: reviewerRounds(r, p.pid),
    blocking: r.threads.filter((t) => t.author.pid === p.pid && isBlocking(t)).map((t) => t.id),
    mission: p.mission ?? null,
  }));
}

export function humanVerdict(r: Review): { verdict: Verdict; name: string; createPrWhenReady: boolean } | null {
  let found: { verdict: Verdict; name: string; createPrWhenReady: boolean } | null = null;
  for (const x of r.rounds) {
    if (x.role === "reviewer" && isHuman(x.author) && x.verdict !== "comment" && x.scope !== "architecture" && onLastPublication(r, x)) {
      // Missing on approvals written before the checkbox existed: read as false (ADR 0011).
      found = { verdict: x.verdict, name: x.author.name, createPrWhenReady: x.verdict === "approve" && x.createPrWhenReady === true };
    }
  }
  return found;
}

const names = (l: { name: string }[]) => l.map((x) => x.name).join(", ");

export const reasonsText = (l: ReadinessReason[]): string | null => (l.length ? l.map((x) => x.text).join("; ") : null);

export const unpublishedText = (n: number) => `${plural(n, "commit not yet published", "commits not yet published")} by the owner`;

export interface Decision {
  ready: boolean;
  reasons: ReadinessReason[];
  notReady: string | null;
  needsHuman: string | null;
  approvedBy: string[];
  humanApprover: string | null;
  /** The human approved and asked the owner to create the PR once the review is ready. */
  createPrWhenReady: boolean;
  reviewers: ReviewerInfo[];
}

export function decide(
  r: Review,
  counts: { blocking: number; disputed: number; unpublished: number; headLost?: boolean; toVerify?: number },
): Decision {
  const reviewers = reviewerInfos(r);
  const human = humanVerdict(r);
  const approvedBy = [
    ...reviewers.filter((x) => x.counted && x.verdict === "approve").map((x) => x.name),
    ...(human?.verdict === "approve" ? [human.name] : []),
  ];
  const open = r.state === "open";
  const closed: ReadinessReason = { code: "closed", text: "the review is closed" };
  const always: ReadinessReason[] = [];
  const last = lastPublication(r);
  if (last && last.scope === "architecture") {
    always.push({ code: "architecture", text: "the published version is up for an architecture review only: publish the code (review: \"code\")" });
  }
  if (counts.headLost) {
    const head = shortSha(r.revisions.find((x) => x.n === publishedRevision(r))?.head ?? "");
    always.push({
      code: "head-lost",
      text: `the branch no longer contains the reviewed commit (${head}, reset or rebase since it was published): publish the current state (lr publish)`,
    });
  }
  if (counts.unpublished) always.push({ code: "unpublished", text: unpublishedText(counts.unpublished) });
  const toVerify = counts.toVerify ?? 0;
  // A fix nobody verified is not ready, even after the human's approve.
  const verify: ReadinessReason[] = toVerify ? [{ code: "to-verify", text: toVerifyText(toVerify) }] : [];
  const result = (reasons: ReadinessReason[], needsHuman: string | null): Decision => ({
    ready: !reasons.length,
    reasons,
    notReady: reasonsText(reasons),
    needsHuman,
    approvedBy,
    humanApprover: human?.verdict === "approve" ? human.name : null,
    createPrWhenReady: human?.createPrWhenReady ?? false,
    reviewers,
  });
  if (human?.verdict === "approve") return result([...(open ? [] : [closed]), ...verify, ...always], null);

  const reasons: ReadinessReason[] = [];
  if (!open) reasons.push(closed);
  const active = reviewers.filter((x) => x.counted);
  if (human?.verdict === "changes") reasons.push({ code: "human-changes", text: `${human.name} (human) requested changes` });
  else {
    if (!active.length) reasons.push({ code: "no-reviewer", text: "no reviewer" });
    const waiting = active.filter((x) => x.verdict !== "approve");
    const stopped = waiting.filter((x) => x.state !== "active");
    const pending = waiting.filter((x) => x.state === "active");
    if (stopped.length) reasons.push({ code: "stopped", text: `${names(stopped)} stopped without approving` });
    const changes = pending.filter((x) => x.verdict === "changes");
    const waitingFor = pending.filter((x) => x.verdict !== "changes");
    if (changes.length) reasons.push({ code: "changes", text: `${names(changes)} ${changes.length > 1 ? "request" : "requests"} changes` });
    if (waitingFor.length) reasons.push({ code: "waiting", text: `waiting for approval from ${names(waitingFor)}` });
    const fixes = counts.blocking - toVerify;
    if (fixes > 0) reasons.push({ code: "blocking", text: plural(fixes, "blocking thread") });
    reasons.push(...verify);
    if (counts.disputed) reasons.push({ code: "disputed", text: plural(counts.disputed, "disputed thread") });
    if (!r.autoApprove) reasons.push({ code: "user", text: "no approval from the user yet" });
  }
  reasons.push(...always);

  let needsHuman: string | null = null;
  if (open) {
    const gaveUp = active.filter((x) => x.state !== "active" && x.verdict !== "approve");
    if (counts.disputed) needsHuman = `${plural(counts.disputed, "disputed thread")} to decide`;
    else if (gaveUp.length && human?.verdict !== "changes") {
      const why = (x: ReviewerInfo) => (x.state === "unreachable" ? `${x.name} is unreachable` : `${x.name} stopped`);
      needsHuman = `no consensus: ${gaveUp.map(why).join(", ")} without approving`;
    } else if (reasons.some((x) => x.code !== "user")) {
      const limited = roundLimitReached(r.maxRounds, reviewers);
      if (limited) needsHuman = `${ROUND_LIMIT_REACHED}: ${roundLimitText(r.maxRounds, limited)}`;
    }
  }
  return result(reasons, needsHuman);
}

export type ApprovalRefusalCode = "no-publication" | "unknown-publication" | "stale-publication" | "architecture" | "already-approved" | "drafts";

export interface ApprovalRefusal {
  code: ApprovalRefusalCode;
  text: string;
}

export const alreadyApprovedText = (approver: string, me: string, n: number) =>
  `${approver === me ? "You have" : `${approver} (human) has`} already approved ${n ? "the published version" : "this review"}.`;

export function approvalRefusal(o: { id: number; publications: number; seen: number | null; architecture: boolean; approver: string | null; me: string; drafts: number }): ApprovalRefusal | null {
  if (!o.publications) return { code: "no-publication", text: `The owner has not published anything to review in #${o.id} yet: submit your round with the Approve verdict.` };
  if (o.seen === null) return { code: "unknown-publication", text: `Unknown version of review #${o.id}: reload the page.` };
  if (o.seen !== o.publications) {
    return {
      code: "stale-publication",
      text: `The owner has published a new version since you loaded the page: reload it and review the new version before approving.`,
    };
  }
  if (o.architecture) {
    return {
      code: "architecture",
      text:
        "The published version is up for an architecture review only: a human approval there does not count for the code. " +
        "Approve the architecture from \"Submit round\" (Architecture review checkbox), or use \"Relaunch reviewers\".",
    };
  }
  if (o.approver !== null) return { code: "already-approved", text: alreadyApprovedText(o.approver, o.me, o.publications) };
  const n = o.drafts;
  if (n) {
    return {
      code: "drafts",
      text: `You have ${plural(n, "draft")}: send ${n > 1 ? "them" : "it"} with your round (Submit round, Approve verdict) or delete ${n > 1 ? "them" : "it"} before approving.`,
    };
  }
  return null;
}

export const publicationScope = (r: Review) => (reviewTypeOf(r.manifests.at(-1)?.data) === "architecture" ? "architecture" : undefined);

export function prBlocked(s: Pick<ReviewSummary, "branchMissing" | "branchBehind" | "state">): string | null {
  if (s.state !== "open") return null;
  if (s.branchMissing) return "branch not found, reattach it";
  if (s.branchBehind) return "the local branch is behind the published head, update it";
  return null;
}

export const shownReady = (s: Pick<ReviewSummary, "readyForPr" | "branchMissing" | "branchBehind" | "state">) => s.readyForPr && !prBlocked(s);
