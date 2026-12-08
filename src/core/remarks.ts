// The remarks of a branch: what every pass of a reviewer raised, and where each one stands after the
// passes, the owner's answers and the user's rulings, replayed in the order they happened. Pure:
// Evals reads the stored passes and answers, and the page and lr show read what this returns.

import {
  ACCEPTANCE,
  CLOSED_STATES,
  STATE_LABEL,
  VERDICTS,
  type Agent,
  type Evaluation,
  type EvalEvent,
  type ResponseKind,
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

/**
 * Why the owner may not give this answer to a remark, or null when it may: a closed remark needs
 * none; a dispute the user refused must be fixed; a dispute the reviewer refused waits for the
 * user's ruling, though the owner may give it up and fix the remark.
 */
export function refusedAnswer(r: Pick<Remark, "number" | "state" | "ruling">, status: ResponseKind): string | null {
  if (isClosed(r.state)) return `remark ${r.number} is closed (${STATE_LABEL[r.state]}): it needs no answer`;
  if (status !== "disputed") return null;
  if (r.ruling === "refused") return `remark ${r.number}: the user refused its dispute, so it must be fixed`;
  if (r.state === "dispute_refused") return `remark ${r.number}: its reviewer refused your dispute, the user settles it`;
  return null;
}

/** The verdicts that keep a remark open: a fix refused, a dispute refused, a remark that still holds. */
export const KEEPS_OPEN: readonly Verdict[] = ["not_fixed", "disagree", "holds"];

/** What a reviewer said last against the owner: the reason a fix or a dispute was refused, or a remark still holds. */
export const lastObjection = (r: Remark) => r.history.findLast((h) => (KEEPS_OPEN as readonly string[]).includes(h.action));

/** The remarks a reviewer of these criteria judges in a new pass: its own, open, but those that wait for the user. */
export const remarksToJudge = (remarks: Remark[], criteria: string[]) => remarks.filter((r) => criteria.includes(r.criterion) && verdictsFor(r).length > 0);

/**
 * Every remark of an evaluation, by number: its events replayed in the order they were stored, up
 * to `upTo` when given (the remarks as a pass briefed then saw them). A pass first judges the
 * remarks of its criteria it was asked about: a verdict on another criterion's remark, on one its
 * state does not allow, or on one the owner answered again after the pass was briefed, changes
 * nothing. Then it raises its findings, and for Acceptance its items below 10 that no open remark
 * is about, and no dispute the reviewer or the user accepted closed.
 */
export function deriveRemarks(e: Evaluation, events: EvalEvent[], upTo = Infinity): Remark[] {
  const remarks: Remark[] = [];
  /** The event of the owner's latest answer to each remark, by number. */
  const answeredAt = new Map<number, number>();
  /** Acceptance's items an open remark is about, or a dispute closed for good. */
  const settledItems = new Set<string>();
  const openItems = new Map<string, number>();
  const minimum = (criterion: string) => minimumOf(e, criterion);
  const step = (r: Remark, ev: Omit<RemarkEvent, "state">, state: RemarkState) => {
    r.state = state;
    r.history.push({ ...ev, state });
  };
  /** Keeps track of the Acceptance item a remark is about, once its state changed. */
  const track = (r: Remark) => {
    if (!r.item) return;
    if (r.state === "dispute_accepted") settledItems.add(r.item);
    if (isClosed(r.state)) openItems.delete(r.item);
    else openItems.set(r.item, r.number);
  };
  const raise = (a: Agent, at: string, x: Pick<Remark, "criterion" | "item" | "score" | "title" | "detail" | "fix" | "locations">) => {
    const r: Remark = { number: remarks.length + 1, ...x, minimum: minimum(x.criterion), agent: a.id, state: "new", open: true, ruling: null, history: [] };
    step(r, { at, by: a.id, commit: a.headSha, action: "raised", text: x.detail, locations: x.locations }, "new");
    remarks.push(r);
    track(r);
  };
  const pass = (a: Agent, at: string) => {
    const result = a.result!;
    for (const v of result.verdicts ?? []) {
      const r = remarks[v.remark - 1];
      if (!r || !a.criteria.includes(r.criterion) || !a.asked.includes(r.number) || !verdictsFor(r).includes(v.verdict)) continue;
      // An answer the owner gave after the pass was briefed waits for the next pass: this one judged the one before.
      if ((answeredAt.get(r.number) ?? 0) > a.seen) continue;
      step(r, { at, by: a.id, commit: a.headSha, action: v.verdict, text: v.note, locations: v.locations ?? [] }, AFTER[v.verdict] ?? r.state);
      track(r);
    }
    for (const f of result.findings) if (a.criteria.includes(f.criterion)) raise(a, at, { ...f, item: null });
    if (a.criteria.includes(ACCEPTANCE))
      for (const c of result.context ?? []) {
        if (c.criterion !== ACCEPTANCE || c.score >= MAX_SCORE || openItems.has(c.item) || settledItems.has(c.item)) continue;
        raise(a, at, { criterion: ACCEPTANCE, item: c.item, score: c.score, title: c.title ?? c.item, detail: c.note, fix: "", locations: [] });
      }
  };
  const owner = (ev: Exclude<EvalEvent, { type: "pass" }>) => {
    const r = remarks[(ev.type === "response" ? ev.response.remark : ev.ruling.remark) - 1];
    if (!r) return;
    if (ev.type === "response") {
      const x = ev.response;
      answeredAt.set(r.number, ev.seq);
      step(r, { at: ev.at, by: "owner", commit: ev.commit, action: `answered_${x.status}`, text: x.text, locations: x.locations }, x.status);
    } else {
      const accepted = ev.ruling.accept;
      r.ruling = accepted ? "accepted" : "refused";
      step(r, { at: ev.at, by: "user", commit: ev.commit, action: accepted ? "ruling_accepted" : "ruling_refused", text: ev.ruling.note, locations: [] }, accepted ? "dispute_accepted" : r.state);
    }
    track(r);
  };
  const byId = new Map(e.agents.map((a) => [a.id, a] as const));
  const published = new Set<string>();
  for (const ev of events) {
    if (ev.seq > upTo) break;
    if (ev.type !== "pass") owner(ev);
    else {
      const a = byId.get(ev.agent);
      if (!a || a.status !== "done" || !a.result || published.has(a.id)) continue;
      published.add(a.id);
      pass(a, a.submittedAt ?? ev.at);
    }
  }
  return remarks.map((r) => ({ ...r, open: !isClosed(r.state) }));
}

/** The owner's latest answer to a remark, when it has one. */
export const lastResponse = (r: Remark) => r.history.findLast((h) => h.action === "answered_fixed" || h.action === "answered_disputed");

/** The remarks as the Review tab and lr show group them, each group named by who acts next on it. */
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
