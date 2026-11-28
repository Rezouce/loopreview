import { evidenceCount, isUnproven, kindOf, owesEvidence } from "../src/core/diagrams.ts";
import type { DiagramEvidence, DiagramKind, DiagramNode, FileView, Manifest, ManifestComponent, ManifestDiagram, ReviewView, ThreadView } from "../src/core/model.ts";
import { componentOf, componentSentence, filePattern } from "../src/core/manifest.ts";
import { groupPaths } from "./code.ts";
import { diagramSVG, DIAGRAM_MODES, layoutDiagram, layoutInput, nodeShape, nodeTypeText, STATUS_TEXT, type DiagramLayout, type DiagramMode } from "./diagram.ts";
import { staleBanner } from "./overview.ts";
import { commentBtn, unresolvedOn, type BlockCtx } from "./targets.ts";
import { esc, md, plural } from "./util.ts";

export type ArchSel = { type: "node"; diagram: string; id: string } | { type: "component"; id: string };

export interface ArchState {
  mode: DiagramMode;
  zoom: Map<string, number>;
  sel: ArchSel | null;
}

export function componentFiles(components: ManifestComponent[] | undefined, files: FileView[], id: string): FileView[] {
  return files.filter((f) => componentOf(components, f.path) === id);
}

export function componentPaths(view: Pick<ReviewView, "codeGroups" | "files" | "manifest">, id: string): string[] {
  if (view.codeGroups) return groupPaths(view.codeGroups, id);
  return componentFiles(view.manifest?.current.data.components, view.files, id).map((f) => f.path);
}

const layouts = new WeakMap<Manifest, Map<string, DiagramLayout>>();
export function diagramLayout(m: Manifest, _version: number, diagramId: string, mode: DiagramMode): DiagramLayout | null {
  const d = m.diagrams?.find((x) => x.id === diagramId);
  if (!d) return null;
  let byKey = layouts.get(m);
  if (!byKey) layouts.set(m, (byKey = new Map()));
  const key = `${diagramId}\u0000${mode}`;
  let L = byKey.get(key);
  if (!L) {
    L = layoutDiagram(layoutInput(d, mode, m));
    byKey.set(key, L);
  }
  return L;
}

export function nodeBadge(threads: ThreadView[], diagram: string, n: DiagramNode): number {
  return unresolvedOn(threads, { type: "node", diagram, id: n.id }) + (n.component ? unresolvedOn(threads, { type: "component", id: n.component }) : 0);
}

export const dgBoxKey = (diagramId: string, mode: DiagramMode) => `${diagramId}@${mode}`;

export const statusPill = (s: keyof typeof STATUS_TEXT) => `<span class="pill st-${s}">${STATUS_TEXT[s]}</span>`;

/** The diagram's evidence in its header (ADR 0033): how many changed parts nothing proves. */
export function evidenceChip(m: Manifest, d: ManifestDiagram): string {
  if (!owesEvidence(m)) return "";
  const { changed, unproven } = evidenceCount(m, d);
  if (!changed) return "";
  if (!unproven) return `<span class="pill k-ok" title="Every part this branch adds or changes lists a proof or a test">all changes proven</span>`;
  return `<span class="pill k-warn" title="Parts this branch adds or changes with no proof or test: they carry a ! in the diagram">${unproven} of ${changed} changes unproven</span>`;
}

const LEGEND: Record<DiagramKind, { label: string; shape: Pick<DiagramNode, "type" | "initial" | "final">; used: (n: DiagramNode) => boolean }[]> = {
  data: [],
  flow: [
    { label: "decision", shape: { type: "decision" }, used: (n) => n.type === "decision" },
    { label: "external system", shape: { type: "external" }, used: (n) => n.type === "external" },
    { label: "a person acts", shape: { type: "human" }, used: (n) => n.type === "human" },
  ],
  states: [
    { label: "initial state", shape: { initial: true }, used: (n) => !!n.initial },
    { label: "final state", shape: { final: true }, used: (n) => !!n.final },
  ],
};

/** The shapes a diagram uses beyond the plain box, each drawn small with what it means. */
export function kindLegend(m: Manifest, d: ManifestDiagram): string {
  const kind = kindOf(d);
  const items = LEGEND[kind].filter((x) => d.nodes.some(x.used)).map((x) => {
    const pad = x.shape.initial ? 30 : 1;
    return `<span class="lgs"><svg viewBox="${-pad} -1 ${34 + pad} 18" width="${34 + pad}" height="18" aria-hidden="true">${nodeShape(kind, x.shape, 32, 16)}</svg>${x.label}</span>`;
  });
  if (kind === "flow" && d.edges?.some((e) => e.type === "back")) items.push(`<span class="lgs"><svg width="30" height="10" aria-hidden="true"><path class="lgback" d="M1 5H29"/></svg>goes back</span>`);
  if (owesEvidence(m) && [...d.nodes, ...(d.edges ?? [])].some((p) => isUnproven(m, p))) items.push(`<span class="lgs"><span class="unpi">!</span>no proof or test</span>`);
  return items.length ? `<div class="dleg kleg">${items.join("")}</div>` : "";
}

export function architectureHTML(ctx: BlockCtx, st: ArchState): string {
  const mv = ctx.manifest;
  const m = mv.current.data;
  const threads = ctx.view.threads;
  const parts: string[] = [staleBanner(mv)];
  const diagrams = m.diagrams ?? [];
  const components = m.components ?? [];
  if (!diagrams.length && !components.length) {
    parts.push(`<div class="empty"><h3>No architecture described</h3>The owner's description has no components or diagrams.</div>`);
  }
  if (diagrams.length) {
    parts.push(`<div class="bh"><h2 class="sec">Diagrams</h2><span class="sp"></span><div class="seg" role="group" aria-label="Display mode">${DIAGRAM_MODES.map(
      ([k, l]) => `<button data-act="arch-mode" data-mode="${k}" class="${st.mode === k ? "on" : ""}">${l}</button>`,
    ).join("")}</div></div>`);
    diagrams.forEach((d, i) => {
      const zoom = st.zoom.get(d.id) ?? null;
      const sel = st.sel?.type === "node" && st.sel.diagram === d.id ? { node: st.sel.id } : st.sel?.type === "component" ? { component: st.sel.id } : {};
      const box = (mode: DiagramMode, empty: string) => {
        const L = diagramLayout(m, mv.current.n, d.id, mode)!;
        const svg = L.nodes.length
          ? diagramSVG(L, { uid: `dg${i}-${mode}`, diagramId: d.id, mode, badge: (n) => nodeBadge(threads, d.id, n), selected: sel, zoom: zoom === null ? null : Math.round(zoom * L.width) })
          : `<div class="pempty">${empty}</div>`;
        return `<div class="dgbox" data-dgbox="${esc(dgBoxKey(d.id, mode))}">${svg}</div>`;
      };
      // A flow and states read left to right: side by side, each half would shrink them to illegible, so they stack.
      const body = st.mode === "changes"
        ? `<div class="dgpair${kindOf(d) === "data" ? "" : " stack"}">${(["before", "after"] as const)
            .map((mode) => `<div class="dgside"><div class="mlab">${mode === "before" ? "Before" : "After"}</div>${box(mode, mode === "before" ? "Nothing before this change." : "Nothing left after this change.")}</div>`)
            .join("")}</div>`
        : box(st.mode, "Nothing to show in this mode.");
      const target = { type: "diagram" as const, id: d.id };
      parts.push(`<section class="card dgc" id="b-diagram-${esc(d.id)}"><div class="bh"><h3>${esc(d.title)}</h3>${evidenceChip(m, d)}<span class="sp"></span>${commentBtn(target)}
        <span class="zoom"><button class="ib" data-act="zoom" data-dg="${esc(d.id)}" data-z="out" title="Zoom out" aria-label="Zoom out">−</button><button class="ib" data-act="zoom" data-dg="${esc(d.id)}" data-z="in" title="Zoom in" aria-label="Zoom in">+</button><button class="ib${zoom === null ? " on" : ""}" data-act="zoom" data-dg="${esc(d.id)}" data-z="fit" title="Fit to width">Fit</button></span></div>
        ${d.description ? `<div class="desc">${md(d.description)}</div>` : ""}
        ${ctx.block(target)}
        ${body}${kindLegend(m, d)}</section>`);
    });
    parts.push(`<div class="dleg">${(["added", "modified", "removed", "unchanged"] as const).map((s) => `<span class="lg s-${s}"><i></i>${STATUS_TEXT[s]}</span>`).join("")}
      <span class="mut">· click a node for details and comments</span></div>`);
  }
  if (components.length) {
    parts.push(`<section class="card"><h2>Components <span class="c">${components.length}</span></h2><div class="comps">${components
      .map((c, i) => {
        const n = componentPaths(ctx.view, c.id).length;
        const open = unresolvedOn(threads, { type: "component", id: c.id });
        const on = st.sel?.type === "component" && st.sel.id === c.id;
        return `<div class="comp${on ? " on" : ""}" id="comp-${esc(c.id)}" data-act="comp" data-id="${esc(c.id)}" role="button" tabindex="0" aria-pressed="${on}"><div class="ch"><span class="mut">${i + 1}</span><span class="cname">${esc(c.name)}</span>
          ${statusPill(c.status)}${mv.changedComponents.includes(c.id) ? '<span class="pill k-warn" title="One of its files changed since the owner described it">changed since the description</span>' : ""}
          <span class="sp"></span><span class="mut">${plural(n, "file")}${open ? ` · ${plural(open, "thread")}` : ""}</span></div>
          ${componentSentence(c) ? `<div class="desc">${md(componentSentence(c))}</div>` : ""}</div>`;
      })
      .join("")}</div></section>`);
  }
  parts.push(ctx.missing("architecture"));
  return `<div class="inner">${parts.join("")}</div>`;
}

function componentHTML(ctx: BlockCtx, c: ManifestComponent) {
  const mv = ctx.manifest;
  const m = mv.current.data;
  const files = componentPaths(ctx.view, c.id);
  const deps = (c.dependsOn ?? []).map((x) => {
    const dep = m.components?.find((y) => y.id === x);
    return dep ? `<button class="ref rc" data-act="comp" data-id="${esc(dep.id)}">◇ ${esc(dep.name)}</button>` : `<code class="ref">${esc(x)}</code>`;
  });
  const nodes = (m.diagrams ?? []).flatMap((d) => d.nodes.filter((n) => n.component === c.id).map((n) => ({ d, n })));
  return `<div class="pcomp"><div class="ch"><b>${esc(c.name)}</b>${statusPill(c.status)}${mv.changedComponents.includes(c.id) ? '<span class="pill k-warn">changed since the description</span>' : ""}</div>
    ${componentSentence(c) ? `<div class="desc">${md(componentSentence(c))}</div>` : ""}
    ${c.changes?.length ? `<ul class="cchg">${c.changes.map((x) => `<li>${md(x)}</li>`).join("")}</ul>` : ""}
    ${c.files?.length ? `<div class="kv"><span class="k">Patterns</span><span>${c.files.map((f) => `<code class="ref">${esc(filePattern(f))}</code>`).join("")}</span></div>` : ""}
    ${deps.length ? `<div class="kv"><span class="k">Depends on</span><span>${deps.join("")}</span></div>` : ""}
    ${nodes.length ? `<div class="kv"><span class="k">Nodes</span><span>${nodes.map(({ d, n }) => `<button class="ref" data-act="node" data-dg="${esc(d.id)}" data-node="${esc(n.id)}" title="${esc(d.title)}">${esc(n.label ?? n.id)}</button>`).join("")}</span></div>` : ""}
    <div class="kv"><span class="k">Diff files</span><span>${files.length ? files.map((f) => `<button class="ref rf" data-act="ref-file" data-path="${esc(f)}">${esc(f)}</button>`).join("") : '<span class="mut">none</span>'}</span></div></div>`;
}

export function archPanelHTML(ctx: BlockCtx, sel: ArchSel): string {
  const m = ctx.manifest.current.data;
  let title = "";
  let body = "";
  if (sel.type === "node") {
    const d = m.diagrams?.find((x) => x.id === sel.diagram);
    const n = d?.nodes.find((x) => x.id === sel.id);
    if (!d || !n) return "";
    const c = n.component ? m.components?.find((x) => x.id === n.component) : undefined;
    const target = { type: "node" as const, diagram: d.id, id: n.id };
    const what = nodeTypeText(kindOf(d), n);
    title = `<b>${esc(n.label ?? n.id)}</b>${statusPill(n.status)}`;
    body = `<div class="psec"><div class="mut" style="font-size:11.5px">Diagram "${esc(d.title)}"${what ? ` · ${esc(what)}` : ""}</div>${n.note ? `<div class="desc">${esc(n.note)}</div>` : ""}</div>
      ${evidenceHTML(m, n)}
      <div class="psec"><div class="bh"><h4>Threads on this node</h4><span class="sp"></span>${commentBtn(target)}</div>${ctx.block(target) || '<div class="pempty sm">No threads.</div>'}</div>
      ${c ? `<div class="psec"><h4>Component</h4>${componentHTML(ctx, c)}</div>
        <div class="psec"><div class="bh"><h4>Threads on the component</h4><span class="sp"></span>${commentBtn({ type: "component", id: c.id })}</div>${ctx.block({ type: "component", id: c.id }) || '<div class="pempty sm">No threads.</div>'}</div>` : ""}`;
  } else {
    const c = m.components?.find((x) => x.id === sel.id);
    if (!c) return "";
    title = `<b>Component</b>`;
    body = `<div class="psec">${componentHTML(ctx, c)}<div class="cacts"><button class="btn sm" data-act="read-code" data-id="${esc(c.id)}" ${componentPaths(ctx.view, c.id).length ? "" : 'disabled title="No diff file matches its patterns"'}>Read the code</button></div></div>
      <div class="psec"><div class="bh"><h4>Threads</h4><span class="sp"></span>${commentBtn({ type: "component", id: c.id })}</div>${ctx.block({ type: "component", id: c.id }) || '<div class="pempty sm">No threads.</div>'}</div>`;
  }
  return `<div class="ph">${title}<span class="sp"></span><button class="x" data-act="arch-close" aria-label="Close">✕</button></div><div class="pbody">${body}</div>`;
}

/** A node's proofs and tests in its panel, each a link to where it is shown (ADR 0033). */
export function evidenceHTML(m: Manifest, n: DiagramNode & DiagramEvidence): string {
  if (!owesEvidence(m)) return "";
  const proofs = (n.proofs ?? []).map((id) => {
    const p = m.proofs?.find((x) => x.id === id);
    return `<button class="ref" data-act="goto-proof" data-id="${esc(id)}" title="Open the proof in the Summary">${esc(p?.title ?? id)}</button>`;
  });
  const tests = (n.tests ?? []).map((t) => {
    const at = m.symbols?.flatMap((s) => s.tests).find((x) => x.path === t.path && x.name === t.name);
    return `<button class="ref rf" data-act="ref-file" data-path="${esc(t.path)}"${at ? ` data-line="${at.line}"` : ""} title="${esc(t.path)}">${esc(t.name)}</button>`;
  });
  const rows = [
    proofs.length ? `<div class="kv"><span class="k">Proofs</span><span>${proofs.join("")}</span></div>` : "",
    tests.length ? `<div class="kv"><span class="k">Tests</span><span>${tests.join("")}</span></div>` : "",
  ].join("");
  if (rows) return `<div class="psec"><h4>Evidence</h4>${rows}</div>`;
  return isUnproven(m, n) ? `<div class="psec"><h4>Evidence</h4><div class="pempty sm">No proof or test covers this change.</div></div>` : "";
}
