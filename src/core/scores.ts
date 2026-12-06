// How the agents' scores combine into what the UI colours. Pure: shared with the web UI.

import { fileOf, lineNumberIn } from "./places.ts";
import { findingId, ACCEPTANCE, type Agent, type AgentResult, type CriterionId, type EvalFile, type Evaluation, type EvaluationSummary, type Finding, type DiffLine, type OwnerResponse, type Part, type VerdictRef, type VerificationRun } from "./model.ts";

export const MAX_SCORE = 10;
export const FINDING_MAX = MAX_SCORE - 1;
/** At or above it, a part reads as fine, and a finding is minor. */
export const GOOD_SCORE = 8;
/** At or below it, a point to fix shows on the Review page without asking for all of them. */
export const URGENT_SCORE = 6;

/** The aggregate lens uses an ID that cannot be a criterion filename. */
export const ALL_CRITERIA = "*";
export type Lens = CriterionId | typeof ALL_CRITERIA;

export interface CriterionScore {
  agent: string;
  criterion: CriterionId;
  score: number;
}

export interface Note extends CriterionScore {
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

/** Each part's score, by reviewer and criterion, from the points the code holds. */
export function partScores(e: Evaluation, partIds: string[]): Map<string, CriterionScore[]> {
  const worst = worstByPart(codePoints(e));
  const nothingFoundScoresMax = (agent: string, criterion: CriterionId, part: string) => worst.get(partKey(agent, criterion, part)) ?? MAX_SCORE;
  const finished = reviewers(e).filter(done);
  return new Map(partIds.map((id) => [id, finished.flatMap((a) => a.criteria.map((criterion) => ({ agent: a.id, criterion, score: nothingFoundScoresMax(a.id, criterion, id) })))]));
}

const partKey = (agent: string, criterion: CriterionId, part: string) => `${agent} ${criterion} ${part}`;

function worstByPart(points: FindingRef[]): Map<string, number> {
  const worst = new Map<string, number>();
  for (const p of points) {
    if (!p.part) continue;
    const key = partKey(p.agent, p.criterion, p.part);
    worst.set(key, Math.min(worst.get(key) ?? MAX_SCORE, p.score));
  }
  return worst;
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

/** Acceptance's run of each verification: its own, or the one carried from the previous round on the same commit. */
export const acceptanceRuns = (e: Evaluation): Map<string, VerificationRun> =>
  new Map([...(e.carried ?? []), ...acceptanceAgents(e).flatMap((a) => a.result?.runs ?? [])].map((r) => [r.verification, r] as const));

/** The deviations Acceptance left to the user: their reason rests on an agreement it could not check. */
export const unconfirmed = (e: Evaluation): Set<string> => new Set(acceptanceAgents(e).flatMap((a) => a.result?.unconfirmed ?? []));
export const reviewers = (e: Evaluation) => e.agents.filter((a) => !a.criteria.includes(ACCEPTANCE));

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

const inLens = (x: { criterion: CriterionId }, lens: Lens) => lens === ALL_CRITERIA || x.criterion === lens;

/** A part's score under a lens: the lowest of its scores, null when nobody scored it yet. */
export function partScore(scores: CriterionScore[] | undefined, lens: Lens): number | null {
  return lowest((scores ?? []).filter((n) => inLens(n, lens)).map((n) => n.score));
}

/** This line of the part, numbered in the version a finding's lines count in, with the finding's range; null when it names no line of the part. */
function findingLine(f: Finding, part: Part, line: DiffLine): { at: number; start: number; end: number } | null {
  if (f.part !== part.id || f.lineStart === null || !f.version) return null;
  const at = lineNumberIn(line, f.version);
  return at === null ? null : { at, start: f.lineStart, end: f.lineEnd ?? f.lineStart };
}

/** Whether a finding points at this line of the part. */
export function findingCovers(f: Finding, part: Part, line: DiffLine): boolean {
  const l = findingLine(f, part, line);
  return !!l && l.at >= l.start && l.at <= l.end;
}

/** Whether this line is the last one a finding points at: the Code page shows the finding under it. */
export function findingEndsOn(f: Finding, part: Part, line: DiffLine): boolean {
  const l = findingLine(f, part, line);
  return !!l && l.at === l.end;
}

export const shownInCode = (p: Finding, files: EvalFile[]) => !!p.part || !!fileOf(files, p);

/** The file of the diff that shows a point: the one holding its part, else the one it names. */
export const pointFile = (files: EvalFile[], p: Finding): EvalFile | undefined =>
  p.part ? files.find((f) => f.parts.some((x) => x.id === p.part)) : fileOf(files, p);

/** A point on a file outside its parts has no line to sit under: the Code tab shows it at the top of the file. */
export const filePoints = <P extends Finding>(points: P[], file: EvalFile, files: EvalFile[], lens: Lens): P[] =>
  points.filter((p) => !p.part && fileOf(files, p) === file && inLens(p, lens));

/** The refusal that says where a problem still is: the first not-fixed verdict that gives a place. */
export const refusalPlace = (vs: VerdictRef[]) => vs.find((v) => v.verdict === "not_fixed" && v.place);

/** The score of a part's changed lines before the points on some of them: the worst point of the part on none of its changed lines, else 10. */
export function partBackground(scored: number | null, part: Part, points: FindingRef[]): number | null {
  if (scored === null) return null;
  const onNoChangedLine = points.filter((p) => !part.lines.some((l) => l.t !== " " && findingCovers(p, part, l)));
  return lowest([MAX_SCORE, ...onNoChangedLine.map((p) => p.score)]);
}

/** A line's score: its part's, lowered by the findings that point at it. */
export function lineScore(base: number | null, part: Part, line: DiffLine, found: FindingRef[], lens: Lens): number | null {
  const hits = found.filter((f) => inLens(f, lens) && findingCovers(f, part, line)).map((f) => f.score);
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

/** The hue of a score: red at 0, through orange and yellow, to green at 10. */
export function scoreHue(score: number): number {
  const s = Math.max(0, Math.min(MAX_SCORE, score)) / MAX_SCORE;
  // Below the "good" mark the hue climbs from red (0) to yellow (50); above it, to green (135).
  const good = GOOD_SCORE / MAX_SCORE;
  return s < good ? (s / good) * 50 : 50 + ((s - good) / (1 - good)) * 85;
}

export const scoreLabel = (score: number | null) =>
  score === null ? "not scored" : score >= 9 ? "good" : score >= GOOD_SCORE ? "fine" : score >= 5 ? "to look at" : score >= 3 ? "problem" : "serious problem";

/** A point to fix: a finding of this round, or a fix of the previous round its reviewers did not accept. */
export interface ReviewPoint extends FindingRef {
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

/** What the Review page and lr show list: this round's points to fix, its minor findings, and the contestations. */
export interface ReviewPoints {
  toFix: ReviewPoint[];
  minor: FindingRef[];
  /** The owner's disputes of this round (C1, C2…) still open, for the user to accept or refuse. */
  contested: OwnerResponse[];
}

/** The fixes of the previous round the reviewers did not accept, placed where a reviewer says the problem still is. Acceptance's are on the Request tab. */
export function notFixedPoints(e: Evaluation): ReviewPoint[] {
  const judged = verdicts(e);
  return (e.responses ?? []).flatMap((r) => {
    if (r.point.criterion === ACCEPTANCE) return [];
    const v = (judged.get(r.finding) ?? []).filter((x) => x.verdict === "not_fixed");
    if (!v.length) return [];
    const p = r.point;
    const note = v.map((x) => x.note).filter(Boolean).join(" ");
    const placed = refusalPlace(v);
    const place = placed?.place ?? { path: null, lineStart: null, lineEnd: null, version: null, part: null };
    return [{ agent: (placed ?? v[0]!).agent, id: r.finding, ...place, criterion: p.criterion, score: p.score, title: p.title, detail: p.detail, fix: "", notFixed: { where: p.where, note } }];
  });
}

/** What the code holds: this round's findings, and the problems its reviewers say a fix left. */
export const codePoints = (e: Evaluation): ReviewPoint[] => [...findings(e), ...notFixedPoints(e)];

export function reviewPoints(e: Evaluation): ReviewPoints {
  const all = findings(e);
  const notFixed = notFixedPoints(e);
  return {
    toFix: [...all.filter((f) => f.score < GOOD_SCORE), ...notFixed].sort((x, y) => x.score - y.score),
    minor: all.filter((f) => f.score >= GOOD_SCORE),
    contested: openContests(e, false),
  };
}

