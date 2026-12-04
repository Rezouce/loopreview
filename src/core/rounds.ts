// The rounds of a branch's review: what a round leaves open, and how the owner's manifest answers
// it. Pure: Evals finds the previous round and stores what this resolves.

import { LrError, type Evaluation, type EvaluationSpec, type FindingSnapshot, type Manifest, type OwnerResponse, type SettledPoint } from "./model.ts";
import { findings, verdicts } from "./scores.ts";

/** Where a finding points in its evaluation's code: "path:12-14", "path" or "whole change". */
export type Where = (part: string | null, start?: number | null, end?: number | null) => string;

export interface OpenPoint {
  point: FindingSnapshot;
  reason: OwnerResponse["reason"];
}

export type Round = Pick<EvaluationSpec, "previous" | "responses" | "settled">;

/** A target branch's name, however it was spelled: main, refs/heads/main and origin/main are one target. */
export const branchName = (base: string) => base.trim().replace(/^refs\/heads\//, "").replace(/^(refs\/remotes\/)?origin\//, "");

const contestations = (e: EvaluationSpec) => (e.responses ?? []).filter((r) => r.contest);

/** Refuses a declined number that names no contestation of the round. */
function checkDeclined(prev: Evaluation, declined: string[]): void {
  const contests = contestations(prev).map((r) => r.contest);
  for (const c of declined)
    if (!contests.includes(c)) {
      const known = contests.length ? ` (its contestations: ${contests.join(", ")})` : "";
      throw new LrError(`Evaluation #${prev.id} has no contestation ${c}${known}.`);
    }
}

/** Why a response of the round leaves its point open: its fix was not accepted, or the user refused its contestation. */
function stillOpen(r: OwnerResponse, notFixed: Set<string>, declined: string[]): OwnerResponse["reason"] | null {
  if (r.status === "fixed" && notFixed.has(r.finding)) return "not_fixed";
  if (r.contest && declined.includes(r.contest)) return "declined";
  return null;
}

/**
 * The points a round leaves to the next one: its findings, the fixes its reviewers did not
 * accept, and the contestations the user refused (`declined`, by their number on its page).
 */
export function openPoints(prev: Evaluation, declined: string[], where: Where): OpenPoint[] {
  checkDeclined(prev, declined);
  const notFixed = new Set([...verdicts(prev)].filter(([, vs]) => vs.some((v) => v.verdict === "not_fixed")).map(([id]) => id));
  const found = findings(prev).map((f): OpenPoint => ({
    point: { id: f.id, evaluation: prev.id, criterion: f.criterion, score: f.score, title: f.title, detail: f.detail, where: where(f.part, f.lineStart, f.lineEnd) },
    reason: "finding",
  }));
  const answered = (prev.responses ?? []).flatMap((r): OpenPoint[] => {
    const reason = stillOpen(r, notFixed, declined);
    return reason ? [{ point: r.point, reason }] : [];
  });
  return [...found, ...answered];
}

const pointLine = (p: FindingSnapshot) => `${p.id} [${p.criterion} ${p.score}/10] ${p.title} (${p.where})`;

const MISSING_HINT: Record<OwnerResponse["reason"], string> = {
  finding: "",
  not_fixed: ": the reviewers judged its fix insufficient",
  declined: ": the user refused its contestation, fix it",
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

/** The points closed for good after a round: those closed before, and its contestations the user did not refuse. */
export function settledAfter(prev: Evaluation, declined: string[]): SettledPoint[] {
  const accepted = contestations(prev).filter((r) => !declined.includes(r.contest!));
  return [...(prev.settled ?? []), ...accepted.map((r) => ({ evaluation: prev.id, contest: r.contest!, point: r.point, text: r.text }))];
}

/**
 * Resolves the round the manifest opens: a first round, a fresh analysis (which answers nothing,
 * and keeps the points the user closed), or a round that answers every point the previous one left.
 */
export function resolveRound(prev: Evaluation | null, m: Manifest, where: Where, fresh: boolean): Round {
  if (fresh || !prev) {
    if (m.responses.length || m.declined.length)
      throw new LrError(
        fresh
          ? "A fresh analysis answers no earlier round: remove responses and declined from the manifest."
          : "This is the first round of this branch: there is no earlier finding to respond to. Remove responses and declined from the manifest.",
      );
    return { previous: null, responses: [], settled: prev?.settled ?? [] };
  }
  const open = openPoints(prev, m.declined, where);
  const issues = answerIssues(prev.id, open, m);
  if (issues.length) {
    const points = `${open.length} point${open.length === 1 ? "" : "s"}`;
    throw new LrError(`Evaluation #${prev.id} left ${points} to answer: the manifest needs one response each (responses: fixed or disputed).
${issues.map((i) => `- ${i}`).join("\n")}`);
  }
  const given = new Map(m.responses.map((r) => [r.finding, r] as const));
  let n = 0;
  const responses = open.map(({ point, reason }): OwnerResponse => {
    const r = given.get(point.id)!;
    return { ...r, point, reason, contest: r.status === "disputed" ? `C${++n}` : null };
  });
  return { previous: prev.id, responses, settled: settledAfter(prev, m.declined) };
}
