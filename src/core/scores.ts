// How the agents' scores combine into what the UI colours. Pure: shared with the web UI.

import { MAX_SCORE, VERIFY, DEFAULT_BLOCKS, HARMS, REACHES, isCheckOk, isOpen, type Agent, type BlockRule, type Harm, type Reach, type AgentResult, type CriterionId, type Evaluation, type EvaluationSummary, type EvidenceRun, type Manifest, type Remark } from "./model.ts";
import { evidenceFor } from "./manifest.ts";

/** At or above it, a score reads as fine on the page (its colour, its label). Whether a finding blocks is its criterion's rule. */
export const GOOD_SCORE = 8;

export interface CriterionScore {
  criterion: CriterionId;
  score: number;
}

export interface Note extends CriterionScore {
  agent: string;
  note: string;
}

const done = (a: Agent) => a.status === "done" && a.result;

/** What the agents that handed in said on their own criteria, grouped by what it is about. */
function byKey<T extends { criterion: CriterionId }, R>(e: Evaluation, entries: (r: AgentResult) => T[], key: (x: T) => string, row: (a: Agent, x: T) => R): Map<string, R[]> {
  const res = new Map<string, R[]>();
  for (const a of e.agents) {
    if (!done(a)) continue;
    for (const x of entries(a.result!)) {
      if (!a.criteria.includes(x.criterion)) continue;
      const k = key(x);
      res.set(k, [...(res.get(k) ?? []), row(a, x)]);
    }
  }
  return res;
}

const note = (a: Agent, x: { criterion: CriterionId; score: number; note: string }): Note => ({ agent: a.id, criterion: x.criterion, score: x.score, note: x.note });

/** Verify's checks of each manifest item (`decision:<id>`…), by pass. */
export const contextNotes = (e: Evaluation): Map<string, Note[]> =>
  byKey(e, (r) => (r.context ?? []).map((c) => ({ ...c, criterion: VERIFY })), (c) => c.item, note);

/** The lowest of the scores given to something, null when nobody scored it yet. */
export const lowestScore = (list: { score: number }[]): number | null => (list.length ? Math.min(...list.map((x) => x.score)) : null);

/** Whether verify found an item to hold: ✓ only when every check of it is ✓; null before verify checked it. */
export const itemOk = (list: { score: number }[]): boolean | null => {
  const lowest = lowestScore(list);
  return lowest === null ? null : isCheckOk(lowest);
};

/** Verify's agents, and the reviewers of the other criteria (the detailed review). */
export const verifyAgents = (e: Evaluation) => e.agents.filter((a) => a.criteria.includes(VERIFY));

/** Verify's run of each evidence item, in its passes (the latest pass's, through latest()). */
export const verifyRuns = (e: Evaluation): Map<string, EvidenceRun> =>
  new Map(verifyAgents(e).flatMap((a) => a.result?.runs ?? []).map((r) => [r.evidence, r] as const));

/**
 * Whether an acceptance criterion or an invariant holds, from the runs of its evidence: failed as
 * soon as one of them failed, passed once one passed, else not run, else still waiting.
 */
export function proofOf(m: Manifest, id: string, runs: ReadonlyMap<string, Pick<EvidenceRun, "result">>): EvidenceRun["result"] | "waiting" {
  const results = evidenceFor(m, id).map((x) => runs.get(x.id)?.result);
  return results.includes("fail") ? "fail" : results.includes("pass") ? "pass" : results.includes("not_run") ? "not_run" : "waiting";
}

/** The departing decisions verify left to the user: their reason rests on an agreement it could not check. */
export const unconfirmed = (e: Evaluation): Set<string> => new Set(verifyAgents(e).flatMap((a) => a.result?.unconfirmed ?? []));
export const reviewers = (e: Evaluation) => e.agents.filter((a) => !a.criteria.includes(VERIFY));

/**
 * The evaluation as its latest passes leave it: each criterion counts only in the latest pass
 * that evaluates it, so a criterion whose latest pass is at work has no score yet. Verify
 * counts only on the latest analysis and commits: what it ran on others proves nothing of these.
 */
export function latest(e: Evaluation): Evaluation {
  const last = new Map<CriterionId, string>();
  for (const a of e.agents) {
    if (a.status === "dropped") continue;
    for (const c of a.criteria) if (c !== VERIFY || ranOnLatest(e, a)) last.set(c, a.id);
  }
  return { ...e, agents: e.agents.map((a) => ({ ...a, criteria: a.criteria.filter((c) => last.get(c) === a.id) })).filter((a) => a.criteria.length) };
}

const ranOnLatest = (e: Pick<Evaluation, "analysis" | "baseSha" | "headSha">, a: Pick<Agent, "analysis" | "baseSha" | "headSha">) =>
  a.analysis === e.analysis && a.baseSha === e.baseSha && a.headSha === e.headSha;

/**
 * Where verify is: at work (on any commit: lr takes no other verify pass meanwhile), done
 * on the latest analysis and commits, run on earlier ones only, or not run.
 */
export function verifyStatus(e: Evaluation): "none" | "outdated" | "running" | "done" {
  if (verifyAgents(e).some((x) => x.status === "waiting")) return "running";
  if (verifyAgents(latest(e)).length) return "done";
  return verifyAgents(e).some((x) => x.status === "done") ? "outdated" : "none";
}

/** What lr show and the page say of verify when it has no score on the latest analysis and commits. */
export const VERIFY_WAITING = { none: "not run yet", outdated: "not run on the latest commit and analysis", running: "at work" } as const;

/**
 * What lr show and the page say of verify when it has no score on the latest analysis and commits:
 * on a branch reviewed without an analysis, that it has nothing to judge.
 */
export function verifyWaiting(e: Evaluation): string | null {
  const status = verifyStatus(e);
  if (status === "done") return null;
  return status === "none" && !e.manifest ? "no analysis to verify" : VERIFY_WAITING[status];
}

/** Where the detailed review is: not asked yet (draft), at work, or done. */
export function reviewStatus(e: Evaluation): EvaluationSummary["status"] {
  const a = reviewers(e);
  return !a.length ? "draft" : a.some((x) => x.status === "waiting") ? "running" : "done";
}

/** The agents' overall score per criterion, the lowest when several agents scored it (the latest pass only, through latest()). */
export function overall(e: Evaluation): Partial<Record<CriterionId, number>> {
  const res: Partial<Record<CriterionId, number>> = Object.create(null);
  for (const a of e.agents) {
    if (!done(a)) continue;
    for (const s of a.result!.summary) {
      if (!a.criteria.includes(s.criterion)) continue;
      res[s.criterion] = Math.min(res[s.criterion] ?? MAX_SCORE, s.score);
    }
  }
  return res;
}

export function evalStatus(e: Evaluation): EvaluationSummary["status"] {
  if (!e.agents.length) return "draft";
  return e.agents.some((a) => a.status === "waiting") ? "running" : "done";
}

export function summarize(e: Evaluation, remarks: Remark[]): EvaluationSummary {
  return {
    id: e.id,
    base: e.base,
    head: e.head,
    headSha: e.headSha,
    intent: e.intent,
    createdAt: e.createdAt,
    status: evalStatus(e),
    scores: overall(latest(e)),
    open: remarks.filter(isOpen).length,
  };
}

/** The hue of a score: red at 0, through orange and yellow, to green at 10. `good` is where it turns from yellow to green (remarkGood for a remark). */
export function scoreHue(score: number, good = GOOD_SCORE): number {
  const s = Math.max(0, Math.min(MAX_SCORE, score)) / MAX_SCORE;
  const g = Math.max(0, Math.min(MAX_SCORE, good)) / MAX_SCORE;
  // Below the "good" mark the hue climbs from red (0) to yellow (50); from it, to green (135).
  if (s < g) return (s / g) * 50;
  return g >= 1 ? 135 : 50 + ((s - g) / (1 - g)) * 85;
}

export const scoreLabel = (score: number | null) =>
  score === null ? "not scored" : score >= 9 ? "good" : score >= GOOD_SCORE ? "fine" : score >= 5 ? "to look at" : score >= 3 ? "problem" : "serious problem";

/**
 * A finding's score, from what it does and who meets it: the reviewer gives the facts, lr the
 * number, which orders the remarks and colours them. Whether it blocks is its criterion's rule.
 */
const SCORES: Record<Harm, Record<Reach, number>> = {
  breaks: { normal: 3, maintainer: 5, rare: 6 },
  misleads: { normal: 5, maintainer: 6, rare: 7 },
  slows: { normal: 7, maintainer: 7, rare: 8 },
  polish: { normal: 9, maintainer: 9, rare: 9 },
};
export const scoreOf = (harm: Harm, reach: Reach): number => SCORES[harm][reach];

export const ruleOf = (e: Pick<Evaluation, "criteria">, criterion: CriterionId): BlockRule => e.criteria.find((c) => c.id === criterion)?.blocks ?? DEFAULT_BLOCKS;

/** Whether a finding blocks the change by its criterion's rule. The others are nitpicks the owner may leave. */
export const blocksBy = (rule: BlockRule, f: { harm: Harm; reach: Reach }) => rule.harms.includes(f.harm) && rule.reaches.includes(f.reach);

/** Where a remark's colour turns green: a blocking remark never does, a nitpick never reads red. */
export const remarkGood = (r: Pick<Remark, "blocking">) => (r.blocking ? MAX_SCORE : 0);

/** A rule as lr show, lr criteria and the page name it: "breaks or misleads, normal reach". */
export function ruleText(rule: BlockRule): string {
  if (!rule.harms.length) return "no finding blocks";
  if (rule.harms.length === HARMS.length && rule.reaches.length === REACHES.length) return "every finding blocks";
  const or = (xs: readonly string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}` : xs[0]!);
  return `${or(rule.harms)}, ${rule.reaches.length === REACHES.length ? "any" : or(rule.reaches)} reach`;
}
