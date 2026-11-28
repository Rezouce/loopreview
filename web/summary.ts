import type { AttentionAnswer, AttentionKind, AttentionLevel, AttentionPointView, ManifestAttention, ReviewView, ThreadStatus, ThreadTarget } from "../src/core/model.ts";
import { answerLabel } from "../src/core/attention.ts";
import { sameActor } from "../src/core/approval.ts";
import { ATTENTION_LABEL, kindOf } from "../src/core/manifest.ts";
import { pointTitle, summaryLead } from "../src/core/lead.ts";
import { componentsHTML, pointHomes } from "./components.ts";
import { answersHTML } from "./answers.ts";
import { choicePickerHTML, pickState, pointCommentBtn, pointTitleHTML } from "./attention.ts";
import { choiceDraft } from "../src/core/choice.ts";
import { classifyRef, type MediaState, refHTML } from "./overview.ts";
import { verificationHTML } from "./verification.ts";
import { LEVEL_TERM, termAttrs } from "./terms.ts";
import { commentBtn, REVIEW_TARGET, threadsOn } from "./targets.ts";
import { STATUS_CLASS, STATUS_LABEL } from "./ui.ts";
import { ago, esc, md, plural } from "./util.ts";

// The Summary tab: what is expected of the viewer and where to look. Everything here is pure; review.ts
// only passes the view and the thread blocks.

export type SummaryView = Pick<ReviewView, "me" | "review" | "summary" | "files" | "threads" | "commits" | "drafts" | "manifest" | "codeGroups"> &
  Partial<Pick<ReviewView, "attention" | "publication">>;

// ---- Attention points ----

const ANSWER_CLASS: Record<AttentionAnswer, string> = { verified: "k-ok", "not-verified": "k-warn", "out-of-scope": "k-none" };

/**
 * Where the viewer stands on an attention point (ADR 0022). A reviewer sees their own answer. Anyone else (a
 * human, the owner) sees the reviewers' answers summed up: not verified as soon as one reviewer says so, then
 * verified as soon as one verified it, then out of scope; null while nobody answered.
 */
function attentionAnswer(view: SummaryView, index: number): AttentionAnswer | null {
  const p = view.attention?.[index];
  if (!p?.answers.length) return null;
  const mine = view.me.pid ? p.answers.find((a) => a.pid === view.me.pid) : undefined;
  if (mine) return mine.answer;
  const has = (x: AttentionAnswer) => p.answers.some((a) => a.answer === x);
  return has("not-verified") ? "not-verified" : has("verified") ? "verified" : "out-of-scope";
}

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
  if (myAnswer(v, r.index) || sentThreadOn(v, r.index)) return false;
  // A pick of theirs answers it, though still a draft: going back to the owner's choice is the way to undo it.
  if (choiceDraft(v.threads, r.index, v.me)) return false;
  const since = v.attention?.[r.index]?.since ?? v.manifest?.current.at;
  return !(since && v.review.rounds.some((x) => sameActor(x.author, v.me) && Date.parse(x.at) >= Date.parse(since)));
}

const myAnswer = (v: SummaryView, index: number) => (v.me.pid ? v.attention?.[index]?.answers.find((a) => a.pid === v.me.pid) : undefined);

const sentThreadOn = (v: SummaryView, index: number) =>
  threadsOn(v.threads, { type: "attention", index }).some((t) => !t.draft && !t.pos.missing && sameActor(t.author, v.me));

/** The rows split as the Summary shows them: decisions first, then risks. */
function rowsByKind(rows: AttentionRow[]): Record<ShownKind, AttentionRow[]> {
  return { decision: rows.filter((r) => r.kind === "decision"), risk: rows.filter((r) => r.kind === "risk") };
}

/**
 * Whether the viewer answered a decision or a risk: a thread of theirs sent on its current form, their own answer as an
 * agent reviewer, or, on a decision, a pick or a round sent since it took its current form (decisionPending). A draft
 * comment is not an answer until it is sent. Not answering is not a task left: a human who does not act agrees.
 */
function pointAnswered(v: SummaryView, r: Pick<AttentionRow, "index" | "kind">): boolean {
  if (r.kind === "decision") return !decisionPending(v, r);
  return sentThreadOn(v, r.index) || !!myAnswer(v, r.index);
}

/** What an entry says of the viewer's answer: their choice still a draft, or that they answered. */
function answeredPill(v: SummaryView, r: Pick<AttentionRow, "index" | "kind">): string {
  if (r.kind === "decision" && choiceDraft(v.threads, r.index, v.me)) return '<span class="pill k-warn" title="Your choice is saved and goes to the owner with your next round (the main button at the top)">picked, not sent yet</span>';
  return pointAnswered(v, r) ? '<span class="pill k-ok">answered</span>' : "";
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

const UNASKED_TEXT = "no answer (sent before answers were required)";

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
  /** With diagrams the components have their own tab, and their threads live there. */
  hasDiagrams: boolean;
  /** The folds the viewer opened on this page, by key (a point, a reviewer's round). */
  folds?: Record<string, boolean>;
  /** What the viewer typed in a decision's "Other…" and did not choose yet, by the point's index. */
  typed?: ReadonlyMap<number, string>;
  /** The component expanded in place in the Components block (ADR 0031). */
  expanded?: string | null;
}

/**
 * The For you block (ADR 0027): an index of every decision and risk, with no callout above it. Each point is answered
 * at its home: here when it cites no component, else in its component's expanded card (ADR 0031), where its entry
 * leads. Without a SummaryCtx or points, nothing.
 */
export function forYouHTML(v: SummaryView, rows: AttentionRow[], ctx?: SummaryCtx): string {
  const kinds = rowsByKind(rows);
  const points = [...kinds.decision, ...kinds.risk];
  if (!ctx || !v.manifest || !points.length) return "";
  const homes = pointHomes(v);
  const counts = [kinds.decision.length ? plural(kinds.decision.length, "decision") : "", kinds.risk.length ? plural(kinds.risk.length, "risk") : ""].filter(Boolean).join(" · ");
  // The reviewers' work on the risks, in one line: it is information for the human, not something they must do.
  const state = riskState(v);
  const line = state ? `<p class="mut sline srisks">${esc(riskStateText(state))}</p>` : "";
  const entries = points.map((r) => (homes.has(r.index) ? awayEntryHTML(ctx, r, homes.get(r.index)!) : hereEntryHTML(ctx, r)));
  return `<section class="card sfy" id="b-foryou"><div class="bh fyh"><h2><span class="term"${termAttrs("attention")}>Decisions and risks</span></h2><span class="mut">${counts}</span></div>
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
  // The whole card leads to the point; the "in Component →" button stays for the keyboard.
  return `<div class="apt att fyaway ${cls}" id="fy-attention-${r.index}" data-act="comp-point" data-id="${esc(home)}" data-i="${r.index}" title="Answer it in ${esc(name)}"><div class="ahead"><div class="atitle"><span class="attl">${md(pointTitle(r.text).title)}</span></div></div>
    <div class="ameta">${kindBadge(r)}<button class="lnk fyhome" data-act="comp-point" data-id="${esc(home)}" data-i="${r.index}" title="Answer it in the component">in ${esc(name)} →</button>${answeredPill(ctx.view, r)}${statePills(r).map(pillHTML).join("")}</div></div>`;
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
        <div class="ameta">${head}${statePills(r).map(pillHTML).join("")}</div>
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
function homePointHTML(ctx: SummaryCtx, r: AttentionRow): string {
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
  const rows = attentionRows(v);

  const subject = blockHTML("subject", [subjectHTML(ctx)]); // ADR 0024
  // A point that cites a component is answered in that component's card (ADR 0031): its entry here leads there.
  const forYouBlock = blockHTML("for-you", [forYouHTML(v, rows, ctx)]);
  // The media items are shown here, as proofs (ADR 0032).
  const verification = blockHTML("verification", [verificationHTML({ view: v, block: ctx.block, mediaUrl: ctx.mediaUrl, media: ctx.media, folds: ctx.folds })]);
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
