// How the agents' scores combine into what the UI colours. Pure: shared with the web UI.

import { partRange } from "./parts.ts";
import { findingId, type Agent, type CriterionId, type Evaluation, type EvaluationSummary, type Finding, type DiffLine, type Part, type Verdict } from "./model.ts";

export const MAX_SCORE = 10;
/** At or above it, a part reads as fine. */
export const GOOD_SCORE = 8;

/** The aggregate lens uses an ID that cannot be a criterion filename. */
export const ALL_CRITERIA = "*";
export type Lens = CriterionId | typeof ALL_CRITERIA;

export interface Note {
  agent: string;
  criterion: CriterionId;
  score: number;
  note: string;
}

export interface FindingRef extends Finding {
  agent: string;
  /** Its id, which the owner's response names (4.a2.3). */
  id: string;
}

const done = (a: Agent) => a.status === "done" && a.result;

/** Every score given to each part, by agent and criterion. */
export function partNotes(e: Evaluation): Map<string, Note[]> {
  const res = new Map<string, Note[]>();
  for (const a of e.agents) {
    if (!done(a)) continue;
    for (const p of a.result!.parts)
      for (const s of p.scores) {
        if (!a.criteria.includes(s.criterion)) continue;
        const list = res.get(p.part) ?? [];
        list.push({ agent: a.id, criterion: s.criterion, score: s.score, note: s.note });
        res.set(p.part, list);
      }
  }
  return res;
}

/** Every score given to each manifest item (`decision:<id>`…), by agent and criterion. */
export function contextNotes(e: Evaluation): Map<string, Note[]> {
  const res = new Map<string, Note[]>();
  for (const a of e.agents) {
    if (!done(a)) continue;
    for (const c of a.result!.context ?? []) {
      if (!a.criteria.includes(c.criterion)) continue;
      const list = res.get(c.item) ?? [];
      list.push({ agent: a.id, criterion: c.criterion, score: c.score, note: c.note });
      res.set(c.item, list);
    }
  }
  return res;
}

export function findings(e: Evaluation): FindingRef[] {
  return e.agents
    .filter(done)
    .flatMap((a) => a.result!.findings.flatMap((f, i) => (a.criteria.includes(f.criterion) ? [{ ...f, agent: a.id, id: findingId(e.id, a.id, i) }] : [])))
    .sort((x, y) => x.score - y.score);
}

export interface VerdictRef {
  agent: string;
  verdict: Verdict;
  note: string;
}

/** The reviewers' verdicts on each of the owner's responses, by finding id. */
export function verdicts(e: Evaluation): Map<string, VerdictRef[]> {
  const res = new Map<string, VerdictRef[]>();
  for (const a of e.agents) {
    if (!done(a)) continue;
    for (const v of a.result!.verdicts ?? []) {
      if (!a.criteria.includes(v.criterion)) continue;
      const list = res.get(v.finding) ?? [];
      list.push({ agent: a.id, verdict: v.verdict, note: v.note });
      res.set(v.finding, list);
    }
  }
  return res;
}

const lowest = (scores: number[]) => (scores.length ? Math.min(...scores) : null);

/** The criteria the lens looks at, among those the evaluation asked for. */
export function lensCriteria(e: Evaluation, lens: Lens): CriterionId[] {
  const asked = [...new Set(e.agents.flatMap((a) => a.criteria))];
  return lens === ALL_CRITERIA ? asked : asked.filter((c) => c === lens);
}

/** A part's score under a lens: the lowest of its scores, null when nobody scored it yet. */
export function partScore(notes: Note[] | undefined, lens: Lens): number | null {
  return lowest((notes ?? []).filter((n) => lens === ALL_CRITERIA || n.criterion === lens).map((n) => n.score));
}

/** The line's number on the side the part's findings count from, null for a line not on it. */
function lineOn(part: Part, line: DiffLine): number | null {
  const side = partRange(part).side;
  if (side === "new" && line.t === "-") return null;
  return side === "new" ? line.n : line.o;
}

/** Whether a finding points at this line of the part. */
export function findingCovers(f: Finding, part: Part, line: DiffLine): boolean {
  if (f.part !== part.id || f.lineStart === null) return false;
  const at = lineOn(part, line);
  return at !== null && at >= f.lineStart && at <= (f.lineEnd ?? f.lineStart);
}

/** Whether this line is the last one a finding points at: the Code page shows the finding under it. */
export function findingEndsOn(f: Finding, part: Part, line: DiffLine): boolean {
  return findingCovers(f, part, line) && lineOn(part, line) === (f.lineEnd ?? f.lineStart);
}

/** A line's score: its part's, lowered by the findings that point at it. */
export function lineScore(base: number | null, part: Part, line: DiffLine, found: FindingRef[], lens: Lens): number | null {
  const hits = found.filter((f) => (lens === ALL_CRITERIA || f.criterion === lens) && findingCovers(f, part, line)).map((f) => f.score);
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
