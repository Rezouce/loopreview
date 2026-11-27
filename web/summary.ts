import type { AttentionAnswer, AttentionLevel, AttentionPointView, ReviewView, Round, ThreadStatus, ThreadTarget } from "../src/core/model.ts";
import { ANSWER_LABEL } from "../src/core/attention.ts";
import { sameActor } from "../src/core/approval.ts";
import { ATTENTION_LABEL, componentOf } from "../src/core/manifest.ts";
import { isOwner, waitingFor } from "../src/core/turn.ts";
import { componentPaths, statusPill } from "./architecture.ts";
import { answersHTML } from "./answers.ts";
import { mediaCardHTML, refHTML, staleBanner } from "./overview.ts";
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
  level: AttentionLevel;
  text: string;
  refs: string[];
  threads: { id: number; status: ThreadStatus }[];
  answer: AttentionAnswer | null;
}

export function attentionRows(v: SummaryView): AttentionRow[] {
  return (v.manifest?.current.data.attention ?? []).map((a, index) => ({
    index,
    level: a.level,
    text: a.text,
    refs: a.refs ?? [],
    threads: threadsOn(v.threads, { type: "attention", index })
      .filter((t) => !t.draft)
      .map((t) => ({ id: t.id, status: t.status })),
    answer: attentionAnswer(v, index),
  }));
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
}

export function forYou(v: SummaryView, rows = attentionRows(v)): ForYouItem[] {
  const out: ForYouItem[] = [];
  if (v.review.state !== "open") return out;
  const s = v.summary;
  if (s.needsHuman) out.push({ text: "a human decision is needed", act: { tab: "history" } });
  const owner = isOwner(v.review, v.me);
  const waiting = waitingFor({ participants: v.review.participants, threads: v.threads }, v.me).sort((a, b) => a.id - b.id);
  if (!owner) {
    const att = rows.filter((r) => attentionPending(r.answer)).length;
    if (att) out.push({ text: `${plural(att, "attention point")} not verified` });
    const left = v.files.filter((f) => !f.viewed).length;
    if (left) out.push({ text: `${plural(left, "file")} not viewed`, act: { tab: "code" } });
  }
  if (waiting.length) {
    const ids = waiting.map((t) => `T${t.id}`).join(", ");
    out.push({ text: owner ? `${plural(waiting.length, "thread")} waiting for your answer (${ids})` : `${plural(waiting.length, "thread")} to verify (${ids})`, act: { jump: waiting[0]!.id } });
  }
  if (v.drafts) out.push({ text: `${plural(v.drafts, "draft")} not submitted yet` });
  return out;
}

// ---- Rendering ----

export interface SummaryCtx {
  view: SummaryView;
  block(target: ThreadTarget): string;
  missing(): string;
  mediaUrl(mediaId: string): string;
  anchor: VisitPoint | null;
  /** With diagrams the components have their own tab, and their threads live there. */
  hasDiagrams: boolean;
}

function threadPill(t: { id: number; status: ThreadStatus }) {
  return `<button class="pill ${STATUS_CLASS[t.status]}" data-act="jump" data-tid="${t.id}" title="Go to T${t.id}">T${t.id} · ${STATUS_LABEL[t.status].toLowerCase()}</button>`;
}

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
  const tone = closed ? "border" : s.needsHuman ? "warning" : items.length ? "info" : "success";
  const lead = closed
    ? "<b>The review is closed.</b>"
    : items.length
      ? `<b>For you:</b> ${items.map(itemHTML).join(", ")}.`
      : s.readyForPr
        ? `<b>Nothing left for you:</b> the review is <button class="lnk" data-act="tab" data-tab="history">ready for PR</button>.`
        : "<b>Nothing left for you</b> for now.";
  const sinceLine = since ? `<div class="mut fysince">Since your last visit (${ago(anchor!.at)}): ${esc(sinceText(since))}.</div>` : "";
  return `<div class="foryou" style="--kc:var(--${tone})"><div>${lead}</div>${sinceLine}</div>`;
}

function attentionHTML(ctx: SummaryCtx, rows: AttentionRow[]): string {
  if (!rows.length) return "";
  const mv = ctx.view.manifest!;
  return `<section class="card"><h2><span class="term"${termAttrs("attention")}>Attention points</span> <span class="c">${rows.length}</span></h2><div class="apts">${rows
    .map((r) => {
      const target = { type: "attention" as const, index: r.index };
      const refs = r.refs.map((x) => refHTML(x, mv, ctx.view.files, ctx.hasDiagrams)).join("");
      const answer = r.answer
        ? `<span class="pill ${ANSWER_CLASS[r.answer]}">${ANSWER_LABEL[r.answer]}</span>`
        : '<span class="pill k-none" title="No reviewer answered this point yet">no answer</span>';
      const state = r.threads.length ? r.threads.map(threadPill).join("") : '<span class="mut">no thread</span>';
      return `<div class="apt att lv-${r.level}" id="b-attention-${r.index}"><div class="srh"><span class="pill"${termAttrs(LEVEL_TERM[r.level])}>${ATTENTION_LABEL[r.level]}</span><span class="mut">${r.index + 1}</span>
        <span class="sp"></span><span class="sstate">${state}${answer}</span>${commentBtn(target)}</div>
        <div class="desc">${md(r.text)}</div>${refs ? `<div class="refs">${refs}</div>` : ""}${answersHTML(givenOnly(ctx.view.attention?.[r.index]), ctx.view.publication?.revision)}${ctx.block(target)}</div>`;
    })
    .join("")}</div></section>`;
}

// The row's pill already says "no answer": the list under the point only shows the answers given.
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

  const summary = m?.summary?.trim() ? md(m.summary) : "";
  const desc = r.description?.trim() ? md(r.description) : "";
  parts.push(`<section class="card blk" id="b-summary"><div class="bh"><h2>What changes</h2><span class="sp"></span>${summary ? commentBtn({ type: "summary" }) : ""}${commentBtn(
    REVIEW_TARGET,
    "Comment on the whole review",
  )}<button class="btn sm" data-act="edit-review" title="Edit the title and description">Edit</button></div>
    ${summary ? `<div class="desc">${summary}</div>` : ""}
    ${desc ? `<div class="desc sdesc">${summary ? '<span class="slab">Context</span>' : ""}${desc}</div>` : ""}
    ${!summary && !desc ? '<div class="desc mut">No description.</div>' : ""}
    ${mv ? "" : '<div class="desc mut sline">No manifest: the owner described no attention points or components (<code class="mono">lr publish</code> with a manifest, see the <code class="mono">loopreview-owner</code> skill).</div>'}
    ${ctx.block({ type: "summary" })}</section>`);
  parts.push(generalHTML(ctx));

  const att = attentionHTML(ctx, rows);
  const path = pathHTML(ctx, readingPath(v));
  parts.push(att ? `<div class="sgrid">${att}${path}</div>` : path);

  const media = m?.media ?? [];
  if (media.length) parts.push(mediaCardHTML(media, ctx.block, ctx.mediaUrl));
  if (ctx.hasDiagrams) {
    parts.push(`<p class="mut sline">Diagrams of the components are in the <button class="lnk" data-act="tab" data-tab="architecture">Architecture</button> tab.</p>`);
  }
  parts.push(ctx.missing());
  return `<div class="inner">${parts.join("")}</div>`;
}
