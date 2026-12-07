// How the agents' scores combine into what the UI colours. Pure: shared with the web UI.

import { changesLineOf, placeCovers, pointWhere } from "./places.ts";
import { findingId, ACCEPTANCE, DEFAULT_MINIMUM, NO_PLACE, type Agent, type AgentResult, type CriterionId, type Evaluation, type EvaluationSummary, type Finding, type DiffLine, type OwnerResponse, type Part, type VerdictRef, type EvidenceRun, type Manifest } from "./model.ts";
import { evidenceFor } from "./manifest.ts";

export const MAX_SCORE = 10;
export const FINDING_MAX = MAX_SCORE - 1;
/** At or above it, a score reads as fine on the page (its colour, its label). Whether a finding blocks is its criterion's minimum. */
export const GOOD_SCORE = 8;

/** The aggregate lens uses an ID that cannot be a criterion filename. */
export const ALL_CRITERIA = "*";
export type Lens = CriterionId | typeof ALL_CRITERIA;

export interface CriterionScore {
  criterion: CriterionId;
  score: number;
}

export interface Note extends CriterionScore {
  agent: string;
  note: string;
}

export interface FindingRef extends Finding {
  agent: string;
  /** Its id, which the owner's response names (4.a2.3). */
  id: string;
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

/** Each part's score per criterion the finished reviewers scored: its worst point, else 10. */
export function partScores(e: Evaluation, byPart: Map<string, Finding[]>, partIds: string[]): Map<string, CriterionScore[]> {
  const criteria = [...new Set(reviewers(e).filter(done).flatMap((a) => a.criteria))];
  const worst = (id: string, criterion: CriterionId) => lowest((byPart.get(id) ?? []).filter((p) => p.criterion === criterion).map((p) => p.score)) ?? MAX_SCORE;
  return new Map(partIds.map((id) => [id, criteria.map((criterion) => ({ criterion, score: worst(id, criterion) }))]));
}

/** Every score given to each manifest item (`decision:<id>`…), by agent and criterion. */
export const contextNotes = (e: Evaluation): Map<string, Note[]> => byKey(e, (r) => r.context ?? [], (c) => c.item, note);

export function findings(e: Evaluation): FindingRef[] {
  return e.agents
    .filter(done)
    .flatMap((a) => a.result!.findings.flatMap((f, i) => (a.criteria.includes(f.criterion) ? [{ ...f, agent: a.id, id: findingId(e.id, a.id, i) }] : [])))
    .sort((x, y) => x.score - y.score);
}

/** The reviewers' verdicts on each of the owner's responses, by finding id. */
export const verdicts = (e: Evaluation): Map<string, VerdictRef[]> =>
  byKey(e, (r) => r.verdicts ?? [], (v) => v.finding, (a, v) => ({ agent: a.id, verdict: v.verdict, note: v.note, ...(v.place ? { place: v.place } : {}) }));

const lowest = (scores: number[]) => (scores.length ? Math.min(...scores) : null);

/** Acceptance's agents, and the reviewers of the other criteria (the detailed review). */
export const acceptanceAgents = (e: Evaluation) => e.agents.filter((a) => a.criteria.includes(ACCEPTANCE));

/** Acceptance's run of each evidence item: its own, or the one carried from the previous round on the same commit. */
export const acceptanceRuns = (e: Evaluation): Map<string, EvidenceRun> =>
  new Map([...(e.carried ?? []), ...acceptanceAgents(e).flatMap((a) => a.result?.runs ?? [])].map((r) => [r.evidence, r] as const));

/**
 * Whether an acceptance criterion or an invariant holds, from the runs of its evidence: failed as
 * soon as one of them failed, passed once one passed, else not run, else still waiting.
 */
export function proofOf(m: Manifest, id: string, runs: ReadonlyMap<string, Pick<EvidenceRun, "result">>): EvidenceRun["result"] | "waiting" {
  const results = evidenceFor(m, id).map((x) => runs.get(x.id)?.result);
  return results.includes("fail") ? "fail" : results.includes("pass") ? "pass" : results.includes("not_run") ? "not_run" : "waiting";
}

/** The departing decisions Acceptance left to the user: their reason rests on an agreement it could not check. */
export const unconfirmed = (e: Evaluation): Set<string> => new Set(acceptanceAgents(e).flatMap((a) => a.result?.unconfirmed ?? []));
export const reviewers = (e: Evaluation) => e.agents.filter((a) => !a.criteria.includes(ACCEPTANCE));

/**
 * The evaluation as its Acceptance is shown: with its own Acceptance when it has one, else with
 * the latest one of the earlier rounds (a detailed review round runs no Acceptance). `from` is the
 * evaluation that Acceptance ran in, null when it is this one or none ran yet.
 */
export function shownAcceptance(e: Evaluation): { e: Evaluation; from: number | null } {
  const prior = e.priorAcceptance;
  if (acceptanceAgents(e).length || !prior) return { e, from: null };
  return { e: { ...e, agents: [...prior.agents, ...e.agents], carried: [...(prior.carried ?? []), ...(e.carried ?? [])] }, from: prior.from };
}

/** Where Acceptance is: not run, at work, or done. */
export function acceptanceStatus(e: Evaluation): "none" | "running" | "done" {
  const a = acceptanceAgents(e);
  return !a.length ? "none" : a.every((x) => x.status === "done") ? "done" : "running";
}

/** Where the detailed review is: not asked yet (draft), at work, or done. */
export function reviewStatus(e: Evaluation): EvaluationSummary["status"] {
  const a = reviewers(e);
  return !a.length ? "draft" : a.every((x) => x.status === "done") ? "done" : "running";
}

/** The criteria the lens looks at, among those the detailed review asked for (Acceptance scores no code). */
export function lensCriteria(e: Evaluation, lens: Lens): CriterionId[] {
  const asked = [...new Set(reviewers(e).flatMap((a) => a.criteria))];
  return lens === ALL_CRITERIA ? asked : asked.filter((c) => c === lens);
}

export const inLens = (x: { criterion: CriterionId }, lens: Lens) => lens === ALL_CRITERIA || x.criterion === lens;

/** A part's score under a lens: the lowest of its scores, null when nobody scored it yet. */
export function partScore(scores: CriterionScore[] | undefined, lens: Lens): number | null {
  return lowest((scores ?? []).filter((n) => inLens(n, lens)).map((n) => n.score));
}

export const firstLocatedRefusal = (vs: VerdictRef[]) => vs.find((v) => v.verdict === "not_fixed" && v.place);

/** The score of a part's changed lines before the points on some of them: the worst point of the part on none of its changed lines, else 10. */
export function partBackground(part: Part, points: Finding[]): number {
  const onNoChangedLine = points.filter((p) => !changesLineOf(part, p));
  return Math.min(MAX_SCORE, ...onNoChangedLine.map((p) => p.score));
}

/** A line's score: its part's, lowered by the part's points that point at it. */
export function lineScore(base: number | null, line: DiffLine, pointsInLens: Finding[]): number | null {
  const hits = pointsInLens.filter((f) => placeCovers(f, line)).map((f) => f.score);
  return lowest([...(base === null ? [] : [base]), ...hits]);
}

/** The agents' overall score per criterion, the lowest when several agents scored it. */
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
  return e.agents.every((a) => a.status === "done") ? "done" : "running";
}

export function summarize(e: Evaluation): EvaluationSummary {
  return {
    id: e.id,
    base: e.base,
    head: e.head,
    headSha: e.headSha,
    intent: e.intent,
    createdAt: e.createdAt,
    status: evalStatus(e),
    scores: overall(e),
  };
}

/** The hue of a score: red at 0, through orange and yellow, to green at 10. `good` is where it turns from yellow to green: a point's criterion's minimum. */
export function scoreHue(score: number, good = GOOD_SCORE): number {
  const s = Math.max(0, Math.min(MAX_SCORE, score)) / MAX_SCORE;
  const g = Math.max(0, Math.min(MAX_SCORE, good)) / MAX_SCORE;
  // Below the "good" mark the hue climbs from red (0) to yellow (50); from it, to green (135).
  if (s < g) return (s / g) * 50;
  return g >= 1 ? 135 : 50 + ((s - g) / (1 - g)) * 85;
}

export const scoreLabel = (score: number | null) =>
  score === null ? "not scored" : score >= 9 ? "good" : score >= GOOD_SCORE ? "fine" : score >= 5 ? "to look at" : score >= 3 ? "problem" : "serious problem";

export const minimumOf = (e: Pick<Evaluation, "criteria">, criterion: CriterionId): number => e.criteria.find((c) => c.id === criterion)?.minimum ?? DEFAULT_MINIMUM;

/** The points that do not block are nitpicks the owner may leave. */
export const blocks = (e: Pick<Evaluation, "criteria">, p: { criterion: CriterionId; score: number }) => p.score < minimumOf(e, p.criterion);

/** A point: a finding of this round, or a fix of the previous round its reviewers did not accept. */
export interface ReviewPoint extends FindingRef {
  /** Its criterion's minimum, which its colour is read against. */
  minimum: number;
  /** Set for a fix not accepted: where the point was, in the code of its round, and what still fails. */
  notFixed?: { where: string; note: string };
}

/** The contestations still open: those the reviewers did not all accept (agree, or fixed). A closed one is not shown to the user. */
export function openContests(e: Evaluation, acceptance: boolean): OwnerResponse[] {
  const judged = verdicts(e);
  return (e.responses ?? []).filter((r) => {
    if (!r.contest || (r.point.criterion === ACCEPTANCE) !== acceptance) return false;
    const vs = judged.get(r.finding) ?? [];
    return !vs.length || vs.some((v) => v.verdict === "disagree" || v.verdict === "not_fixed");
  });
}

/** What the Review page and lr show list: this round's points below their criterion's minimum (to fix), the others (minor), and the contestations. */
export interface ReviewPoints {
  toFix: ReviewPoint[];
  minor: ReviewPoint[];
  /** The owner's disputes of this round (C1, C2…) still open, for the user to accept or refuse. */
  contested: OwnerResponse[];
}

/** The fixes of the previous round the reviewers did not accept, placed where a reviewer says the problem still is. Acceptance's are on the Request tab. */
export function notFixedPoints(e: Evaluation): Omit<ReviewPoint, "minimum">[] {
  const judged = verdicts(e);
  return (e.responses ?? []).flatMap((r) => {
    if (r.point.criterion === ACCEPTANCE) return [];
    const v = (judged.get(r.finding) ?? []).filter((x) => x.verdict === "not_fixed");
    if (!v.length) return [];
    const p = r.point;
    const note = v.map((x) => x.note).filter(Boolean).join(" ");
    const placed = firstLocatedRefusal(v);
    const place = placed?.place ?? NO_PLACE;
    return [{ agent: (placed ?? v[0]!).agent, id: r.finding, ...place, criterion: p.criterion, score: p.score, title: p.title, detail: p.detail, fix: "", notFixed: { where: pointWhere(p), note } }];
  });
}

export const codePoints = (e: Evaluation): ReviewPoint[] => [...findings(e), ...notFixedPoints(e)].map((p) => ({ ...p, minimum: minimumOf(e, p.criterion) }));

export function reviewPoints(e: Evaluation): ReviewPoints {
  const all = codePoints(e).sort((x, y) => x.score - y.score);
  return {
    toFix: all.filter((p) => blocks(e, p)),
    minor: all.filter((p) => !blocks(e, p)),
    contested: openContests(e, false),
  };
}

