// The rounds of a branch's review: what a round leaves open, and how the owner's manifest answers
// it. Pure: Evals finds the previous round and stores what this resolves.

import { ACCEPTANCE, ACCEPTANCE_POINT, LrError, NO_PLACE, type Evaluation, type EvaluationSpec, type FindingSnapshot, type FixedPoint, type Manifest, type OwnerResponse, type Place, type SettledPoint, type VerdictRef } from "./model.ts";
import { contextItems } from "./manifest.ts";
import { placeWithCommit } from "./places.ts";
import { acceptanceAgents, findings, firstLocatedRefusal, reviewers, verdicts } from "./scores.ts";

export const pointLine = (p: FindingSnapshot) => `${p.id} [${p.criterion} ${p.score}/10] ${p.title} (${placeWithCommit(p)})`;

export interface OpenPoint {
  point: FindingSnapshot;
  reason: OwnerResponse["reason"];
  /** What the reviewers answered to the owner's previous response. */
  objection?: string;
}

/** What the user decided on the previous round's contestations. */
export type Rulings = Pick<Manifest, "declined" | "accepted">;

export type Round = Pick<EvaluationSpec, "previous" | "responses" | "settled">;

/** A target branch's name, however it was spelled: main, refs/heads/main and origin/main are one target. */
export const branchName = (base: string) => base.trim().replace(/^refs\/heads\//, "").replace(/^(refs\/remotes\/)?origin\//, "");

const contestations = (e: EvaluationSpec) => (e.responses ?? []).filter((r) => r.contest);

/** Refuses a declined or accepted number that names no contestation of the round. */
function checkRulings(prev: Evaluation, { declined, accepted }: Rulings): void {
  const contests = contestations(prev).map((r) => r.contest);
  for (const c of [...declined, ...accepted])
    if (!contests.includes(c)) {
      const known = contests.length ? ` (its contestations: ${contests.join(", ")})` : "";
      throw new LrError(`Evaluation #${prev.id} has no contestation ${c}${known}.`);
    }
}

const objection = (vs: VerdictRef[]) => vs.map((v) => v.note).filter(Boolean).join(" ") || undefined;

/**
 * Whether the reviewers could judge the round's responses to their points: only when one of them
 * handed in, which none does in a round of Acceptance's own loop, nor in one that ran Acceptance
 * alone. A round whose reviewers ran judges them, even one whose policy dropped a point's
 * criterion: no later round could judge that one either.
 */
const judgedIn = (e: Evaluation) => reviewers(e).some((a) => a.status === "done");

/**
 * Why a response leaves its point open, or null when it closes it. The user's ruling comes first.
 * A response given in a round no reviewer ran in stays open, for the next round's reviewers to
 * judge. A fix the reviewers did not accept stays open; so does a dispute they did not agree with:
 * the owner and the reviewers argue it again, until they agree or the user settles it.
 */
function stillOpen(r: OwnerResponse, judged: VerdictRef[], rulings: Rulings, judging: boolean): OwnerResponse["reason"] | null {
  if (r.contest && rulings.declined.includes(r.contest)) return "declined";
  if (r.contest && rulings.accepted.includes(r.contest)) return null;
  // A response no reviewer judged, to a point whose contestation the user refused, keeps that reason: it must be fixed, not disputed again.
  if (!judging) return r.reason === "declined" ? "declined" : "unjudged";
  if (r.status === "disputed") return judged.length && judged.every((v) => v.verdict === "agree") ? null : "disagreed";
  return judged.some((v) => v.verdict === "not_fixed") ? "not_fixed" : null;
}

/** Acceptance's items below 10: each is a point, named by its item, that the next round answers. */
function acceptancePoints(prev: Evaluation): FindingSnapshot[] {
  const titles = new Map((prev.manifest ? contextItems(prev.manifest) : []).map((x) => [x.item, x.title] as const));
  return acceptanceAgents(prev)
    .flatMap((a) => (a.result?.context ?? []).filter((c) => c.criterion === ACCEPTANCE && c.score < 10))
    .map((c) => ({ id: c.item, evaluation: prev.id, criterion: ACCEPTANCE, score: c.score, title: titles.get(c.item) ?? c.item, detail: c.note, ...NO_PLACE }));
}

/**
 * The points a round leaves to the next one: its findings, Acceptance's items below 10, the fixes
 * its reviewers did not accept, the disputes they did not agree with, and the contestations the
 * user refused.
 */
export function openPoints(prev: Evaluation, rulings: Rulings): OpenPoint[] {
  checkRulings(prev, rulings);
  const judged = verdicts(prev);
  const responses = prev.responses ?? [];
  const located = ({ path, lineStart, lineEnd, version }: Place) => ({ path, lineStart, lineEnd, version, commit: version ? (version === "base" ? prev.baseSha : prev.headSha) : undefined });
  const found = findings(prev).map((f): OpenPoint => ({
    point: { id: f.id, evaluation: prev.id, criterion: f.criterion, score: f.score, title: f.title, detail: f.detail, ...located(f) },
    reason: "finding",
  }));
  // Acceptance scores its items again each round: its own score says whether a point it made still holds.
  // A contestation the user accepted closes the point for this round; Acceptance's next score says whether it comes back.
  const accepting = acceptancePoints(prev).flatMap((point): OpenPoint[] => {
    const r = responses.find((x) => x.finding === point.id);
    if (r?.contest && rulings.accepted.includes(r.contest)) return [];
    const declined = !!r?.contest && rulings.declined.includes(r.contest);
    return [{ point, reason: declined ? "declined" : "finding", objection: r ? objection(judged.get(r.finding) ?? []) : undefined }];
  });
  const answered = responses
    .filter((r) => !ACCEPTANCE_POINT.test(r.finding))
    .flatMap((r): OpenPoint[] => {
      const vs = judged.get(r.finding) ?? [];
      const reason = stillOpen(r, vs, rulings, judgedIn(prev));
      if (!reason) return [];
      if (!judgedIn(prev)) return [{ point: r.point, reason, ...(r.objection ? { objection: r.objection } : {}) }];
      const stillAt = reason === "not_fixed" ? firstLocatedRefusal(vs)?.place : undefined;
      const point = stillAt ? { ...r.point, ...located(stillAt) } : r.point;
      return [{ point, reason, objection: objection(vs.filter((v) => v.verdict !== "fixed" && v.verdict !== "agree")) }];
    });
  return [...found, ...accepting, ...answered];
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

/** The points closed for good after a round: those closed before, the disputes its reviewers agreed with, and the contestations the user accepted. */
export function settledAfter(prev: Evaluation, rulings: Rulings): SettledPoint[] {
  const judged = verdicts(prev);
  const closed = contestations(prev).filter(
    (r) => !rulings.declined.includes(r.contest!) && (rulings.accepted.includes(r.contest!) || (r.status === "disputed" && stillOpen(r, judged.get(r.finding) ?? [], rulings, judgedIn(prev)) === null)),
  );
  return [...(prev.settled ?? []), ...closed.map((r) => ({ evaluation: prev.id, contest: r.contest!, point: r.point, text: r.text }))];
}

/**
 * Resolves the round the manifest opens: a first round, a fresh start (which answers nothing,
 * and keeps the points closed), or a round that answers every point the previous one left.
 */
export function resolveRound(prev: Evaluation | null, m: Manifest, fresh: boolean): Round {
  if (fresh || !prev) {
    if (m.responses.length || m.declined.length || m.accepted.length)
      throw new LrError(
        fresh
          ? "A fresh start answers no earlier round: remove responses, declined and accepted from the manifest."
          : "This is the first round of this branch: there is no earlier point to respond to. Remove responses, declined and accepted from the manifest.",
      );
    return { previous: null, responses: [], settled: prev?.settled ?? [] };
  }
  const open = openPoints(prev, m);
  const issues = answerIssues(prev.id, open, m);
  if (issues.length) {
    const points = `${open.length} point${open.length === 1 ? "" : "s"}`;
    throw new LrError(`Evaluation #${prev.id} left ${points} to answer: the manifest needs one response each (responses: fixed, other_fix or disputed).
${issues.map((i) => `- ${i}`).join("\n")}`);
  }
  const given = new Map(m.responses.map((r) => [r.finding, r] as const));
  let n = 0;
  const responses = open.map(({ point, reason, objection }): OwnerResponse => {
    const r = given.get(point.id)!;
    return { ...r, point, reason, ...(objection ? { objection } : {}), contest: r.status === "fixed" ? null : `C${++n}` };
  });
  return { previous: prev.id, responses, settled: settledAfter(prev, m) };
}

const NO_RULINGS: Rulings = { declined: [], accepted: [] };

/**
 * The points fixed over a branch's rounds (given oldest first), newest round first: each fix that
 * closed its point, by the reviewers' verdicts and the user's rulings in the round after it.
 */
export function fixedPoints(rounds: Evaluation[]): FixedPoint[] {
  return rounds
    .flatMap((e, i) => {
      const judged = verdicts(e);
      const rulings = rounds[i + 1]?.manifest ?? NO_RULINGS;
      return (e.responses ?? []).flatMap((response): FixedPoint[] => {
        const vs = judged.get(response.finding) ?? [];
        if (response.status === "disputed" || stillOpen(response, vs, rulings, judgedIn(e))) return [];
        return [{ round: i + 1, evaluation: e.id, response: { ...response, status: response.status }, verdicts: vs, acceptedByUser: !!response.contest && rulings.accepted.includes(response.contest) }];
      });
    })
    .sort((x, y) => y.round - x.round);
}
