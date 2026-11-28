import type { AttentionKind, AttentionLevel, CodeGroup, FileView, ManifestAttention, ManifestComponent, ReviewView, ThreadTarget } from "../src/core/model.ts";
import { ATTENTION_LABEL, componentOf, componentSentence, keyFiles, kindOf } from "../src/core/manifest.ts";
import { pointTitle } from "../src/core/lead.ts";
import { componentPaths, statusPill } from "./architecture.ts";
import { inCode, pointRefs } from "./attention.ts";
import { ICON_C } from "./ui.ts";
import { esc, md, plural } from "./util.ts";

// The components block of the Summary, zoomed in three levels (ADR 0031): one card per component (level 1), one
// card expanded in place with its changes, its points and its files (level 2), and a file opened in the Code tab
// from its "diff →" (level 3). Everything here is pure.

export type ComponentsView = Pick<ReviewView, "files" | "manifest" | "codeGroups" | "threads">;

function groupOf(view: Pick<ComponentsView, "codeGroups" | "manifest">, path: string): string | null | undefined {
  if (view.codeGroups) return view.codeGroups.find((g: CodeGroup) => g.files.includes(path))?.id;
  return componentOf(view.manifest?.current.data.components, path);
}

/**
 * The component a decision or a risk lives in: the first component its refs cite, directly or through one of its
 * files, in the order of the refs. Null for a point that cites no component (it stays in the Summary's own cards),
 * and for an owner's note, which is about the review and never about a component.
 */
export function pointHome(point: ManifestAttention, view: Pick<ComponentsView, "files" | "manifest" | "codeGroups">): string | null {
  const mv = view.manifest;
  if (!mv || !inCode(point)) return null;
  const known = new Set((mv.current.data.components ?? []).map((c) => c.id));
  const refs = pointRefs(point, mv, view.files);
  for (const ref of point.refs ?? []) {
    if (refs.components.includes(ref) && known.has(ref)) return ref;
    const path = refs.paths.find((p) => ref === p || ref.startsWith(`${p}#`) || ref.startsWith(`${p}:`));
    const gid = path ? groupOf(view, path) : null;
    if (gid && known.has(gid)) return gid;
  }
  return null;
}

/** The home of every decision and risk that has one, by the point's index in the manifest. */
export function pointHomes(view: Pick<ComponentsView, "files" | "manifest" | "codeGroups">): Map<number, string> {
  const out = new Map<number, string>();
  (view.manifest?.current.data.attention ?? []).forEach((a, i) => {
    const home = pointHome(a, view);
    if (home) out.set(i, home);
  });
  return out;
}

export interface CardPoint {
  index: number;
  kind: AttentionKind;
  level: AttentionLevel | null;
  title: string;
}

export interface ComponentCard {
  id: string;
  name: string;
  status: ManifestComponent["status"];
  sentence: string;
  changes: string[];
  supporting: boolean;
  /** One of its files changed since the manifest was sent. */
  changed: boolean;
  paths: string[];
  points: CardPoint[];
}

export interface ComponentCards {
  main: ComponentCard[];
  supporting: ComponentCard[];
  /** The files of the diff no component covers. */
  outside: string[];
}

export function componentCards(view: ComponentsView): ComponentCards {
  const mv = view.manifest;
  const comps = mv?.current.data.components ?? [];
  const att = mv?.current.data.attention ?? [];
  const homes = pointHomes(view);
  const cards = comps.map(
    (c): ComponentCard => ({
      id: c.id,
      name: c.name,
      status: c.status,
      sentence: componentSentence(c),
      changes: c.changes ?? [],
      supporting: !!c.supporting,
      changed: !!mv?.changedComponents.includes(c.id),
      paths: componentPaths(view, c.id),
      points: [...homes]
        .filter(([, home]) => home === c.id)
        .map(([index]) => ({ index, kind: kindOf(att[index]!), level: att[index]!.level ?? null, title: pointTitle(att[index]!.text).title })),
    }),
  );
  const outside = !comps.length
    ? []
    : view.codeGroups
      ? (view.codeGroups.find((g) => g.id === null)?.files ?? [])
      : view.files.filter((f) => componentOf(comps, f.path) === null).map((f) => f.path);
  return { main: cards.filter((c) => !c.supporting), supporting: cards.filter((c) => c.supporting), outside };
}

export interface FileLine {
  path: string;
  /** What changed in it, for a key file. */
  note: string | null;
  additions: number;
  deletions: number;
  viewed: boolean;
  /** The decisions and risks that cite the file. */
  points: { decision: number; risk: number };
}

/**
 * A component's files as its expanded card lists them: the key files (those with a note) in the manifest's order,
 * then the follow-on edits in diff order. A component with no key file, from a manifest written before notes, has
 * only follow-on edits.
 */
export function componentFileLines(view: ComponentsView, id: string): { key: FileLine[]; followOn: FileLine[] } {
  const mv = view.manifest;
  const c = mv?.current.data.components?.find((x) => x.id === id);
  if (!mv || !c) return { key: [], followOn: [] };
  const paths = componentPaths(view, id);
  const byPath = new Map(view.files.map((f) => [f.path, f]));
  const notes = keyFiles(c);
  const att = mv.current.data.attention ?? [];
  const line = (path: string): FileLine => {
    const f = byPath.get(path) as FileView | undefined;
    const points = { decision: 0, risk: 0 };
    for (const a of att) {
      if (!inCode(a) || !pointRefs(a, mv, view.files).paths.includes(path)) continue;
      if (kindOf(a) === "decision") points.decision++;
      else points.risk++;
    }
    return { path, note: notes.get(path) ?? null, additions: f?.additions ?? 0, deletions: f?.deletions ?? 0, viewed: !!f?.viewed, points };
  };
  const shown = new Set(paths);
  const key = [...notes.keys()].filter((p) => shown.has(p)).map(line);
  const followOn = paths.filter((p) => !notes.has(p)).map(line);
  return { key, followOn };
}

/** The key of a component's "follow-on edits" fold, in the page's folds. */
export const followOnKey = (id: string) => `cfo-${id}`;

const kindBadge = (p: Pick<CardPoint, "kind" | "level">) =>
  p.kind === "decision"
    ? `<span class="ck-k dec">decision</span>`
    : `<span class="ck-k risk lv-${p.level ?? "risk"}">${ATTENTION_LABEL[p.level ?? "risk"]}</span>`;

function marker(p: FileLine["points"]): string {
  const bits = [p.decision ? plural(p.decision, "decision") : "", p.risk ? plural(p.risk, "risk") : ""].filter(Boolean);
  return bits.length ? `<span class="cfm" title="Points that cite this file">● ${bits.join(", ")}</span>` : "<span></span>";
}

function fileLineHTML(id: string, f: FileLine): string {
  const name = f.path.split("/").pop()!;
  const dir = f.path.slice(0, f.path.length - name.length);
  return `<div class="cf"><span class="cfp" title="${esc(f.path)}"><span class="mut">${esc(dir)}</span>${esc(name)}</span>
    <span class="cfn">${f.note ? esc(f.note) : ""}</span><span class="cfs">+${f.additions} −${f.deletions}</span>${marker(f.points)}
    <span class="cfv" title="${f.viewed ? "Viewed" : ""}">${f.viewed ? "✓" : ""}</span>
    <button class="lnk cfd" data-act="comp-diff" data-id="${esc(id)}" data-path="${esc(f.path)}" title="Open the diff of ${esc(f.path)}">diff →</button></div>`;
}

export interface ComponentsCtx {
  view: ComponentsView;
  /** The component expanded in place, if any. */
  expanded: string | null;
  folds?: Record<string, boolean>;
  /** A point at its home, with its actions (rendered by the Summary). */
  point(index: number): string;
  /** The threads on a component, when they live in the Summary (no diagrams). */
  block(target: ThreadTarget): string;
  hasDiagrams: boolean;
}

function cardHTML(ctx: ComponentsCtx, c: ComponentCard): string {
  const files = c.paths.length ? plural(c.paths.length, "file") : "no diff file";
  const changed = c.changed ? '<span class="pill k-warn" title="One of its files changed since the manifest was sent">changed since</span>' : "";
  if (ctx.expanded !== c.id) {
    const pts = c.points.length
      ? `<ul class="cpts">${c.points
          .map((p) => `<li>${kindBadge(p)}<button class="lnk cpt" data-act="comp-point" data-id="${esc(c.id)}" data-i="${p.index}">${md(p.title)}</button></li>`)
          .join("")}</ul>`
      : "";
    return `<div class="ccard" id="comp-${esc(c.id)}" data-act="comp-open" data-id="${esc(c.id)}" role="button" tabindex="0" aria-expanded="false" title="Show its changes and files">
      <div class="cct"><b>${esc(c.name)}</b>${changed}<span class="cn">${files}</span></div>
      ${c.sentence ? `<p class="cse">${md(c.sentence)}</p>` : ""}${pts}</div>`;
  }
  const target = { type: "component" as const, id: c.id };
  const comment = ctx.hasDiagrams
    ? ""
    : `<button class="ib" data-act="t-comment" data-target="${esc(JSON.stringify(target))}" title="Comment on ${esc(c.name)}" aria-label="Comment on ${esc(c.name)}">${ICON_C}</button>`;
  const { key, followOn } = componentFileLines(ctx.view, c.id);
  let rows = "";
  if (!key.length) rows = followOn.map((f) => fileLineHTML(c.id, f)).join("");
  else {
    rows = key.map((f) => fileLineHTML(c.id, f)).join("");
    if (followOn.length) {
      const fk = followOnKey(c.id);
      const open = !!ctx.folds?.[fk];
      rows += `<button class="cmore" data-act="fold" data-key="${esc(fk)}" aria-expanded="${open}">+ ${plural(followOn.length, "follow-on edit")} ${open ? "▴" : "▾"}</button>`;
      if (open) rows += followOn.map((f) => fileLineHTML(c.id, f)).join("");
    }
  }
  const points = c.points.map((p) => ctx.point(p.index)).join("");
  return `<div class="ccard open" id="comp-${esc(c.id)}">
    <div class="cct"><b>${esc(c.name)}</b>${statusPill(c.status)}${changed}<span class="cn">${files}</span>${comment}
      <button class="lnk ctog" data-act="comp-close" data-id="${esc(c.id)}" aria-expanded="true">▴ Collapse</button></div>
    ${c.sentence ? `<p class="cse">${md(c.sentence)}</p>` : ""}
    ${c.changes.length ? `<ul class="cchg">${c.changes.map((x) => `<li>${md(x)}</li>`).join("")}</ul>` : ""}
    ${ctx.hasDiagrams ? "" : ctx.block(target)}
    ${points ? `<div class="csec">For you</div><div class="apts">${points}</div>` : ""}
    <div class="csec">Files</div>${rows ? `<div class="cfiles">${rows}</div>` : '<p class="mut sline">No file of the diff matches this component.</p>'}</div>`;
}

export function componentsHTML(ctx: ComponentsCtx): string {
  const v = ctx.view;
  const total = `<span class="mut">${plural(v.files.length, "file")}</span>`;
  const head = `<div class="bh"><h2>Components</h2>${total}</div>`;
  const { main, supporting, outside } = componentCards(v);
  if (!main.length && !supporting.length) {
    const body = v.files.length
      ? `<p class="mut sline">No components described: read the files in diff order.</p><div class="cacts"><button class="btn sm" data-act="tab" data-tab="code">Read the code</button></div>`
      : '<p class="mut sline">The branch changes no file.</p>';
    return `<section class="card scomps" id="b-components">${head}${body}</section>`;
  }
  const grid = (cards: ComponentCard[]) => `<div class="cgrid">${cards.map((c) => cardHTML(ctx, c)).join("")}</div>`;
  const parts = [head];
  if (main.length) parts.push(grid(main));
  if (supporting.length) parts.push(`<div class="csep">Supporting</div>`, grid(supporting));
  if (outside.length) {
    parts.push(`<p class="mut sline cout"><button class="lnk" data-act="read-code" data-id="">${plural(outside.length, "file")} outside components</button>: configuration, deletions, tests outside the declared ones.</p>`);
  }
  if (ctx.hasDiagrams) parts.push(`<p class="mut sline">Diagrams of the components are in the <button class="lnk" data-act="tab" data-tab="architecture">Architecture</button> tab.</p>`);
  return `<section class="card scomps" id="b-components">${parts.join("")}</section>`;
}
