// The remarks of a branch: what every pass of a reviewer raised, and where each one stands after the
// passes, the owner's answers and the user's rulings, replayed in the order they happened. Pure:
// Evals reads the stored passes and answers, and the page and lr show read what this returns.

import {
  ACCEPTANCE,
  CLOSED_STATES,
  VERDICTS,
  type Agent,
  type Evaluation,
  type Extract,
  type OwnerEvent,
  type Remark,
  type RemarkEvent,
  type RemarkState,
  type Verdict,
} from "./model.ts";
import { whereText } from "./extracts.ts";
import { blocks, minimumOf } from "./scores.ts";
import { MAX_SCORE } from "./scores.ts";

/** A target branch's name, however it was spelled: main, refs/heads/main and origin/main are one target. */
export const branchName = (base: string) => base.trim().replace(/^refs\/heads\//, "").replace(/^(refs\/remotes\/)?origin\//, "");

/** Where a remark is, as lr show and the prompts write it: an Acceptance remark is on the request. */
export const remarkWhere = (r: Pick<Remark, "locations" | "criterion">) => whereText(r.locations, r.criterion === ACCEPTANCE);

export const remarkLine = (r: Pick<Remark, "number" | "criterion" | "score" | "title" | "locations">) => `${r.number} [${r.criterion} ${r.score}/10] ${r.title} (${remarkWhere(r)})`;

export const isClosed = (s: RemarkState) => CLOSED_STATES.includes(s);

/**
 * What a reviewer may say of a remark in its state, when it judges it now: a fix, a dispute, or a
 * remark the owner has not answered (raised, a fix it refused, or a dispute the user refused). None
 * for a closed remark, or a refused dispute that waits for the user.
 */
export function verdictsFor(r: Pick<Remark, "state" | "ruling">): readonly Verdict[] {
  switch (r.state) {
    case "fixed":
      return VERDICTS.fixed;
    case "disputed":
      return VERDICTS.disputed;
    case "new":
    case "fix_refused":
      return VERDICTS.unanswered;
    case "dispute_refused":
      return r.ruling === "refused" ? VERDICTS.unanswered : [];
    default:
      return [];
  }
}

/** The state a verdict leaves; null when it leaves the remark as it is. */
const AFTER: Record<Verdict, RemarkState | null> = { fixed: "verified", not_fixed: "fix_refused", agree: "dispute_accepted", disagree: "dispute_refused", holds: null, gone: "verified" };

/** Who acts next on a remark: the owner (fix or dispute it), its reviewer (judge the answer), the user (settle a refused dispute); null once closed. */
export function waitingFor(r: Pick<Remark, "state" | "ruling">): "owner" | "reviewer" | "user" | null {
  if (isClosed(r.state)) return null;
  if (r.state === "fixed" || r.state === "disputed") return "reviewer";
  if (r.state === "dispute_refused" && r.ruling === null) return "user";
  return "owner";
}

/** The owner may dispute a remark unless the user refused its dispute, or the user is to settle the one it has. */
export const mayDispute = (r: Pick<Remark, "state" | "ruling">) => r.ruling !== "refused" && !(r.state === "dispute_refused" && r.ruling === null);

/** The remarks a reviewer of these criteria judges in a new pass: its own, open, but those that wait for the user. */
export const remarksToJudge = (remarks: Remark[], criteria: string[]) => remarks.filter((r) => criteria.includes(r.criterion) && verdictsFor(r).length > 0);

interface Step {
  at: string;
  /** Passes before the owner's events of the same instant, each in its own order. */
  rank: number;
  apply: () => void;
}

/**
 * Every remark of an evaluation, by number: the passes and the owner's and user's events, replayed
 * in time order. A pass first judges the remarks of its criteria it was asked about (a verdict on
 * another criterion's remark, or one its state does not allow, changes nothing), then raises its
 * findings, and for Acceptance its items below 10 that no open remark is about yet.
 */
export function deriveRemarks(e: Evaluation, events: OwnerEvent[]): Remark[] {
  const remarks: Remark[] = [];
  const minimum = (criterion: string) => minimumOf(e, criterion);
  const step = (r: Remark, ev: Omit<RemarkEvent, "state">, state: RemarkState) => {
    r.state = state;
    r.history.push({ ...ev, state });
  };
  const raise = (a: Agent, at: string, x: Pick<Remark, "criterion" | "item" | "score" | "title" | "detail" | "fix" | "locations">) => {
    const r: Remark = { number: remarks.length + 1, ...x, minimum: minimum(x.criterion), agent: a.id, state: "new", open: true, ruling: null, history: [] };
    step(r, { at, by: a.id, commit: a.headSha, action: "raised", text: x.detail, locations: x.locations }, "new");
    remarks.push(r);
  };
  const pass = (a: Agent) => () => {
    const result = a.result!;
    const at = a.submittedAt!;
    for (const v of result.verdicts ?? []) {
      const r = remarks[v.remark - 1];
      if (!r || !a.criteria.includes(r.criterion) || !a.asked.includes(r.number) || !verdictsFor(r).includes(v.verdict)) continue;
      step(r, { at, by: a.id, commit: a.headSha, action: v.verdict, text: v.note, locations: v.locations ?? [] }, AFTER[v.verdict] ?? r.state);
    }
    for (const f of result.findings) if (a.criteria.includes(f.criterion)) raise(a, at, { ...f, item: null });
    if (a.criteria.includes(ACCEPTANCE))
      for (const c of result.context ?? []) {
        if (c.criterion !== ACCEPTANCE || c.score >= MAX_SCORE) continue;
        if (remarks.some((r) => r.item === c.item && !isClosed(r.state))) continue;
        raise(a, at, { criterion: ACCEPTANCE, item: c.item, score: c.score, title: c.title ?? c.item, detail: c.note, fix: "", locations: [] });
      }
  };
  const owner = (ev: OwnerEvent) => () => {
    const r = remarks[(ev.type === "response" ? ev.response.remark : ev.ruling.remark) - 1];
    if (!r) return;
    if (ev.type === "response") {
      const x = ev.response;
      step(r, { at: ev.at, by: "owner", commit: ev.commit, action: x.status, text: x.text, locations: x.locations }, x.status);
    } else {
      const accepted = ev.ruling.accept;
      r.ruling = accepted ? "accepted" : "refused";
      step(r, { at: ev.at, by: "user", commit: ev.commit, action: accepted ? "ruling_accepted" : "ruling_refused", text: ev.ruling.note, locations: [] }, accepted ? "dispute_accepted" : r.state);
    }
  };
  const steps: Step[] = [
    ...e.agents.filter((a) => a.status === "done" && a.result && a.submittedAt).map((a, i) => ({ at: a.submittedAt!, rank: i, apply: pass(a) })),
    ...events.map((ev) => ({ at: ev.at, rank: 1e6 + ev.seq, apply: owner(ev) })),
  ];
  steps.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : x.rank - y.rank));
  for (const s of steps) s.apply();
  return remarks.map((r) => ({ ...r, open: !isClosed(r.state) }));
}

/** Where a remark's problem is now: where its reviewer last said it still is, else where it was raised. */
export const stillAt = (r: Remark): Extract[] =>
  r.history.findLast((h) => (h.action === "not_fixed" || h.action === "holds") && h.locations.length)?.locations ?? r.locations;

/** The owner's latest answer to a remark, when it has one. */
export const lastResponse = (r: Remark) => r.history.findLast((h) => h.action === "fixed" || h.action === "disputed");

/**
 * The remarks as the Review tab and lr show group them. For the owner: Acceptance's, then the
 * reviewers' to fix (below their criterion's minimum) and minor ones; then those waiting for a
 * reviewer's verdict, the refused disputes the user settles, and the closed ones. Each group
 * lowest score first.
 */
export function sortRemarks(e: Pick<Evaluation, "criteria">, list: Remark[]) {
  const byScore = (a: Remark, b: Remark) => a.score - b.score || a.number - b.number;
  const forOwner = list.filter((r) => waitingFor(r) === "owner");
  const code = forOwner.filter((r) => r.criterion !== ACCEPTANCE);
  return {
    acceptance: forOwner.filter((r) => r.criterion === ACCEPTANCE).sort(byScore),
    toFix: code.filter((r) => blocks(e, r)).sort(byScore),
    minor: code.filter((r) => !blocks(e, r)).sort(byScore),
    toVerify: list.filter((r) => waitingFor(r) === "reviewer").sort(byScore),
    toSettle: list.filter((r) => waitingFor(r) === "user").sort(byScore),
    closed: list.filter((r) => !r.open).sort((a, b) => a.number - b.number),
  };
}
