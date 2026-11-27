import type { CodeGroup, FileView, ManifestAttention, ManifestView, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { ATTENTION_LABEL, componentOf, kindOf } from "../src/core/manifest.ts";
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

/** Decisions and risks are recalled next to the code they cite; an owner's note is not. */
export const inCode = (a: ManifestAttention) => kindOf(a) !== "note";

/** The pills that open a point's block in the Code tab: "decision" (and its level), or the risk's level. */
export function pointPills(a: ManifestAttention): string {
  const level = a.level ? `<span class="pill">${ATTENTION_LABEL[a.level]}</span>` : "";
  return kindOf(a) === "decision" ? `<span class="pill k-brand">decision</span>${level}` : level || `<span class="pill">${ATTENTION_LABEL.risk}</span>`;
}

/** A decision's line in the Code tab: the owner's choice, or that the human chooses. */
export function choiceLine(a: ManifestAttention): string {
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

export const attentionTarget = (index: number): ThreadTarget => ({ type: "attention", index });

/** The threads on a point that still match its text (a moved or edited point leaves its threads "missing"). */
export const attentionThreads = (threads: ThreadView[], index: number) => threadsOn(threads, attentionTarget(index)).filter((t) => !t.pos.missing);


/** The label of a thread on a point: "resolved, T1", or "draft, T4" before it is sent. */
export function threadState(t: Pick<ThreadView, "id" | "status" | "draft">): { text: string; cls: string } {
  if (t.draft) return { text: `draft, T${t.id}`, cls: "k-warn" };
  return { text: `${STATUS_LABEL[t.status].toLowerCase()}, T${t.id}`, cls: STATUS_CLASS[t.status] };
}

/** Whether a point's text is long enough to be clamped, with a way to expand it. */
export const isLongText = (text: string) => text.trim().length > 180 || text.trim().split("\n").length > 2;

/** "Step 2 of 5": where a component sits in the manifest's reading order. */
export function stepLabel(mv: ManifestView, id: string): string | null {
  const comps = mv.current.data.components ?? [];
  const k = comps.findIndex((c) => c.id === id);
  return k < 0 ? null : `Step ${k + 1} of ${comps.length}`;
}

/** Files that appeared in the diff since the manifest and that no component covers. */
export function undescribedFiles(mv: ManifestView | null, view: Grouping): Set<string> {
  if (!mv || mv.behind <= 0) return new Set();
  return new Set((mv.newFiles ?? []).filter((p) => groupOf(view, mv, p) === null));
}

export interface AttentionUi {
  manifest: ManifestView;
  threads: ThreadView[];
  /** Points whose text is shown in full. */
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
    const target = attentionTarget(i);
    const long = isLongText(a.text);
    const open = ui.open.has(i);
    const states = attentionThreads(ui.threads, i)
      .map((t) => {
        const s = threadState(t);
        return `<button class="pill ${s.cls}" data-act="jump" data-tid="${t.id}" title="Open the thread">${esc(s.text)}</button>`;
      })
      .join("");
    return [
      `<div class="att acode ${kindOf(a) === "decision" ? "kd-decision" : `lv-${a.level ?? "risk"}`}" data-att="${i}"><div class="ahd">${pointPills(a)}<span class="mut" title="Attention point ${i + 1} of the manifest">${i + 1}</span>${states}
        <span class="sp"></span><button class="btn sm cbtn" data-act="t-comment" data-target="${esc(JSON.stringify(target))}" data-at="${esc(ui.at)}">${ICON_C} Comment</button></div>
        <div class="desc${long && !open ? " clamp" : ""}">${md(a.text)}</div>${choiceLine(a)}${long ? `<button class="lnk amore" data-act="att-more" data-i="${i}" aria-expanded="${open}">${open ? "Show less" : "Show more"}</button>` : ""}${ui.composer(i)}</div>`,
    ];
  });
  return items.length ? `<div class="catt" data-at="${esc(ui.at)}">${items.join("")}</div>` : "";
}
