import type { Actor, AttentionPointView, CodeGroup, FileView, ManifestAttention, ManifestView, Review, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { DECISION_ANSWER_LABEL } from "../src/core/attention.ts";
import { viewerChoices } from "../src/core/choice.ts";
import { isOwner } from "../src/core/turn.ts";
import { ATTENTION_LABEL, componentOf, kindOf } from "../src/core/manifest.ts";
import { pointTitle } from "../src/core/lead.ts";
import { classifyRef } from "./overview.ts";
import { threadsOn } from "./targets.ts";
import { ICON_C, STATUS_CLASS, STATUS_LABEL } from "./ui.ts";
import { esc, md } from "./util.ts";

/** What an attention point's refs point to in the current diff: components and file paths. */
export interface PointRefs {
  components: string[];
  paths: string[];
}

export function pointRefs(point: ManifestAttention, mv: ManifestView, files: Pick<FileView, "path">[]): PointRefs {
  const components: string[] = [];
  const paths: string[] = [];
  for (const ref of point.refs ?? []) {
    const r = classifyRef(ref, mv, files);
    if (r.kind === "component" && !components.includes(r.id)) components.push(r.id);
    else if (r.kind === "file" && !paths.includes(r.path)) paths.push(r.path);
  }
  return { components, paths };
}

type Grouping = { codeGroups: CodeGroup[] | null };

/** Decisions and risks are recalled next to the code they cite; an owner's note (a retired kind, ADR 0023) is not. */
export const inCode = (a: ManifestAttention) => kindOf(a) !== "note";

/** The pills that open a point's block in the Code tab: "decision" (and its level), or the risk's level. */
function pointPills(a: ManifestAttention): string {
  const level = a.level ? `<span class="pill">${ATTENTION_LABEL[a.level]}</span>` : "";
  return kindOf(a) === "decision" ? `<span class="pill k-brand">decision</span>${level}` : level || `<span class="pill">${ATTENTION_LABEL.risk}</span>`;
}

/** A decision's line in the Code tab: the owner's choice, or that the human chooses. */
function choiceLine(a: ManifestAttention): string {
  if (kindOf(a) !== "decision") return "";
  const opts = a.options?.length ? ` <span class="mut">(options: ${a.options.map(esc).join(" · ")})</span>` : "";
  return a.choice
    ? `<div class="achoice">Owner's choice: <b>${esc(a.choice)}</b>${opts}</div>`
    : `<div class="achoice">No choice from the owner: you decide.${opts}</div>`;
}

function groupOf(view: Grouping, mv: ManifestView, path: string): string | null | undefined {
  if (view.codeGroups) return view.codeGroups.find((g) => g.files.includes(path))?.id;
  return componentOf(mv.current.data.components, path);
}

/**
 * The attention points to show at the top of each component section ("By component" view), by
 * group id (null for "Outside components"). A point goes to every component it references and to
 * the group of every file it references, once per group, in the manifest's order. An owner's note is
 * not recalled in the code: it is about the review, not about these lines.
 */
export function attentionByGroup(mv: ManifestView, view: Grouping, files: Pick<FileView, "path">[]): Map<string | null, number[]> {
  const out = new Map<string | null, number[]>();
  const add = (gid: string | null, i: number) => {
    const list = out.get(gid) ?? [];
    if (!list.includes(i)) list.push(i);
    out.set(gid, list);
  };
  const groups = new Set((view.codeGroups ?? []).map((g) => g.id));
  (mv.current.data.attention ?? []).forEach((a, i) => {
    if (!inCode(a)) return;
    const refs = pointRefs(a, mv, files);
    for (const c of refs.components) if (groups.has(c)) add(c, i);
    for (const p of refs.paths) {
      const gid = groupOf(view, mv, p);
      if (gid !== undefined && groups.has(gid)) add(gid, i);
    }
  });
  return out;
}

/**
 * The attention points to show above each file ("By file" view), by path. `order` is the list of
 * the paths shown, in their order. A point goes above every file it references; a component it
 * references without naming one of its files puts it above the first shown file of that component.
 * Notes are left out, as in the component view.
 */
export function attentionByFile(mv: ManifestView, view: Grouping, files: Pick<FileView, "path">[], order: string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const shown = new Set(order);
  const add = (path: string, i: number) => {
    if (!shown.has(path)) return;
    const list = out.get(path) ?? [];
    if (!list.includes(i)) list.push(i);
    out.set(path, list);
  };
  (mv.current.data.attention ?? []).forEach((a, i) => {
    if (!inCode(a)) return;
    const refs = pointRefs(a, mv, files);
    for (const p of refs.paths) add(p, i);
    for (const c of refs.components) {
      if (refs.paths.some((p) => shown.has(p) && groupOf(view, mv, p) === c)) continue;
      const first = order.find((p) => groupOf(view, mv, p) === c);
      if (first) add(first, i);
    }
  });
  return out;
}

/**
 * The decisions and risks that cite one line of a file ("path:42", or "path#Symbol" at the symbol's first line), by
 * path, then by line of the branch head: the Code tab shows them at that line, with their actions (ADR 0031).
 */
export function attentionAtLines(mv: ManifestView, files: Pick<FileView, "path">[]): Map<string, Map<number, number[]>> {
  const out = new Map<string, Map<number, number[]>>();
  (mv.current.data.attention ?? []).forEach((a, i) => {
    if (!inCode(a)) return;
    for (const ref of a.refs ?? []) {
      const r = classifyRef(ref, mv, files);
      if (r.kind !== "file" || !r.line) continue;
      const byLine = out.get(r.path) ?? new Map<number, number[]>();
      const list = byLine.get(r.line) ?? [];
      if (!list.includes(i)) list.push(i);
      byLine.set(r.line, list);
      out.set(r.path, byLine);
    }
  });
  return out;
}

const attentionTarget = (index: number): ThreadTarget => ({ type: "attention", index });

/** The threads on a point that still match its text (a moved or edited point leaves its threads "missing"). */
export const attentionThreads = (threads: ThreadView[], index: number) => threadsOn(threads, attentionTarget(index)).filter((t) => !t.pos.missing);

/** The label of a thread on a point: "resolved, T1", or "draft, T4" before it is sent. */
export function threadState(t: Pick<ThreadView, "id" | "status" | "draft">): { text: string; cls: string } {
  if (t.draft) return { text: `draft, T${t.id}`, cls: "k-warn" };
  return { text: `${STATUS_LABEL[t.status].toLowerCase()}, T${t.id}`, cls: STATUS_CLASS[t.status] };
}

/** The title of a point (ADR 0028), as the toggle of its fold when it has one. Shared by the Summary and the Code tab. */
export function pointTitleHTML(title: string, fold: { act: string; data: string; open: boolean; controls: string } | null): string {
  if (!fold) return `<div class="atitle"><span class="attl">${md(title)}</span></div>`;
  const label = fold.open ? "Show less" : "Show more";
  // The fold is in the page only while open: name it only then, so the attribute never points to nothing.
  const controls = fold.open ? ` aria-controls="${fold.controls}"` : "";
  return `<button class="atitle" data-act="${fold.act}" ${fold.data} aria-expanded="${fold.open}"${controls} title="${label}"><span class="achev" aria-hidden="true"></span><span class="attl">${md(title)}</span></button>`;
}

/** A point's Comment button: on a phone its label gives way to the icon alone, so the title line never wraps for it. */
export function pointCommentBtn(index: number, at?: string): string {
  const target = esc(JSON.stringify(attentionTarget(index)));
  const place = at ? ` data-at="${esc(at)}"` : "";
  return `<button class="btn sm cbtn acbtn" data-act="t-comment" data-target="${target}"${place} aria-label="Comment on point ${index + 1}">${ICON_C}<span class="cbl">Comment</span></button>`;
}

/** Files that appeared in the diff since the manifest and that no component covers. */
export function undescribedFiles(mv: ManifestView | null, view: Grouping): Set<string> {
  if (!mv || mv.behind <= 0) return new Set();
  return new Set((mv.newFiles ?? []).filter((p) => groupOf(view, mv, p) === null));
}

export interface AttentionUi {
  manifest: ManifestView;
  threads: ThreadView[];
  /** Points whose fold is open: the rest of their text under the title. */
  open: Set<number>;
  /** Identifies this place in the page, so a comment opened here is written here. */
  at: string;
  /** The composer to show under a point, if one is open at this place. */
  composer(index: number): string;
}

/** The attention points shown above a component or a file of the Code tab. */
export function attentionHTML(indexes: number[], ui: AttentionUi): string {
  const att = ui.manifest.current.data.attention ?? [];
  const items = indexes.flatMap((i) => {
    const a = att[i];
    if (!a) return [];
    const { title, rest } = pointTitle(a.text);
    const open = ui.open.has(i);
    const id = `acf-${ui.at.replace(/[^\w-]/g, "_")}-${i}`;
    const head = pointTitleHTML(title, rest ? { act: "att-more", data: `data-i="${i}"`, open, controls: id } : null);
    const cls = kindOf(a) === "decision" ? "kd-decision" : `lv-${a.level ?? "risk"}`;
    const states = attentionThreads(ui.threads, i)
      .map((t) => {
        const s = threadState(t);
        return `<button class="pill ${s.cls}" data-act="jump" data-tid="${t.id}" title="Open the thread">${esc(s.text)}</button>`;
      })
      .join("");
    return [
      `<div class="att acode ${cls}" data-att="${i}"><div class="ahead">${head}${pointCommentBtn(i, ui.at)}</div>
        <div class="ameta">${pointPills(a)}${states}</div>
        ${choiceLine(a)}${rest && open ? `<div class="afold" id="${id}"><div class="desc">${md(rest)}</div></div>` : ""}${ui.composer(i)}</div>`,
    ];
  });
  return items.length ? `<div class="catt" data-at="${esc(ui.at)}">${items.join("")}</div>` : "";
}

// ---- A decision answered at its home ----

/** A decision's options as shown, the owner's choice marked; a choice outside the options (or with none) comes last. */
export function decisionOptions(r: { options: string[]; choice: string | null }): { text: string; chosen: boolean }[] {
  const out = r.options.map((o) => ({ text: o, chosen: o === r.choice }));
  if (r.choice && !r.options.includes(r.choice)) out.push({ text: r.choice, chosen: true });
  return out;
}

export interface PickState {
  /** The viewer's pick not sent yet, from their choice draft. */
  draft: string | null;
  /** The pick the viewer last sent; null when they kept the owner's choice. */
  sent: string | null;
  /** What the viewer typed in "Other…" and did not choose yet: it survives a redraw of the page. */
  typed?: string;
  /** The reviewers who said they agree with the owner's choice ("verified" on a decision). */
  agreed: string[];
  /** Only a human picks, on an open review: the owner made the choice, and agents answer through lr. */
  editable: boolean;
}

type PickView = { me: Actor; threads: ThreadView[]; review: Pick<Review, "participants" | "state">; attention?: AttentionPointView[] };

export function pickState(v: PickView, index: number, typed?: string): PickState {
  const human = !v.me.agent && !isOwner(v.review, v.me);
  const c = viewerChoices(v.threads, index, v.me);
  return {
    draft: c.draft?.text ?? null,
    sent: c.sent?.text ?? null,
    ...(typed !== undefined ? { typed } : {}),
    agreed: (v.attention?.[index]?.answers ?? []).filter((a) => a.answer === "verified").map((a) => a.name),
    editable: human && v.review.state === "open",
  };
}

/**
 * A decision's options as clickable choices: the viewer's pick selected (their draft, else the pick they sent, else the
 * owner's choice), then "Other…", a free text. Picking writes or removes the viewer's choice draft (src/core/choice.ts).
 */
export function choicePickerHTML(r: { options: string[]; choice: string | null }, index: number, s: PickState): string {
  const opts = decisionOptions(r);
  const picked = s.draft ?? s.sent ?? r.choice;
  const other = picked !== null && picked !== r.choice && !opts.some((o) => o.text === picked);
  const dis = s.editable ? "" : " disabled";
  const agreed = s.agreed.length
    ? ` · ${s.agreed.map((n) => `<span class="av s dav" title="${esc(n)}: ${DECISION_ANSWER_LABEL.verified}">${esc([...n][0] ?? "?")}</span>`).join("")}`
    : "";
  const items = opts.map((o, k) => {
    const sel = !other && o.text === picked;
    const tag = o.chosen ? `<span class="dtag">owner's choice${agreed}</span>` : "";
    return `<button class="dopt2${sel ? " sel" : ""}" role="radio" aria-checked="${sel}" data-act="att-pick" data-i="${index}" data-o="${k}"${dis}><span class="ddot" aria-hidden="true"></span><span class="dtext">${esc(o.text)}</span>${tag}</button>`;
  });
  const none = r.choice ? "" : '<div class="dnone mut">No choice from the owner: you decide.</div>';
  // Clicking the row (its radio included) picks what is typed, or puts the cursor in the field; Enter or leaving the
  // field picks it too.
  const otherRow = `<div class="dopt2 dother${other ? " sel" : ""}"${s.editable ? ` data-act="att-other" data-i="${index}"` : ""} role="radio" aria-checked="${other}"><span class="ddot" aria-hidden="true"></span><input class="ta dother-in" data-i="${index}" value="${esc(s.typed ?? (other ? picked : ""))}" placeholder="Other…  write your own answer" aria-label="Other answer"${dis}></div>`;
  const hint =
    s.draft !== null
      ? '<div class="dnone mut">Your choice is saved: it goes to the owner with your next round.</div>'
      : s.sent !== null
        ? '<div class="dnone mut">You sent this choice to the owner.</div>'
        : "";
  return `${none}<div class="dpick" role="radiogroup" aria-label="Your choice">${items.join("")}${otherRow}</div>${hint}`;
}

/**
 * The text typed in each decision's "Other…", for the points still at the index it was typed for: a new manifest
 * that puts another point at that index does not inherit it.
 */
export function typedOther(typed: ReadonlyMap<number, { point: string; value: string }>, attention: Pick<ManifestAttention, "text">[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const [i, x] of typed) if (attention[i]?.text === x.point) out.set(i, x.value);
  return out;
}

/** What the page says once a pick is saved: a draft written, or back to the pick in force (sent, else the owner's). */
export const pickToast = (op: "create" | "edit" | "delete", sent: boolean) =>
  op !== "delete" ? "Choice saved: it goes to the owner with your next round" : sent ? "Back to the choice you sent" : "Back to the owner's choice";
