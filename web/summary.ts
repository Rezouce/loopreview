import type { AttentionAnswer, AttentionKind, AttentionLevel, AttentionPointView, ManifestAttention, ReviewView, Round, ThreadStatus, ThreadTarget } from "../src/core/model.ts";
import { ANSWER_LABEL, answerLabel } from "../src/core/attention.ts";
import { orphanFixes, sameActor } from "../src/core/approval.ts";
import { ATTENTION_LABEL, kindOf } from "../src/core/manifest.ts";
import { pointTitle, summaryLead } from "../src/core/lead.ts";
import { isOwner, waitingFor } from "../src/core/turn.ts";
import { classifyRef } from "./overview.ts";
import { componentsHTML, pointHomes } from "./components.ts";
import { answersHTML } from "./answers.ts";
import { choicePickerHTML, decisionOptions, pickState, pointCommentBtn, pointTitleHTML } from "./attention.ts";
import { choiceDraft } from "../src/core/choice.ts";
import { type MediaState, refHTML, staleBanner } from "./overview.ts";
import { verificationHTML } from "./verification.ts";
import { LEVEL_TERM, termAttrs } from "./terms.ts";
import { commentBtn, REVIEW_TARGET, threadsOn } from "./targets.ts";
import { STATUS_CLASS, STATUS_LABEL } from "./ui.ts";
import { ago, esc, md, plural } from "./util.ts";

// The Summary tab: what is expected of the viewer and where to look. Everything here is pure; review.ts
// only passes the view, the thread blocks and the visit anchor.

export type SummaryView = Pick<ReviewView, "me" | "review" | "summary" | "files" | "threads" | "commits" | "drafts" | "manifest" | "codeGroups"> &
  Partial<Pick<ReviewView, "attention" | "publication">>;

// ---- Attention points ----

export { ANSWER_LABEL, type AttentionAnswer };
const ANSWER_CLASS: Record<AttentionAnswer, string> = { verified: "k-ok", "not-verified": "k-warn", "out-of-scope": "k-none" };

/**
 * Where the viewer stands on an attention point (ADR 0022). A reviewer sees their own answer. Anyone else (a
 * human, the owner) sees the reviewers' answers summed up: not verified as soon as one reviewer says so, then
 * verified as soon as one verified it, then out of scope; null while nobody answered.
 */
export function attentionAnswer(view: SummaryView, index: number): AttentionAnswer | null {
  const p = view.attention?.[index];
  if (!p?.answers.length) return null;
  const mine = view.me.pid ? p.answers.find((a) => a.pid === view.me.pid) : undefined;
  if (mine) return mine.answer;
  const has = (x: AttentionAnswer) => p.answers.some((a) => a.answer === x);
  return has("not-verified") ? "not-verified" : has("verified") ? "verified" : "out-of-scope";
}

/** An attention point still asks something of the viewer until they answer it, unless they verified it or ruled it out. */
export const attentionPending = (a: AttentionAnswer | null) => a === null || a === "not-verified";

/** The kinds the Summary shows: an owner's note, a retired kind (ADR 0023), is not shown, even from an old manifest. */
type ShownKind = Exclude<AttentionKind, "note">;

export interface AttentionRow {
  index: number;
  kind: ShownKind;
  level: AttentionLevel | null;
  text: string;
  refs: string[];
  options: string[];
  choice: string | null;
  threads: { id: number; status: ThreadStatus }[];
  /** Always null for a note: it takes no answer. */
  answer: AttentionAnswer | null;
  /** The reviewers who judged the point before answers were required (see attention.ts). */
  unasked: string[];
}

export function attentionRows(v: SummaryView): AttentionRow[] {
  return (v.manifest?.current.data.attention ?? []).flatMap((a, index) => {
    const kind = kindOf(a);
    return kind === "note" ? [] : [row(v, a, index, kind)];
  });
}

function row(v: SummaryView, a: ManifestAttention, index: number, kind: ShownKind): AttentionRow {
  return {
    index,
    kind,
    level: a.level ?? null,
    text: a.text,
    refs: a.refs ?? [],
    options: a.options ?? [],
    choice: a.choice ?? null,
    threads: threadsOn(v.threads, { type: "attention", index })
      .filter((t) => !t.draft)
      .map((t) => ({ id: t.id, status: t.status })),
    answer: attentionAnswer(v, index),
    unasked: (v.attention?.[index]?.unasked ?? []).map((p) => p.name),
  };
}

/**
 * A decision is the human's to make: the agents' answers do not make it for them. It waits for the viewer
 * until they answered it themselves (an agent reviewer), picked an option, opened a thread on it, or sent a round since the
 * decision took its current form (approving goes with the owner's choices). A new manifest that leaves the
 * decision as it was does not ask again.
 */
export function decisionPending(v: SummaryView, r: Pick<AttentionRow, "index">): boolean {
  const mine = myAnswer(v, r.index);
  if (mine) return false;
  if (threadsOn(v.threads, { type: "attention", index: r.index }).some((t) => !t.draft && !t.pos.missing && sameActor(t.author, v.me))) return false;
  // A pick of theirs answers it, though still a draft: going back to the owner's choice is the way to undo it.
  if (choiceDraft(v.threads, r.index, v.me)) return false;
  const since = v.attention?.[r.index]?.since ?? v.manifest?.current.at;
  return !(since && v.review.rounds.some((x) => sameActor(x.author, v.me) && Date.parse(x.at) >= Date.parse(since)));
}

const myAnswer = (v: SummaryView, index: number) => (v.me.pid ? v.attention?.[index]?.answers.find((a) => a.pid === v.me.pid) : undefined);

/** The rows split as the Summary shows them: decisions first, then risks. */
export function rowsByKind(rows: AttentionRow[]): Record<ShownKind, AttentionRow[]> {
  return { decision: rows.filter((r) => r.kind === "decision"), risk: rows.filter((r) => r.kind === "risk") };
}

export { decisionOptions };

/**
 * Whether the viewer answered a decision or a risk: a thread of theirs sent on its current form, their own answer as an
 * agent reviewer, or, on a decision, a pick or a round sent since it took its current form (decisionPending). A draft
 * comment is not an answer until it is sent. Not answering is not a task left: a human who does not act agrees.
 */
export function pointAnswered(v: SummaryView, r: Pick<AttentionRow, "index" | "kind">): boolean {
  if (r.kind === "decision") return !decisionPending(v, r);
  if (threadsOn(v.threads, { type: "attention", index: r.index }).some((t) => !t.draft && !t.pos.missing && sameActor(t.author, v.me))) return true;
  return !!myAnswer(v, r.index);
}

/** What an entry says of the viewer's answer: their choice still a draft, or that they answered. */
export function answeredPill(v: SummaryView, r: Pick<AttentionRow, "index" | "kind">): string {
  if (r.kind === "decision" && choiceDraft(v.threads, r.index, v.me)) return '<span class="pill k-warn" title="Sent with your next round">your choice, draft</span>';
  return pointAnswered(v, r) ? '<span class="pill k-ok">answered</span>' : "";
}

// ---- Since the last visit ----

export interface VisitPoint {
  at: string;
  revision: number;
}

export interface VisitRecord {
  /** When the page was last open. */
  last: VisitPoint;
  /** The end of the visit before the current one: what "since your last visit" compares with. */
  anchor: VisitPoint | null;
}

/** A page left alone longer than this starts a new visit when it opens again; a reload within it keeps the same one. */
export const VISIT_GAP_MS = 30 * 60 * 1000;

export function startVisit(prev: VisitRecord | null, now: VisitPoint, gapMs = VISIT_GAP_MS): VisitRecord {
  if (!prev) return { last: now, anchor: null };
  const away = Date.parse(now.at) - Date.parse(prev.last.at);
  if (!(away <= gapMs)) return { last: now, anchor: prev.last };
  return { last: now, anchor: prev.anchor };
}

export const touchVisit = (r: VisitRecord, now: VisitPoint): VisitRecord => ({ ...r, last: now });

export function parseVisit(raw: string | null): VisitRecord | null {
  if (!raw) return null;
  try {
    const x = JSON.parse(raw) as VisitRecord;
    const ok = (p: unknown): p is VisitPoint =>
      !!p && typeof (p as VisitPoint).at === "string" && !Number.isNaN(Date.parse((p as VisitPoint).at)) && Number.isInteger((p as VisitPoint).revision);
    if (!ok(x?.last) || (x.anchor !== null && !ok(x.anchor))) return null;
    return { last: x.last, anchor: x.anchor };
  } catch {
    return null;
  }
}

export const visitKey = (pid: string, uid: string) => `loopreview.visit.${pid}.${uid}`;

type Store = () => Storage | undefined;
const local: Store = () => globalThis.localStorage;

/** Opens a visit of the review page and returns its anchor. Browser storage is only a convenience: without it, there is no anchor. */
export function openVisit(key: string, now: VisitPoint, storage: Store = local): VisitPoint | null {
  try {
    const rec = startVisit(parseVisit(storage()?.getItem(key) ?? null), now);
    storage()?.setItem(key, JSON.stringify(rec));
    return rec.anchor;
  } catch {
    return null;
  }
}

/** Records that the page is still open, so a reload soon after does not start a new visit. */
export function keepVisit(key: string, now: VisitPoint, storage: Store = local) {
  try {
    const rec = parseVisit(storage()?.getItem(key) ?? null);
    if (rec) storage()?.setItem(key, JSON.stringify(touchVisit(rec, now)));
  } catch {}
}

/** What "since" compares with: the later of the last visit and the viewer's last round. */
export function sinceAnchor(visit: VisitPoint | null, rounds: Pick<Round, "author" | "at" | "revision">[], me: SummaryView["me"]): VisitPoint | null {
  const mine = rounds.filter((r) => sameActor(r.author, me)).at(-1);
  const round = mine ? { at: mine.at, revision: mine.revision } : null;
  if (!visit) return round;
  if (!round) return visit;
  return Date.parse(round.at) > Date.parse(visit.at) ? round : visit;
}

export interface SinceChanges {
  revision: number | null;
  commits: number;
  threads: { id: number; status: ThreadStatus; isNew: boolean }[];
}

/** What changed since the anchor, or null without an anchor or when nothing changed: "nothing new" is not news. */
export function sinceChanges(v: SummaryView, anchor: VisitPoint | null): SinceChanges | null {
  if (!anchor) return null;
  const after = (at: string) => Date.parse(at) > Date.parse(anchor.at);
  const revision = v.summary.revision > anchor.revision ? v.summary.revision : null;
  const commits = v.commits.filter((c) => after(c.at)).length;
  const mine = (a: SummaryView["me"]) => sameActor(a, v.me);
  const threads: SinceChanges["threads"] = [];
  for (const t of v.threads) {
    if (t.draft) continue;
    const isNew = after(t.createdAt) && !mine(t.author);
    const moved = t.comments.some((c) => !c.draft && !!c.action && after(c.at) && !mine(c.author));
    if (isNew || moved) threads.push({ id: t.id, status: t.status, isNew });
  }
  if (!revision && !commits && !threads.length) return null;
  return { revision, commits, threads };
}

// ---- For you ----

export interface ForYouItem {
  text: string;
  /** A button: a thread to jump to, or a tab to open. */
  act?: { jump: number } | { tab: "code" | "history" };
  /** The human's own verdict, offered once nothing else is left to them. */
  final?: true;
}

/** Who reads the Summary: the owner, an agent reviewer, or a human (any viewer who is neither). */
export type Viewer = "owner" | "agent" | "human";

export const viewerOf = (v: Pick<SummaryView, "review" | "me">): Viewer => (isOwner(v.review, v.me) ? "owner" : v.me.agent ? "agent" : "human");

/**
 * The human's verdict on what is on screen: their latest approve or changes sent since the last publication, or
 * null. Without the publication in the view, a verdict on the current revision counts.
 */
export function humanVerdict(v: SummaryView): "approve" | "changes" | null {
  const mine = v.review.rounds.filter((x) => sameActor(x.author, v.me) && x.verdict !== "comment").at(-1);
  if (!mine) return null;
  const current = v.publication ? Date.parse(mine.at) >= Date.parse(v.publication.at) : mine.revision >= v.summary.revision;
  return current ? (mine.verdict as "approve" | "changes") : null;
}

/**
 * What the viewer can act on. A human gets only what is theirs to do: a human decision the agents stopped on,
 * decisions to make, threads waiting for them, drafts not sent, and, once nothing else is left,
 * their verdict. The reviewers' answers to the risks are the agents' work, not the human's: they are told apart
 * (riskState), since a human cannot answer them (ADR 0022). An agent reviewer also gets the risks it has not
 * verified; the owner, the threads waiting for its answer.
 */
export function forYou(v: SummaryView, rows = attentionRows(v)): ForYouItem[] {
  const out: ForYouItem[] = [];
  if (v.review.state !== "open") return out;
  const s = v.summary;
  if (s.needsHuman) out.push({ text: "a human decision is needed", act: { tab: "history" } });
  const who = viewerOf(v);
  const waiting = waitingFor({ participants: v.review.participants, threads: v.threads }, v.me).sort((a, b) => a.id - b.id);
  if (who !== "owner") {
    const decisions = rows.filter((r) => r.kind === "decision" && decisionPending(v, r)).length;
    if (decisions) out.push({ text: `${plural(decisions, "decision")} to make` });
    if (who === "agent") {
      const att = rows.filter((r) => r.kind === "risk" && attentionPending(r.answer)).length;
      if (att) out.push({ text: `${plural(att, "attention point")} not verified` });
    }
  }
  if (waiting.length) {
    const ids = waiting.map((t) => `T${t.id}`).join(", ");
    out.push({ text: who === "owner" ? `${plural(waiting.length, "thread")} waiting for your answer (${ids})` : `${plural(waiting.length, "thread")} to verify (${ids})`, act: { jump: waiting[0]!.id } });
  }
  if (who === "human") {
    // A fix no agent will verify (its author stopped or used its rounds): only the human can, and it blocks the PR
    // (ADR 0005). The human's own fixed threads are already listed above, as threads to verify.
    const orphans = orphanFixes({ ...v.review, threads: v.threads }).filter((x) => x.reason !== "human" && !waiting.includes(x.thread));
    if (orphans.length) {
      const ids = orphans.map((x) => `T${x.thread.id}`).join(", ");
      out.push({ text: `${plural(orphans.length, "fix", "fixes")} to verify that no reviewer will check (${ids})`, act: { jump: orphans[0]!.thread.id } });
    }
  }
  if (v.drafts) out.push({ text: `${plural(v.drafts, "draft")} not submitted yet` });
  // The human's verdict wins (ADR 0005): it is always theirs to give on the code on screen, even when the
  // reviewers already made the review ready, until they gave it.
  const code = v.publication?.review !== "architecture";
  if (who === "human" && !out.length && code && !humanVerdict(v)) out.push({ text: "approve or request changes", final: true });
  return out;
}

// ---- State of the risks ----

/** The reviewers' answers to the risks, summed per point as the pills show them, for every viewer alike. */
export interface RiskState {
  verified: number;
  notVerified: number;
  outOfScope: number;
  /** No answer from anyone, and some reviewer will be asked (a current lr). */
  none: number;
  /** No answer, but the reviewers who judged it sent their rounds before answers were required. */
  unasked: number;
}

export function riskState(v: SummaryView): RiskState | null {
  const risks = (v.attention ?? []).filter((p) => p.kind === "risk");
  if (!risks.length) return null;
  const s: RiskState = { verified: 0, notVerified: 0, outOfScope: 0, none: 0, unasked: 0 };
  for (const p of risks) {
    const has = (x: AttentionAnswer) => p.answers.some((a) => a.answer === x);
    if (has("not-verified")) s.notVerified++;
    else if (has("verified")) s.verified++;
    else if (has("out-of-scope")) s.outOfScope++;
    else if (p.unasked.length) s.unasked++;
    else s.none++;
  }
  return s;
}

export const UNASKED_TEXT = "no answer (sent before answers were required)";

export function riskStateText(s: RiskState): string {
  const bits: string[] = [];
  if (s.verified) bits.push(`${s.verified} verified by reviewers`);
  if (s.notVerified) bits.push(`${s.notVerified} not verified`);
  if (s.outOfScope) bits.push(`${s.outOfScope} out of scope`);
  if (s.none) bits.push(`${s.none} with no answer yet`);
  if (s.unasked) bits.push(`${s.unasked} with ${UNASKED_TEXT}`);
  return `Risks: ${bits.join(", ")}.`;
}

// ---- Rendering ----

export interface SummaryCtx {
  view: SummaryView;
  block(target: ThreadTarget): string;
  missing(): string;
  mediaUrl(mediaId: string): string;
  /** What the loaded images told the page, and the viewer's picks in the compare views. */
  media?: MediaState;
  anchor: VisitPoint | null;
  /** With diagrams the components have their own tab, and their threads live there. */
  hasDiagrams: boolean;
  /** The folds the viewer opened on this page, by key (a point, a reviewer's round). */
  folds?: Record<string, boolean>;
  /** What the viewer typed in a decision's "Other…" and did not choose yet, by the point's index. */
  typed?: ReadonlyMap<number, string>;
  /** The component expanded in place in the Components block (ADR 0031). */
  expanded?: string | null;
}

function itemHTML(x: ForYouItem) {
  if (!x.act) return `<span>${esc(x.text)}</span>`;
  if ("jump" in x.act) return `<button class="lnk" data-act="jump" data-tid="${x.act.jump}">${esc(x.text)}</button>`;
  return `<button class="lnk" data-act="tab" data-tab="${x.act.tab}">${esc(x.text)}</button>`;
}

export function sinceText(c: SinceChanges): string {
  const bits: string[] = [];
  if (c.revision) bits.push(`version ${c.revision}`);
  if (c.commits) bits.push(plural(c.commits, "commit"));
  // A new thread still open is news; one that changed state since is told by its state, new or not.
  const fresh = c.threads.filter((t) => t.isNew && t.status === "open");
  const moved = c.threads.filter((t) => !fresh.includes(t));
  if (fresh.length) bits.push(`${plural(fresh.length, "new thread")} (${fresh.map((t) => `T${t.id}`).join(", ")})`);
  for (const st of ["resolved", "fixed", "disputed", "open"] as ThreadStatus[]) {
    const ids = moved.filter((t) => t.status === st).map((t) => `T${t.id}`);
    if (ids.length) bits.push(`${ids.join(", ")} ${st === "open" ? "reopened" : STATUS_LABEL[st].toLowerCase()}`);
  }
  return bits.join(", ");
}

/**
 * The For you block (ADR 0027): the lead sentence, then an index of every decision and risk. Each point is answered
 * at its home: here when it cites no component, else in its component's expanded card (ADR 0031), where its entry
 * leads. Without a SummaryCtx, only the lead sentence.
 */
export function forYouHTML(v: SummaryView, rows: AttentionRow[], anchor: VisitPoint | null, ctx?: SummaryCtx): string {
  const items = forYou(v, rows);
  const s = v.summary;
  const since = sinceChanges(v, anchor);
  const closed = v.review.state !== "open";
  // A human still to give their verdict on a review the reviewers made ready: the callout says that nothing blocks
  // the PR, so that what is left to them never reads as a reason it is not ready.
  const ready = s.readyForPr && viewerOf(v) === "human" && !humanVerdict(v);
  // The agents are done and only this human's approval is missing: say it is their turn, where the owner's link lands.
  const turn = s.awaitingUser && viewerOf(v) === "human" && !humanVerdict(v);
  const tone = closed ? "border" : s.needsHuman ? "warning" : items.length && !ready && !turn ? "info" : "success";
  const list = items.map(itemHTML).join(", ");
  const lead = closed
    ? "<b>The review is closed.</b>"
    : turn
      ? `<b>Your turn:</b> the agents approved, the <button class="lnk" data-act="tab" data-tab="history">PR</button> waits for you: ${!items.length ? "approve or request changes" : items.some((x) => x.final) ? list : `${list}, then approve or request changes`}.`
      : ready
      ? `<b>Nothing blocks the <button class="lnk" data-act="tab" data-tab="history">PR</button>:</b> ${!items.length ? "approve or request changes" : items.some((x) => x.final) ? list : `${list}, then approve or request changes`}.`
      : items.length
      ? `<b>For you:</b> ${items.map(itemHTML).join(", ")}.`
      : s.readyForPr
        ? `<b>Nothing left for you:</b> the review is <button class="lnk" data-act="tab" data-tab="history">ready for PR</button>.`
        : "<b>Nothing left for you</b> for now.";
  const sinceLine = since ? `<div class="mut fysince">Since your last visit (${ago(anchor!.at)}): ${esc(sinceText(since))}.</div>` : "";
  const callout = `<div class="foryou" style="--kc:var(--${tone})"><div>${lead}</div>${sinceLine}</div>`;
  const kinds = rowsByKind(rows);
  const points = [...kinds.decision, ...kinds.risk];
  if (!ctx || !v.manifest || !points.length) return callout;
  const homes = pointHomes(v);
  const counts = [kinds.decision.length ? plural(kinds.decision.length, "decision") : "", kinds.risk.length ? plural(kinds.risk.length, "risk") : ""].filter(Boolean).join(" · ");
  // The reviewers' work on the risks, in one line: it is information for the human, not something they must do.
  const state = riskState(v);
  const line = state ? `<p class="mut sline srisks">${esc(riskStateText(state))}</p>` : "";
  const entries = points.map((r) => (homes.has(r.index) ? awayEntryHTML(ctx, r, homes.get(r.index)!) : hereEntryHTML(ctx, r)));
  return `<section class="card sfy" id="b-foryou">${callout}<div class="bh fyh"><h2><span class="term"${termAttrs("attention")}>Decisions and risks</span></h2><span class="mut">${counts}</span></div>
    <p class="mut sline">Answer each one here or in its component. Not acting on one means you agree with it.</p>${line}<div class="apts">${entries.join("")}</div></section>`;
}

/** The kind badge of a decision or a risk: "decision" (and its level), or the risk's level. */
const kindBadge = (r: Pick<AttentionRow, "kind" | "level">) => (r.kind === "decision" ? `<span class="pill k-brand">decision</span>${levelPill(r.level)}` : levelPill(r.level ?? "risk"));

/** A point that cites no component: answered here, with its choices or its Comment button. */
function hereEntryHTML(ctx: SummaryCtx, r: AttentionRow): string {
  const body = r.kind === "decision" ? choicePickerHTML(r, r.index, pickState(ctx.view, r.index, ctx.typed?.get(r.index))) : "";
  return pointHTML(ctx, r, `${kindBadge(r)}${answeredPill(ctx.view, r)}`, body, codeLinkHTML(ctx, r));
}

/** A point at home in a component: a link that expands that component on the point, where the human answers it. */
function awayEntryHTML(ctx: SummaryCtx, r: AttentionRow, home: string): string {
  const name = ctx.view.manifest?.current.data.components?.find((c) => c.id === home)?.name ?? home;
  const cls = r.kind === "risk" ? `lv-${r.level ?? "risk"}` : `kd-${r.kind}`;
  return `<div class="apt att fyaway ${cls}" id="fy-attention-${r.index}"><div class="ahead"><div class="atitle"><span class="attl">${md(pointTitle(r.text).title)}</span></div></div>
    <div class="ameta">${kindBadge(r)}<button class="lnk fyhome" data-act="comp-point" data-id="${esc(home)}" data-i="${r.index}" title="Answer it in the component">in ${esc(name)} →</button>${answeredPill(ctx.view, r)}<span class="mut" title="Point ${r.index + 1} of the manifest">${r.index + 1}</span></div></div>`;
}

function levelPill(level: AttentionLevel | null) {
  return level ? `<span class="pill"${termAttrs(LEVEL_TERM[level])}>${ATTENTION_LABEL[level]}</span>` : "";
}

export interface StatePill {
  text: string;
  cls: string;
  /** A thread on the point: the pill jumps to it. */
  tid?: number;
}

/**
 * The pills on a point's card: only what the risk line above does not say (ADR 0028). Each thread on the point with
 * its status, and the reviewers' answer summed up, worded for its kind. A point with no answer and no thread has no
 * pill: the risk line counts the risks nobody answered, and the fold says who judged one before answers were asked.
 */
export function statePills(r: Pick<AttentionRow, "kind" | "threads" | "answer">): StatePill[] {
  const out: StatePill[] = r.threads.map((t) => ({ text: `T${t.id} · ${STATUS_LABEL[t.status].toLowerCase()}`, cls: STATUS_CLASS[t.status], tid: t.id }));
  if (r.answer) out.push({ text: answerLabel(r.kind, r.answer), cls: ANSWER_CLASS[r.answer] });
  return out;
}

/** Why nobody answered a point whose reviewers judged it before answers were required (ADR 0027); empty otherwise. */
export function unaskedText(r: Pick<AttentionRow, "kind" | "answer" | "unasked">): string {
  if (r.answer || !r.unasked.length) return "";
  return `Not asked: ${r.unasked.join(", ")} judged this point before reviewers had to answer attention points.`;
}

/** The key of a point's fold on the Summary, in the page's folds: a jump to one of its threads opens it. */
export const pointFoldKey = (index: number) => `att-${index}`;

function pillHTML(p: StatePill) {
  if (p.tid === undefined) return `<span class="pill ${p.cls}">${esc(p.text)}</span>`;
  return `<button class="pill ${p.cls}" data-act="jump" data-tid="${p.tid}" title="Go to T${p.tid}">${esc(p.text)}</button>`;
}

/**
 * A point leads with its title, in bold (ADR 0028). The rest of its text, its refs and the reviewers' answers fold
 * under it, opened from the title; a decision's options stay in view, and so do the threads on the point.
 */
function pointHTML(ctx: SummaryCtx, r: AttentionRow, head: string, body: string, acts = ""): string {
  const mv = ctx.view.manifest!;
  const target = { type: "attention" as const, index: r.index };
  const { title, rest } = pointTitle(r.text);
  const refs = r.refs.map((x) => refHTML(x, mv, ctx.view.files)).join("");
  const answers = answersHTML(givenOnly(ctx.view.attention?.[r.index]), ctx.view.publication?.revision);
  const unasked = unaskedText(r);
  const fold = `${rest ? `<div class="desc">${md(rest)}</div>` : ""}${refs ? `<div class="refs">${refs}</div>` : ""}${answers}${unasked ? `<div class="aunask mut">${esc(unasked)}</div>` : ""}`;
  const key = pointFoldKey(r.index);
  const open = !!ctx.folds?.[key];
  const cls = r.kind === "risk" ? `lv-${r.level ?? "risk"}` : `kd-${r.kind}`;
  const titleHTML = pointTitleHTML(title, fold ? { act: "fold", data: `data-key="${key}"`, open, controls: `af-${r.index}` } : null);
  return `<div class="apt att ${cls}" id="b-attention-${r.index}"><div class="ahead">${titleHTML}${pointCommentBtn(r.index)}</div>
        <div class="ameta">${head}<span class="mut" title="Point ${r.index + 1} of the owner's description">${r.index + 1}</span>${statePills(r).map(pillHTML).join("")}</div>
        ${body}${acts}${fold && open ? `<div class="afold" id="af-${r.index}">${fold}</div>` : ""}${ctx.block(target)}</div>`;
}

/** The code a point cites first, as a link: "See in src/a.ts:42 →". */
function codeLinkHTML(ctx: SummaryCtx, r: AttentionRow): string {
  const mv = ctx.view.manifest!;
  for (const ref of r.refs) {
    const x = classifyRef(ref, mv, ctx.view.files);
    if (x.kind !== "file") continue;
    const at = x.line ? `${x.path}:${x.line}` : x.path;
    return `<div class="acode-link"><button class="lnk" data-act="ref-file" data-path="${esc(x.path)}"${x.line ? ` data-line="${x.line}"` : ""}>See in ${esc(at)} →</button></div>`;
  }
  return "";
}

/** A decision or a risk at its home, in its component's expanded card (ADR 0031). */
export function homePointHTML(ctx: SummaryCtx, r: AttentionRow): string {
  const body = r.kind === "decision" ? choicePickerHTML(r, r.index, pickState(ctx.view, r.index, ctx.typed?.get(r.index))) : "";
  return pointHTML(ctx, r, `${kindBadge(r)}${answeredPill(ctx.view, r)}`, body, codeLinkHTML(ctx, r));
}

// The risk line counts the points nobody answered: the list in the fold only shows the answers given.
const givenOnly = (p: AttentionPointView | undefined) => (p ? { ...p, missing: [] } : p);

/**
 * When the owner last published: the latest revision or manifest. Not the review's updatedAt, which moves with every
 * write, the viewer's own (a file marked viewed, a draft).
 */
export function publishedAt(v: Pick<SummaryView, "review" | "manifest">): string {
  const times = [v.review.revisions.at(-1)?.at, v.manifest?.current.at].filter((t): t is string => !!t);
  if (!times.length) return v.review.createdAt;
  return times.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a));
}

/**
 * The Subject card: what the branch is about, first on the page. The title, where the branch goes and who owns it,
 * the owner's summary (what changes for the user, ADR 0024; how it is built is left to the components), and the
 * description folded under "Why?". Edits go through a comment to the owner; the History tab keeps the Edit button.
 */
function subjectHTML(ctx: SummaryCtx): string {
  const v = ctx.view;
  const r = v.review;
  const mv = v.manifest;
  const lead = summaryLead(mv?.current.data);
  const summary = lead ? md(lead) : "";
  const desc = r.description?.trim() ? md(r.description) : "";
  const meta = `<div class="smeta"><code class="mono">${esc(r.head)} → ${esc(r.base)}</code> · by ${esc(r.author.name)}${r.author.agent ? " (agent)" : ""} · updated ${ago(publishedAt(v))}</div>`;
  // Without a summary the description is all there is to read: it is shown, not folded.
  const body = summary
    ? `<div class="desc slead">${summary}</div>${desc ? `<details class="swhy" data-keep="why"><summary>Why?</summary><div class="desc">${desc}</div></details>` : ""}`
    : desc
      ? `<div class="desc slead">${desc}</div>`
      : '<div class="desc mut">No description.</div>';
  // With no summary to comment on, the one button comments on the whole review.
  return `<section class="card blk" id="b-summary"><div class="stop"><h1>${esc(r.title)}</h1>${commentBtn(summary ? { type: "summary" } : REVIEW_TARGET)}</div>
    ${meta}${body}
    ${mv ? "" : '<div class="desc mut sline">The owner has not described this branch yet.</div>'}
    ${ctx.block({ type: "summary" })}</section>`;
}

// The Summary stacks four blocks in one column, most important first (ADR 0031). A block that is not built yet
// holds its current equivalent: the attention points in For you, the link to the diagrams in Components.
const blockHTML = (name: string, parts: string[]) => {
  const body = parts.filter(Boolean).join("");
  return body ? `<div class="scol sblk" data-block="${name}">${body}</div>` : "";
};

export function summaryHTML(ctx: SummaryCtx): string {
  const v = ctx.view;
  const mv = v.manifest;
  const rows = attentionRows(v);

  // Subject: what the branch does (ADR 0024).
  const subject = blockHTML("subject", [subjectHTML(ctx), mv ? staleBanner(mv) : ""]);

  // For you: what waits for the human, then an index of every decision and risk. A point that cites a component is
  // answered in that component's card (ADR 0031): its entry here leads there.
  const forYouBlock = blockHTML("for-you", [forYouHTML(v, rows, ctx.anchor, ctx)]);

  // Verification: the proofs that the change works, then the project checks (ADR 0032); the media items are shown
  // here, as proofs.
  const verification = blockHTML("verification", [verificationHTML({ view: v, block: ctx.block, mediaUrl: ctx.mediaUrl, media: ctx.media, folds: ctx.folds })]);

  // Components: the map of the branch, zoomed in three levels (ADR 0031), with its diagrams in the Architecture tab.
  const byIndex = new Map(rows.map((x) => [x.index, x]));
  const comps = blockHTML("components", [
    componentsHTML({
      view: v,
      expanded: ctx.expanded ?? null,
      folds: ctx.folds,
      point: (i) => (byIndex.has(i) ? homePointHTML(ctx, byIndex.get(i)!) : ""),
      block: ctx.block,
      hasDiagrams: ctx.hasDiagrams,
    }),
  ]);

  return `<div class="inner">${subject}${forYouBlock}${verification}${comps}${ctx.missing()}</div>`;
}
