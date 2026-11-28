import type { AttentionAnswer, AttentionKind, AttentionLevel, AttentionPointView, ReviewView, Round, ThreadStatus, ThreadTarget } from "../src/core/model.ts";
import { ANSWER_LABEL, answerLabel } from "../src/core/attention.ts";
import { orphanFixes, sameActor } from "../src/core/approval.ts";
import { ATTENTION_LABEL, componentOf, kindOf } from "../src/core/manifest.ts";
import { pointTitle, SUMMARY_MAX, summaryParts } from "../src/core/lead.ts";
import { isOwner, waitingFor } from "../src/core/turn.ts";
import { componentPaths, statusPill } from "./architecture.ts";
import { answersHTML } from "./answers.ts";
import { pointCommentBtn, pointTitleHTML } from "./attention.ts";
import { checkedRows, checksCardHTML } from "./checks.ts";
import { type MediaState, mediaCardHTML, refHTML, staleBanner } from "./overview.ts";
import { LEVEL_TERM, termAttrs } from "./terms.ts";
import { commentBtn, REVIEW_TARGET, threadsOn } from "./targets.ts";
import { ICON_C, STATUS_CLASS, STATUS_LABEL } from "./ui.ts";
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

export interface AttentionRow {
  index: number;
  kind: AttentionKind;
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
  return (v.manifest?.current.data.attention ?? []).map((a, index) => ({
    index,
    kind: kindOf(a),
    level: a.level ?? null,
    text: a.text,
    refs: a.refs ?? [],
    options: a.options ?? [],
    choice: a.choice ?? null,
    threads: threadsOn(v.threads, { type: "attention", index })
      .filter((t) => !t.draft)
      .map((t) => ({ id: t.id, status: t.status })),
    answer: kindOf(a) === "note" ? null : attentionAnswer(v, index),
    unasked: (v.attention?.[index]?.unasked ?? []).map((p) => p.name),
  }));
}

/**
 * A decision is the human's to make: the agents' answers do not make it for them. It waits for the viewer
 * until they answered it themselves (an agent reviewer), opened a thread on it, or sent a round since the
 * decision took its current form (approving goes with the owner's choices). A new manifest that leaves the
 * decision as it was does not ask again.
 */
export function decisionPending(v: SummaryView, r: Pick<AttentionRow, "index">): boolean {
  const mine = myAnswer(v, r.index);
  if (mine) return false;
  if (threadsOn(v.threads, { type: "attention", index: r.index }).some((t) => !t.draft && sameActor(t.author, v.me))) return false;
  const since = v.attention?.[r.index]?.since ?? v.manifest?.current.at;
  return !(since && v.review.rounds.some((x) => sameActor(x.author, v.me) && Date.parse(x.at) >= Date.parse(since)));
}

const myAnswer = (v: SummaryView, index: number) => (v.me.pid ? v.attention?.[index]?.answers.find((a) => a.pid === v.me.pid) : undefined);

/** The rows split as the Summary shows them: decisions first, then risks, and the owner's notes apart. */
export function rowsByKind(rows: AttentionRow[]): Record<AttentionKind, AttentionRow[]> {
  return { decision: rows.filter((r) => r.kind === "decision"), risk: rows.filter((r) => r.kind === "risk"), note: rows.filter((r) => r.kind === "note") };
}

/** A decision's options as shown, the owner's choice marked; a choice outside the options (or with none) comes last. */
export function decisionOptions(r: Pick<AttentionRow, "options" | "choice">): { text: string; chosen: boolean }[] {
  const out = r.options.map((o) => ({ text: o, chosen: o === r.choice }));
  if (r.choice && !r.options.includes(r.choice)) out.push({ text: r.choice, chosen: true });
  return out;
}

// ---- Reading path ----

export interface ReadingStep {
  /** The component id, or null for the files outside every component. */
  id: string | null;
  name: string;
  status?: "added" | "modified" | "removed";
  paths: string[];
  viewed: number;
  changed: boolean;
}

export function readingPath(v: SummaryView): ReadingStep[] {
  const comps = v.manifest?.current.data.components ?? [];
  if (!comps.length) return [];
  const viewed = new Set(v.files.filter((f) => f.viewed).map((f) => f.path));
  const count = (paths: string[]) => paths.filter((p) => viewed.has(p)).length;
  const steps: ReadingStep[] = comps.map((c) => {
    const paths = componentPaths(v, c.id);
    return { id: c.id, name: c.name, status: c.status, paths, viewed: count(paths), changed: !!v.manifest?.changedComponents.includes(c.id) };
  });
  const outside = v.codeGroups
    ? (v.codeGroups.find((g) => g.id === null)?.files ?? [])
    : v.files.filter((f) => componentOf(comps, f.path) === null).map((f) => f.path);
  if (outside.length) steps.push({ id: null, name: "Outside components", paths: outside, viewed: count(outside), changed: false });
  return steps;
}

export const stepDone = (s: ReadingStep) => s.paths.length > 0 && s.viewed === s.paths.length;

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
 * decisions to make, threads waiting for them, files not viewed, drafts not sent, and, once nothing else is left,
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
    // Notes ask nothing of anyone: only decisions and risks count.
    const decisions = rows.filter((r) => r.kind === "decision" && decisionPending(v, r)).length;
    if (decisions) out.push({ text: `${plural(decisions, "decision")} to make` });
    if (who === "agent") {
      const att = rows.filter((r) => r.kind === "risk" && attentionPending(r.answer)).length;
      if (att) out.push({ text: `${plural(att, "attention point")} not verified` });
    }
    const left = v.files.filter((f) => !f.viewed).length;
    if (left) out.push({ text: `${plural(left, "file")} not viewed`, act: { tab: "code" } });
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
  /** The folds the viewer opened on this page ("context": the whole description). */
  folds?: Record<string, boolean>;
}

/** A description longer than a summary may be is clamped to two lines under the lead, the rest one click away. */
export const contextClamped = (description: string, hasLead: boolean) => hasLead && description.trim().length > SUMMARY_MAX;

function itemHTML(x: ForYouItem) {
  if (!x.act) return `<span>${esc(x.text)}</span>`;
  if ("jump" in x.act) return `<button class="lnk" data-act="jump" data-tid="${x.act.jump}">${esc(x.text)}</button>`;
  return `<button class="lnk" data-act="tab" data-tab="${x.act.tab}">${esc(x.text)}</button>`;
}

export function sinceText(c: SinceChanges): string {
  const bits: string[] = [];
  if (c.revision) bits.push(`revision ${c.revision}`);
  if (c.commits) bits.push(plural(c.commits, "commit"));
  // A new thread still open is news; one that changed state since is told by its state, new or not.
  const fresh = c.threads.filter((t) => t.isNew && t.status === "open");
  const moved = c.threads.filter((t) => !fresh.includes(t));
  if (fresh.length) bits.push(`${plural(fresh.length, "new thread")} (${fresh.map((t) => `T${t.id}`).join(", ")})`);
  for (const st of ["resolved", "fixed", "disputed", "open"] as ThreadStatus[]) {
    const ids = moved.filter((t) => t.status === st).map((t) => `T${t.id}`);
    if (ids.length) bits.push(`${ids.join(", ")} ${st === "open" ? "reopened" : STATUS_LABEL[st].toLowerCase()}`);
  }
  return bits.length ? bits.join(", ") : "nothing new";
}

export function forYouHTML(v: SummaryView, rows: AttentionRow[], anchor: VisitPoint | null): string {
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
  return `<div class="foryou" style="--kc:var(--${tone})"><div>${lead}</div>${sinceLine}</div>`;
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
  if (r.kind !== "note" && r.answer) out.push({ text: answerLabel(r.kind, r.answer), cls: ANSWER_CLASS[r.answer] });
  return out;
}

/** Why nobody answered a point whose reviewers judged it before answers were required (ADR 0027); empty otherwise. */
export function unaskedText(r: Pick<AttentionRow, "kind" | "answer" | "unasked">): string {
  if (r.kind === "note" || r.answer || !r.unasked.length) return "";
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
function pointHTML(ctx: SummaryCtx, r: AttentionRow, head: string, body: string): string {
  const mv = ctx.view.manifest!;
  const target = { type: "attention" as const, index: r.index };
  const { title, rest } = pointTitle(r.text);
  const refs = r.refs.map((x) => refHTML(x, mv, ctx.view.files, ctx.hasDiagrams)).join("");
  const answers = r.kind === "note" ? "" : answersHTML(givenOnly(ctx.view.attention?.[r.index]), ctx.view.publication?.revision);
  const unasked = unaskedText(r);
  const fold = `${rest ? `<div class="desc">${md(rest)}</div>` : ""}${refs ? `<div class="refs">${refs}</div>` : ""}${answers}${unasked ? `<div class="aunask mut">${esc(unasked)}</div>` : ""}`;
  const key = pointFoldKey(r.index);
  const open = !!ctx.folds?.[key];
  const cls = r.kind === "risk" ? `lv-${r.level ?? "risk"}` : `kd-${r.kind}`;
  const titleHTML = pointTitleHTML(title, fold ? { act: "fold", data: `data-key="${key}"`, open, controls: `af-${r.index}` } : null);
  return `<div class="apt att ${cls}" id="b-attention-${r.index}"><div class="ahead">${titleHTML}${pointCommentBtn(r.index)}</div>
        <div class="ameta">${head}<span class="mut" title="Point ${r.index + 1} of the manifest">${r.index + 1}</span>${statePills(r).map(pillHTML).join("")}</div>
        ${body}${fold && open ? `<div class="afold" id="af-${r.index}">${fold}</div>` : ""}${ctx.block(target)}</div>`;
}

function choicesHTML(r: AttentionRow): string {
  const opts = decisionOptions(r);
  if (!opts.length) return '<div class="dnone mut">No choice from the owner: you decide.</div>';
  return `<ul class="dopts" aria-label="Options">${opts
    .map((o) =>
      o.chosen
        ? `<li class="chosen"><span class="dmark" aria-hidden="true">✓</span><span class="dtext">${esc(o.text)}</span><span class="pill k-ok">owner's choice</span></li>`
        : `<li><span class="dmark" aria-hidden="true"></span><span class="dtext">${esc(o.text)}</span></li>`,
    )
    .join("")}</ul>${r.choice ? "" : '<div class="dnone mut">No choice from the owner: you decide.</div>'}`;
}

function decisionsHTML(ctx: SummaryCtx, rows: AttentionRow[]): string {
  if (!rows.length) return "";
  return `<section class="card sdecide"><h2><span class="term"${termAttrs("a-decision")}>To decide</span> <span class="c">${rows.length}</span></h2>
    <p class="mut sline">Choices the owner made, or left open, that are yours to make. Comment on one to disagree or to choose.</p><div class="apts">${rows
      .map((r) => pointHTML(ctx, r, `<span class="pill k-brand">decision</span>${levelPill(r.level)}`, choicesHTML(r)))
      .join("")}</div></section>`;
}

function risksHTML(ctx: SummaryCtx, rows: AttentionRow[]): string {
  if (!rows.length) return "";
  // The reviewers' work on the risks, in one line: it is information for the human, not something they must do.
  const state = riskState(ctx.view);
  const line = state ? `<p class="mut sline srisks">${esc(riskStateText(state))}</p>` : "";
  return `<section class="card"><h2><span class="term"${termAttrs("attention")}>Attention points</span> <span class="c">${rows.length}</span></h2>${line}<div class="apts">${rows
    .map((r) => pointHTML(ctx, r, levelPill(r.level ?? "risk"), ""))
    .join("")}</div></section>`;
}

function notesHTML(ctx: SummaryCtx, rows: AttentionRow[]): string {
  if (!rows.length) return "";
  // Folded, unless one of them has a thread: then it is part of the discussion.
  const open = rows.some((r) => r.threads.length) ? " open" : "";
  return `<details class="card snotes" data-keep="notes"${open}><summary><span class="term"${termAttrs("a-note")}>Owner's notes</span> <span class="c">${rows.length}</span>
    <span class="mut">about the review itself, nothing to check</span></summary><div class="apts">${rows.map((r) => pointHTML(ctx, r, "", "")).join("")}</div></details>`;
}

// The risk line counts the points nobody answered: the list in the fold only shows the answers given.
const givenOnly = (p: AttentionPointView | undefined) => (p ? { ...p, missing: [] } : p);

function progressHTML(viewed: number, total: number) {
  return `<span class="prog">${viewed}/${total} viewed<span class="bar"><i style="width:${total ? (viewed / total) * 100 : 0}%"></i></span></span>`;
}

function pathHTML(ctx: SummaryCtx, steps: ReadingStep[]): string {
  const v = ctx.view;
  const viewed = v.files.filter((f) => f.viewed).length;
  const head = `<div class="bh"><h2>Reading path</h2><span class="sp"></span>${progressHTML(viewed, v.files.length)}</div>`;
  if (!steps.length) {
    const body = v.files.length
      ? `<p class="mut sline">No components described: read the files in diff order.</p><div class="cacts"><button class="btn sm" data-act="tab" data-tab="code">Read the code</button></div>`
      : '<p class="mut sline">The branch changes no file.</p>';
    return `<section class="card">${head}${body}</section>`;
  }
  let n = 0;
  return `<section class="card">${head}<ol class="steps">${steps
    .map((s) => {
      const done = stepDone(s);
      const num = s.id === null ? "…" : String(++n);
      const files = s.paths.length ? `${plural(s.paths.length, "file")}${s.viewed && !done ? ` · ${s.viewed} viewed` : ""}` : "no diff file";
      const target = s.id === null ? null : ({ type: "component", id: s.id } as const);
      const comment =
        target && !ctx.hasDiagrams
          ? `<button class="ib" data-act="t-comment" data-target="${esc(JSON.stringify(target))}" title="Comment on ${esc(s.name)}" aria-label="Comment on ${esc(s.name)}">${ICON_C}</button>`
          : "";
      const threads = target && !ctx.hasDiagrams ? ctx.block(target) : "";
      return `<li class="step${done ? " done" : ""}" id="comp-${esc(s.id ?? "")}"><div class="srh"><span class="sdot" aria-label="${done ? "all viewed" : "not all viewed"}">${done ? "✓" : num}</span>
        <button class="sname" data-act="read-code" data-id="${esc(s.id ?? "")}" ${s.paths.length ? 'title="Read it in the Code tab"' : 'disabled title="No diff file matches its patterns"'}>${esc(s.name)}</button>
        ${s.status ? statusPill(s.status) : ""}${s.changed ? '<span class="pill k-warn" title="One of its files changed since the manifest was sent">changed since</span>' : ""}
        <span class="sp"></span><span class="mut">${files}</span>${comment}</div>${threads}</li>`;
    })
    .join("")}</ol></section>`;
}

function generalHTML(ctx: SummaryCtx) {
  const list = ctx.block(REVIEW_TARGET);
  if (!list) return "";
  return `<section class="card blk" id="b-review"><div class="bh"><h2>Whole review</h2></div>${list}</section>`;
}

function contextHTML(desc: string, labelled: boolean, clamped: boolean, open: boolean): string {
  const body = `${labelled ? '<span class="slab">Context</span>' : ""}${desc}`;
  if (!clamped) return `<div class="desc sdesc">${body}</div>`;
  return `<div class="desc sdesc"><div class="sctx${open ? "" : " clamp"}">${body}</div><button class="lnk smore" data-act="fold" data-key="context" aria-expanded="${open}">${open ? "less" : "more"}</button></div>`;
}

export function summaryHTML(ctx: SummaryCtx): string {
  const v = ctx.view;
  const r = v.review;
  const mv = v.manifest;
  const m = mv?.current.data;
  const rows = attentionRows(v);
  const parts: string[] = [];
  parts.push(`<div class="ovh"><h1>${esc(r.title)}</h1>
    <div class="facts"><span>by ${esc(r.author.name)}${r.author.agent ? " (agent)" : ""}</span><span>${esc(r.head)} → ${esc(r.base)}</span><span>revision ${v.summary.revision}</span>${
      mv ? `<span>manifest ${mv.versions > 1 ? `version ${mv.current.n} of ${mv.versions}` : "version 1"}, ${ago(mv.current.at)}</span>` : ""
    }</div></div>`);
  parts.push(forYouHTML(v, rows, ctx.anchor));
  if (mv) parts.push(staleBanner(mv));

  // The lead says what changes for the user; how it is built is folded (ADR 0024).
  const { lead, details } = summaryParts(m);
  const summary = lead ? md(lead) : "";
  const desc = r.description?.trim() ? md(r.description) : "";
  const built = details
    ? `<details class="sbuilt" data-keep="built"><summary>How it's built</summary><div class="desc">${md(details)}</div></details>`
    : "";
  parts.push(`<section class="card blk" id="b-summary"><div class="bh"><h2>What changes</h2><span class="sp"></span>${summary ? commentBtn({ type: "summary" }) : ""}${commentBtn(
    REVIEW_TARGET,
    "Comment on the whole review",
  )}<button class="btn sm" data-act="edit-review" title="Edit the title and description">Edit</button></div>
    ${summary ? `<div class="desc slead">${summary}</div>` : ""}
    ${desc ? contextHTML(desc, !!summary, contextClamped(r.description ?? "", !!summary), !!ctx.folds?.context) : ""}
    ${built}
    ${!summary && !desc ? '<div class="desc mut">No description.</div>' : ""}
    ${mv ? "" : '<div class="desc mut sline">No manifest: the owner described no attention points or components (<code class="mono">lr publish</code> with a manifest, see the <code class="mono">loopreview-owner</code> skill).</div>'}
    ${ctx.block({ type: "summary" })}</section>`);
  parts.push(generalHTML(ctx));

  const kinds = rowsByKind(rows);
  const att = decisionsHTML(ctx, kinds.decision) + risksHTML(ctx, kinds.risk) + notesHTML(ctx, kinds.note);
  // What the reviewers checked sits under the reading path: next to the attention points on a wide screen, after the
  // path on a narrow one, so it never pushes either down (ADR 0025).
  const side = `<div class="scol">${pathHTML(ctx, readingPath(v))}${checksCardHTML(checkedRows(v), ctx.folds)}</div>`;
  parts.push(att ? `<div class="sgrid"><div class="scol">${att}</div>${side}</div>` : side);

  const media = m?.media ?? [];
  if (media.length) parts.push(mediaCardHTML(media, ctx.block, ctx.mediaUrl, ctx.media));
  if (ctx.hasDiagrams) {
    parts.push(`<p class="mut sline">Diagrams of the components are in the <button class="lnk" data-act="tab" data-tab="architecture">Architecture</button> tab.</p>`);
  }
  parts.push(ctx.missing());
  return `<div class="inner">${parts.join("")}</div>`;
}
