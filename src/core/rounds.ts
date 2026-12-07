// The rounds of a branch's review: the numbered list of a round's points, what a round leaves open,
// and how the owner's manifest answers it. Pure: Evals finds the previous round and stores what
// this resolves.

import { ACCEPTANCE, LrError, type Evaluation, type EvaluationSpec, type Extract, type FindingSnapshot, type Manifest, type OwnerResponse, type PointStatus, type RoundPoint, type Rulings, type SettledPoint, type VerdictRef } from "./model.ts";
import { contextItems } from "./manifest.ts";
import { readAt, whereText, type CodeSource } from "./extracts.ts";
import { acceptanceAgents, blocks, findings, minimumOf, reviewers, verdicts } from "./scores.ts";

/** Where a point is, as lr show and the prompts write it: an Acceptance point is on the request. */
export const pointWhere = (p: Pick<FindingSnapshot, "locations" | "criterion">) => whereText(p.locations, p.criterion === ACCEPTANCE);

export const pointLine = (p: FindingSnapshot) => `${p.id} [${p.criterion} ${p.score}/10] ${p.title} (${pointWhere(p)})`;

export interface OpenPoint {
  point: FindingSnapshot;
  reason: OwnerResponse["reason"];
  /** What the reviewers answered to the owner's previous response. */
  objection?: string;
}

export const NO_RULINGS: Rulings = { declined: [], accepted: [] };

export type Round = Pick<EvaluationSpec, "previous" | "responses" | "settled">;

/** A target branch's name, however it was spelled: main, refs/heads/main and origin/main are one target. */
export const branchName = (base: string) => base.trim().replace(/^refs\/heads\//, "").replace(/^(refs\/remotes\/)?origin\//, "");

/** Acceptance's items below 10: each is a point, named by its item. */
function acceptancePoints(e: Evaluation): FindingSnapshot[] {
  const titles = new Map((e.manifest ? contextItems(e.manifest) : []).map((x) => [x.item, x.title] as const));
  return acceptanceAgents(e)
    .flatMap((a) => (a.result?.context ?? []).filter((c) => c.criterion === ACCEPTANCE && c.score < 10))
    .map((c) => ({ id: c.item, evaluation: e.id, criterion: ACCEPTANCE, score: c.score, title: titles.get(c.item) ?? c.item, detail: c.note, fix: "", locations: [] }));
}

/** Whether a response contests the point: it disputes it, or fixes it another way than proposed. */
const contests = (r: Pick<OwnerResponse, "status">) => r.status !== "fixed";

/** Whether a point is a contestation: the owner disputed it, or fixed it another way than proposed. */
export const isContestation = (p: Pick<RoundPoint, "response">) => !!p.response && contests(p.response);

/** A verdict that refuses the owner's answer: a fix not accepted, or a dispute the reviewer disagrees with. */
export const refuses = (v: Pick<VerdictRef, "verdict">) => v.verdict === "disagree" || v.verdict === "not_fixed";

/**
 * Whether the reviewers could judge the round's responses to their points: only when one of them
 * handed in, which none does in a round of Acceptance's own loop, nor in one that ran Acceptance
 * alone. A round whose reviewers ran judges them, even one whose policy dropped a point's
 * criterion: no later round could judge that one either.
 */
const judgedIn = (e: Evaluation) => reviewers(e).some((a) => a.status === "done");

const contested = (vs: VerdictRef[]): PointStatus =>
  vs.some(refuses) ? "contested, reviewer disagrees" : vs.length ? "contested, reviewer agrees" : "contested, not checked";

/**
 * Where an owner's response leaves its point, by the reviewers' verdicts (the user rules on it in
 * the next round). Acceptance scores its items again each round: its own score says whether a
 * point it made still holds. A response given in a round no reviewer ran in (Acceptance's own loop,
 * a round of Acceptance alone) stays open, for the next round's reviewers to judge. A fix the
 * reviewers did not accept stays open; so does a contestation they did not all accept.
 */
function answered(r: OwnerResponse, vs: VerdictRef[], stillLow: boolean, judging: boolean): { status: PointStatus; open: boolean } {
  const contestation = contests(r);
  const open =
    r.point.criterion === ACCEPTANCE
      ? stillLow
      : !judging || (contestation ? !(vs.length && !vs.some(refuses)) : vs.some(refuses));
  if (contestation) return { open, status: open ? contested(vs) : "contestation accepted" };
  return { open, status: !open ? "fixed" : vs.length ? "not fixed" : "fixed, not checked" };
}

/**
 * The points of a round, numbered, once every reviewer handed in (null before): its findings and
 * Acceptance's items below 10, the earlier points the owner answered in it, and the contestations
 * the user accepted for it. Acceptance's points come first, then the reviewers': in each, the open
 * points (the reviewers' to fix before their minor ones), then those closed in this round, each
 * lowest score first. A point's number is its index in that list. `previous` gives the numbers of
 * the round before.
 */
export function roundPoints(e: Evaluation, previous: RoundPoint[] | null = null): RoundPoint[] | null {
  if (!e.agents.length || e.agents.some((a) => a.status !== "done")) return null;
  const judged = verdicts(e);
  const responses = e.responses ?? [];
  const low = new Map(acceptancePoints(e).map((p) => [p.id, p] as const));
  type Row = Omit<RoundPoint, "number" | "previous" | "minimum">;
  const rows: Row[] = findings(e).map((f) => ({ id: f.id, criterion: f.criterion, score: f.score, title: f.title, detail: f.detail, fix: f.fix, status: "new", open: true, locations: f.locations }));
  for (const p of low.values()) if (!responses.some((r) => r.finding === p.id)) rows.push({ ...p, status: "new", open: true });
  for (const r of responses) {
    const vs = judged.get(r.finding) ?? [];
    const now = low.get(r.finding);
    const p = r.point;
    rows.push({ id: r.finding, criterion: p.criterion, score: now?.score ?? p.score, title: p.title, detail: now?.detail ?? p.detail, fix: p.fix, ...answered(r, vs, !!now, judgedIn(e)), locations: p.locations, response: r, verdicts: vs });
  }
  for (const s of e.settled ?? []) {
    // Acceptance scores its items again: one it raised again in this round is a new point, listed once.
    if (!s.byUser || s.evaluation !== e.previous || rows.some((p) => p.id === s.response.point.id)) continue;
    const p = s.response.point;
    rows.push({ id: p.id, criterion: p.criterion, score: p.score, title: p.title, detail: p.detail, fix: p.fix, status: "accepted by the user", open: false, locations: p.locations, response: s.response, verdicts: [] });
  }
  const before = new Map((previous ?? []).map((p) => [p.id, p.number] as const));
  // The points of the wave that handed in first come first, so that they keep the numbers the user
  // saw when the next wave joins the round: Acceptance's before the first detailed review, the
  // reviewers' when Acceptance runs after them, at the end of a series. Agents are listed in the
  // order they were added. The reviewers' points to fix come before their minor ones.
  const acceptanceFirst = e.agents.findIndex((a) => a.criteria.includes(ACCEPTANCE)) <= Math.max(0, e.agents.findIndex((a) => !a.criteria.includes(ACCEPTANCE)));
  const rank = (p: Row) => [Number((p.criterion === ACCEPTANCE) !== acceptanceFirst), Number(!p.open), Number(!blocks(e, p)), p.score];
  const ordered = [...rows].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x.reduce((d, v, i) => d || v - y[i]!, 0);
  });
  return ordered.map((p, i) => ({ ...p, number: i + 1, previous: before.get(p.id) ?? null, minimum: minimumOf(e, p.criterion) }));
}

const objection = (vs: VerdictRef[]) => vs.map((v) => v.note).filter(Boolean).join(" ") || undefined;

const REASON: Partial<Record<PointStatus, OwnerResponse["reason"]>> = { new: "finding", "not fixed": "not_fixed" };

/**
 * The contestations of a round, which the user may settle by number in the next one: the points
 * answered by a dispute or another fix, whether the reviewers agreed or not, but those the user
 * already accepted. A round of Acceptance alone offers only Acceptance's: the reviewers' have not
 * been judged, and their numbers change once they are.
 */
export const contestations = (e: Evaluation, list: RoundPoint[]) =>
  list.filter((p) => isContestation(p) && p.status !== "accepted by the user" && (p.criterion === ACCEPTANCE || judgedIn(e)));

/** The user's rulings on the previous round's contestations, by number, as the points' ids. */
export function rulingsOf(prev: Evaluation, list: RoundPoint[], m: Pick<Manifest, "declined" | "accepted">): Rulings {
  const open = contestations(prev, list);
  const idOf = (n: number) => {
    const p = open.find((x) => x.number === n);
    if (p) return p.id;
    const known = open.length ? ` (its contestations: ${open.map((x) => x.number).join(", ")})` : "";
    throw new LrError(`Point ${n} of evaluation #${prev.id} is no contestation the user may settle${known}.`);
  };
  return { declined: m.declined.map(idOf), accepted: m.accepted.map(idOf) };
}

/** Where a point still is: where its reviewers said, for a fix they did not accept; else where it was. */
const stillAt = (p: RoundPoint): Extract[] => (p.verdicts ?? []).find((v) => v.verdict === "not_fixed" && v.locations?.length)?.locations ?? p.locations;

/**
 * The points a round leaves to the next one: the open points of its list but the contestations the
 * user accepted, and those the user refused, even one the reviewers agreed with: it must be fixed.
 */
export function openPoints(prev: Evaluation, rulings: Rulings = NO_RULINGS, list = roundPoints(prev) ?? []): OpenPoint[] {
  return list
    .filter((p) => (p.open || rulings.declined.includes(p.id)) && !rulings.accepted.includes(p.id))
    .map((p) => {
      const point: FindingSnapshot = {
        id: p.id,
        evaluation: p.response?.point.evaluation ?? prev.id,
        criterion: p.criterion,
        score: p.score,
        title: p.title,
        detail: p.detail,
        fix: p.fix,
        locations: stillAt(p),
      };
      // An answer no reviewer could judge keeps its reason and objection: a refused contestation must still be fixed.
      const unjudged = !!p.response && p.criterion !== ACCEPTANCE && !judgedIn(prev);
      const against = unjudged ? p.response!.objection : objection((p.verdicts ?? []).filter(refuses));
      const reason = rulings.declined.includes(p.id) || (unjudged && p.response!.reason === "declined") ? "declined" : unjudged ? "unjudged" : (REASON[p.status] ?? "disagreed");
      return { point, reason, ...(against ? { objection: against } : {}) };
    });
}

const MISSING_HINT: Record<OwnerResponse["reason"], string> = {
  finding: "",
  not_fixed: ": the reviewers judged its fix insufficient",
  disagreed: ": the reviewers did not agree with your dispute, answer their reason or fix it",
  declined: ": the user refused its contestation, fix it",
  unjudged: ": it was answered in a round no reviewer ran in, such as one of Acceptance's own loop, so give your response again",
};

/** What the manifest gets wrong in answering the open points: one line each, none when it answers them all. */
export function answerIssues(prevId: number, open: OpenPoint[], m: Manifest): string[] {
  const given = new Map(m.responses.map((r) => [r.finding, r] as const));
  const isOpen = new Set(open.map((o) => o.point.id));
  const missing = open.filter((o) => !given.has(o.point.id)).map((o) => `no response to ${pointLine(o.point)}${MISSING_HINT[o.reason]}`);
  const unknown = m.responses.filter((r) => !isOpen.has(r.finding)).map((r) => `${r.finding} is not a point evaluation #${prevId} left open`);
  const disputedAgain = open
    .filter((o) => o.reason === "declined" && given.get(o.point.id)?.status === "disputed")
    .map((o) => `${o.point.id}: the user refused its contestation, so it must be fixed, not disputed again`);
  return [...missing, ...unknown, ...disputedAgain];
}

/** The points closed for good after a round: those closed before, the contestations its reviewers accepted, and those the user accepted. */
export function settledAfter(prev: Evaluation, list: RoundPoint[], rulings: Rulings): SettledPoint[] {
  const closed = list.filter((p) => p.response && !rulings.declined.includes(p.id) && (p.status === "contestation accepted" || rulings.accepted.includes(p.id)));
  return [...(prev.settled ?? []), ...closed.map((p) => ({ evaluation: prev.id, response: p.response!, byUser: rulings.accepted.includes(p.id) }))];
}

/** The code of the owner's locations, at the new head, or all that keeps lr from reading them. */
function ownerExtracts(m: Manifest, code: CodeSource): { byPoint: Map<string, Extract[]>; issues: string[] } {
  const byPoint = new Map<string, Extract[]>();
  const issues: string[] = [];
  for (const r of m.responses) {
    const read = r.locations.map((loc) => readAt(loc, code));
    read.forEach((x, i) => typeof x === "string" && issues.push(`the response to ${r.finding}, location ${i + 1}: ${x}`));
    byPoint.set(r.finding, read.filter((x): x is Extract => typeof x !== "string"));
  }
  return { byPoint, issues };
}

/**
 * Resolves the round the manifest opens: a first round, a fresh start (which answers nothing,
 * and keeps the points closed), or a round that answers every point the previous one left, its
 * locations read at the new head.
 */
export function resolveRound(prev: Evaluation | null, m: Manifest, fresh: boolean, code: CodeSource): Round {
  if (fresh || !prev) {
    if (m.responses.length || m.declined.length || m.accepted.length)
      throw new LrError(
        fresh
          ? "A fresh start answers no earlier round: remove responses, declined and accepted from the manifest."
          : "This is the first round of this branch: there is no earlier point to respond to. Remove responses, declined and accepted from the manifest.",
      );
    return { previous: null, responses: [], settled: prev?.settled ?? [] };
  }
  const list = roundPoints(prev) ?? [];
  const rulings = rulingsOf(prev, list, m);
  const open = openPoints(prev, rulings, list);
  const answers = answerIssues(prev.id, open, m);
  const { byPoint, issues } = ownerExtracts(m, code);
  if (answers.length || issues.length) {
    const points = `${open.length} point${open.length === 1 ? "" : "s"}`;
    throw new LrError(`Evaluation #${prev.id} left ${points} to answer: the manifest needs one response each (responses: fixed, other_fix or disputed).
${[...answers, ...issues].map((i) => `- ${i}`).join("\n")}`);
  }
  const given = new Map(m.responses.map((r) => [r.finding, r] as const));
  const responses = open.map(({ point, reason, objection }): OwnerResponse => ({
    ...given.get(point.id)!,
    locations: byPoint.get(point.id) ?? [],
    point,
    reason,
    ...(objection ? { objection } : {}),
  }));
  return { previous: prev.id, responses, settled: settledAfter(prev, list, rulings) };
}

/** A round's points as the Review tab and lr show sort them: Acceptance's open points apart, the reviewers' open points to fix (below their criterion's minimum) and minor, and those closed in the round. */
export function sortPoints(e: Pick<Evaluation, "criteria">, list: RoundPoint[]) {
  const open = list.filter((p) => p.open && p.criterion !== ACCEPTANCE);
  return {
    acceptance: list.filter((p) => p.open && p.criterion === ACCEPTANCE),
    toFix: open.filter((p) => blocks(e, p)),
    minor: open.filter((p) => !blocks(e, p)),
    closed: list.filter((p) => !p.open),
  };
}
