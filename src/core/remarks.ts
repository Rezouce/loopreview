// The remarks of a branch: what every pass of a reviewer raised, and where each one stands after the
// passes, the owner's answers and the user's rulings, replayed in the order they happened. Pure:
// Evals reads the stored passes and answers, and the page and lr show read what this returns.

import {
  VERIFY,
  isCheckOk,
  markText,
  isClosed,
  isOpen,
  STATE_LABEL,
  VERDICTS,
  type Agent,
  type AgentSpec,
  type Evaluation,
  type EvalEvent,
  type ResponseKind,
  type Remark,
  type RemarkEvent,
  type RemarkState,
  type Verdict,
} from "./model.ts";
import { whereText } from "./extracts.ts";
import { remarkPlain } from "./finding-text.ts";
import { blocksBy, ruleOf } from "./scores.ts";

/** Where a remark is, as lr show and the prompts write it: a verify remark is on the request. */
export const remarkWhere = (r: Pick<Remark, "locations" | "criterion">) => whereText(r.locations, r.criterion === VERIFY);

export const remarkLine = (r: Pick<Remark, "number" | "criterion" | "score" | "title" | "locations">) =>
  `${r.number} [${r.criterion} ${markText(r.criterion, r.score, (n) => `${n}/10`)}] ${r.title} (${remarkWhere(r)})`;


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
 * user's ruling, though the owner may give it up and fix the remark, and once given up it is not
 * raised again.
 */
export function refusedAnswer(r: Pick<Remark, "number" | "state" | "ruling" | "history">, status: ResponseKind): string | null {
  if (isClosed(r.state)) return `remark ${r.number} is closed (${STATE_LABEL[r.state]}): it needs no answer`;
  if (status !== "disputed") return null;
  if (r.ruling === "refused") return `remark ${r.number}: the user refused its dispute, so it must be fixed`;
  if (r.state === "dispute_refused") return `remark ${r.number}: its reviewer refused your dispute, the user settles it`;
  if (r.history.some((h) => h.action === "disagree")) return `remark ${r.number}: its reviewer refused your dispute and you fixed it instead, so it must be fixed`;
  return null;
}

/** The verdicts that keep a remark open: a fix refused, a dispute refused, a remark that still holds. */
export const KEEPS_OPEN: readonly Verdict[] = ["not_fixed", "disagree", "holds"];

/** What a reviewer said last against the owner: the reason a fix or a dispute was refused, or a remark still holds. */
export const lastObjection = (r: Remark) => r.history.findLast((h) => (KEEPS_OPEN as readonly string[]).includes(h.action));

/** The remarks a reviewer of these criteria judges in a new pass: its own, open, but those that wait for the user. */
export const remarksToJudge = (remarks: Remark[], criteria: string[]) => remarks.filter((r) => criteria.includes(r.criterion) && verdictsFor(r).length > 0);

/**
 * The remarks a pass was asked about, as they stood when it was briefed (`remarks` replayed up to
 * its `seen`): its prompt shows them, and lr submit wants a verdict on each.
 */
export function askedRemarks(remarks: Remark[], a: Pick<AgentSpec, "asked" | "criteria">): Remark[] {
  const asked = new Set(a.asked);
  return remarksToJudge(remarks, a.criteria).filter((r) => asked.has(r.number));
}

/**
 * Every remark of an evaluation, by number: its events replayed in the order they were stored, up
 * to `upTo` when given (the remarks as a pass briefed then saw them). Each event goes through the
 * rules the commands check, so one stored after another changed the remark (a fix recorded as the
 * user accepted its dispute) changes nothing. A pass first judges the remarks it was asked about:
 * a verdict on another remark, one its state does not allow, or one the owner answered again after
 * the pass was briefed, changes nothing. Then it raises its findings, and for verify each item
 * it marks ✗ that no open remark is about: verify agrees with a dispute only when the item
 * holds, so a ✗ there again is a new failure. But an item the user accepted as it is (a dispute
 * verify refused, the user then accepted) opens no remark while it says the same: only the user
 * decides to take a request left unproved.
 */
export function deriveRemarks(e: Evaluation, events: EvalEvent[], upTo = Infinity): Remark[] {
  const remarks: Remark[] = [];
  /** The event of the owner's latest answer to each remark, by number. */
  const answeredAt = new Map<number, number>();
  /** Verify's items an open remark is about. */
  const openItems = new Set<string>();
  /** What each verify item said in the analysis of the latest pass that checked it. */
  const lastDefinition = new Map<string, string | undefined>();
  /** What each verify item said when the user last accepted it as it is: userAcceptedItems says whether that still holds. */
  const acceptedAs = new Map<string, string | undefined>();
  const step = (r: Remark, ev: Omit<RemarkEvent, "state">, state: RemarkState) => {
    r.state = state;
    r.history.push({ ...ev, state });
  };
  const trackVerifyItem = (r: Remark) => {
    if (!r.item) return;
    if (isUserAccepted(r)) acceptedAs.set(r.item, lastDefinition.get(r.item));
    if (isClosed(r.state)) openItems.delete(r.item);
    else openItems.add(r.item);
  };
  const raise = (a: Agent, at: string, x: Pick<Remark, "criterion" | "item" | "score" | "harm" | "reach" | "label" | "title" | "when" | "result" | "observation" | "cost" | "problem" | "fix" | "proof" | "locations">) => {
    // Verify's remarks are its items marked ✗: they always block. A reviewer's blocks by its criterion's rule.
    const blocking = !x.harm || !x.reach || blocksBy(ruleOf(e, x.criterion), { harm: x.harm, reach: x.reach });
    const r: Remark = { number: remarks.length + 1, ...x, blocking, agent: a.id, state: "new", ruling: null, history: [] };
    step(r, { at, by: a.id, commit: a.headSha, action: "raised", text: remarkPlain(x), locations: x.locations }, "new");
    remarks.push(r);
    trackVerifyItem(r);
  };
  const applyPass = (a: Agent, at: string) => {
    const result = a.result!;
    const asked = new Set(a.asked);
    if (a.criteria.includes(VERIFY)) for (const c of result.context ?? []) lastDefinition.set(c.item, c.definition);
    for (const v of result.verdicts ?? []) {
      const r = remarks[v.remark - 1];
      if (!r || !a.criteria.includes(r.criterion) || !asked.has(r.number) || !verdictsFor(r).includes(v.verdict)) continue;
      // An answer the owner gave after the pass was briefed waits for the next pass: this one judged the one before.
      if ((answeredAt.get(r.number) ?? 0) > a.seen) continue;
      step(r, { at, by: a.id, commit: a.headSha, action: v.verdict, text: v.note, locations: v.locations ?? [] }, AFTER[v.verdict] ?? r.state);
      trackVerifyItem(r);
    }
    for (const f of result.findings) if (a.criteria.includes(f.criterion)) raise(a, at, { ...f, problem: "", item: null });
    const accepted = userAcceptedItems(remarks);
    if (a.criteria.includes(VERIFY))
      for (const c of result.context ?? []) {
        if (isCheckOk(c.score) || openItems.has(c.item)) continue;
        if (accepted.has(c.item) && acceptedAs.get(c.item) === c.definition) continue;
        raise(a, at, { criterion: VERIFY, item: c.item, score: c.score, harm: null, reach: null, label: null, title: c.title ?? c.item, when: "", result: "", observation: "", cost: "", problem: c.note, fix: "", proof: "", locations: [] });
      }
  };
  const applyResponseOrRuling = (ev: Exclude<EvalEvent, { type: "pass" }>) => {
    if (ev.type === "response") {
      for (const x of ev.answers) {
        const r = remarks[x.remark - 1];
        if (!r || refusedAnswer(r, x.status)) continue;
        answeredAt.set(r.number, ev.seq);
        step(r, { at: ev.at, by: "owner", commit: ev.commit, action: `answered_${x.status}`, text: x.text, locations: x.locations }, x.status);
        trackVerifyItem(r);
      }
      return;
    }
    const r = remarks[ev.ruling.remark - 1];
    if (!r || waitingFor(r) !== "user") return;
    const accepted = ev.ruling.accept;
    r.ruling = accepted ? "accepted" : "refused";
    step(r, { at: ev.at, by: "user", commit: ev.commit, action: accepted ? "ruling_accepted" : "ruling_refused", text: ev.ruling.note, locations: [] }, accepted ? "dispute_accepted" : r.state);
    trackVerifyItem(r);
  };
  const byId = new Map(e.agents.map((a) => [a.id, a] as const));
  const applied = new Set<string>();
  for (const ev of events) {
    if (ev.seq > upTo) break;
    if (ev.type !== "pass") applyResponseOrRuling(ev);
    else {
      // Its event publishes a pass's result: the result is stored before it, and the remarks take their numbers here.
      const a = byId.get(ev.agent);
      if (!a?.result || applied.has(a.id)) continue;
      applied.add(a.id);
      applyPass(a, a.submittedAt ?? ev.at);
    }
  }
  return remarks;
}


/** A dispute the reviewer refused, that the user then accepted. */
export const isUserAccepted = (r: Pick<Remark, "state" | "ruling">) => r.state === "dispute_accepted" && r.ruling === "accepted";

/**
 * Verify's items the user accepted as they are: a dispute verify refused, that the user settled in
 * the owner's favour, and still in force: the latest remark on the item. Once the item changes and
 * fails again, its new remark ends the acceptance.
 */
export const userAcceptedItems = (remarks: Remark[]): Set<string> => new Set([...latestOnItems(remarks)].filter(([, r]) => isUserAccepted(r)).map(([item]) => item));

/** The latest verify remark on each item: the one that says where the item stands. */
export function latestOnItems(remarks: Remark[]): Map<string, Remark> {
  const latest = new Map<string, Remark>();
  for (const r of remarks) if (r.criterion === VERIFY && r.item) latest.set(r.item, r);
  return latest;
}

/** The owner's latest answer to a remark, when it has one. */
export const lastResponse = (r: Remark) => r.history.findLast((h) => h.action === "answered_fixed" || h.action === "answered_disputed");

/** The order the Review tab, lr show and its table give the groups of remarks in. */
export const GROUP_ORDER = ["toSettle", "toFix", "verify", "minor", "toVerify", "closed"] as const;
export type RemarkGroup = (typeof GROUP_ORDER)[number];

/**
 * The remarks as the Review tab and lr show group them, each group named by who acts next on it.
 * A closed verify remark is in no group: the Analysis tab shows where its item stands.
 */
export function sortRemarks(list: Remark[]): Record<RemarkGroup, Remark[]> {
  const byScore = (a: Remark, b: Remark) => a.score - b.score || a.number - b.number;
  const forOwner = list.filter((r) => waitingFor(r) === "owner");
  const code = forOwner.filter((r) => r.criterion !== VERIFY);
  return {
    verify: forOwner.filter((r) => r.criterion === VERIFY).sort(byScore),
    toFix: code.filter((r) => r.blocking).sort(byScore),
    minor: code.filter((r) => !r.blocking).sort(byScore),
    toVerify: list.filter((r) => waitingFor(r) === "reviewer").sort(byScore),
    toSettle: list.filter((r) => waitingFor(r) === "user").sort(byScore),
    closed: list.filter((r) => !isOpen(r) && r.criterion !== VERIFY).sort((a, b) => a.number - b.number),
  };
}

/** The remarks of every group, one group after the other. */
export function listedRemarks(list: Remark[]): Remark[] {
  const groups = sortRemarks(list);
  return GROUP_ORDER.flatMap((g) => groups[g]);
}

/** The remarks' numbers as Previous and Next follow them: each has a page to reach, even one in no group. */
export function readingOrder(list: Remark[]): number[] {
  const listed = listedRemarks(list);
  return [...listed, ...list.filter((r) => !listed.includes(r))].map((r) => r.number);
}
