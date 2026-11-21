import dagre from "@dagrejs/dagre";
import type { DiagramEdge, DiagramNode, DiagramStatus, ManifestDiagram } from "../src/core/model.ts";
import { esc } from "./util.ts";

/**
 * Schémas du manifeste : filtrage par mode, placement automatique (dagre) et rendu SVG.
 * Le placement et le filtrage sont des fonctions pures, testées sans navigateur.
 */

/** Changements : l'avant et l'après côte à côte (le placement « changes », avec tout, sert de borne au zoom). Avant : sans les ajouts. Après : sans les suppressions. */
export type DiagramMode = "changes" | "before" | "after";
export const DIAGRAM_MODES: [DiagramMode, string][] = [
  ["changes", "Changements"],
  ["before", "Avant"],
  ["after", "Après"],
];

export const STATUS_TEXT: Record<DiagramStatus, string> = { added: "ajouté", modified: "modifié", removed: "supprimé", unchanged: "inchangé" };

export function filterDiagram(d: ManifestDiagram, mode: DiagramMode): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const hidden: DiagramStatus | null = mode === "before" ? "added" : mode === "after" ? "removed" : null;
  const nodes = d.nodes.filter((n) => n.status !== hidden);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = (d.edges ?? []).filter((e) => (e.status ?? "unchanged") !== hidden && ids.has(e.from) && ids.has(e.to));
  return { nodes, edges };
}

/* ---------- dimensions ---------- */

const PAD = 14;
/** Largeur moyenne d'un caractère : libellé (12,5 px, gras), note (11 px), libellé d'arête (11 px). */
const LABEL_CH = 7.4;
const NOTE_CH = 6.3;
const EDGE_CH = 6.2;
const MIN_W = 96;
const MAX_W = 220;

export const clip = (s: string, max: number) => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + "…" : s);

export interface NodeBox {
  width: number;
  height: number;
  /** Textes affichés, coupés à la largeur de la boîte. */
  label: string;
  note?: string;
}

export function nodeBox(n: DiagramNode): NodeBox {
  const label = n.label ?? n.id;
  const want = (len: number, ch: number) => Math.ceil(len * ch) + 2 * PAD;
  const width = Math.min(MAX_W, Math.max(MIN_W, want(label.length, LABEL_CH), n.note ? want(n.note.length, NOTE_CH) : 0));
  const fit = (s: string, ch: number) => clip(s, Math.floor((width - 2 * PAD) / ch));
  return { width, height: n.note ? 52 : 36, label: fit(label, LABEL_CH), ...(n.note ? { note: fit(n.note, NOTE_CH) } : {}) };
}

/* ---------- placement ---------- */

export interface LayoutInput {
  nodes: (DiagramNode & NodeBox & { fullLabel: string })[];
  edges: (DiagramEdge & { key: string; labelText?: string; width: number; height: number })[];
}

/** Ce que reçoit dagre pour un schéma et un mode : nœuds visibles avec leur taille, arêtes visibles. */
export function layoutInput(d: ManifestDiagram, mode: DiagramMode): LayoutInput {
  const { nodes, edges } = filterDiagram(d, mode);
  return {
    nodes: nodes.map((n) => ({ ...n, ...nodeBox(n), fullLabel: n.label ?? n.id })),
    edges: edges.map((e, i) => {
      const labelText = e.label ? clip(e.label, 28) : undefined;
      return {
        ...e,
        status: e.status ?? "unchanged",
        key: `e${i}`,
        ...(labelText ? { labelText } : {}),
        width: labelText ? Math.ceil(labelText.length * EDGE_CH) + 10 : 0,
        height: labelText ? 16 : 0,
      };
    }),
  };
}

export interface Point {
  x: number;
  y: number;
}

export interface DiagramLayout {
  width: number;
  height: number;
  /** x, y : centre du nœud. */
  nodes: (LayoutInput["nodes"][number] & Point)[];
  /** at : centre du libellé de l'arête. */
  edges: (LayoutInput["edges"][number] & { points: Point[]; at?: Point })[];
}

export function layoutDiagram(input: LayoutInput): DiagramLayout {
  if (!input.nodes.length) return { width: 0, height: 0, nodes: [], edges: [] };
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: "TB", nodesep: 28, ranksep: 46, edgesep: 14, marginx: 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of input.nodes) g.setNode(n.id, { width: n.width, height: n.height });
  for (const e of input.edges) g.setEdge(e.from, e.to, { width: e.width, height: e.height, labelpos: "c" }, e.key);
  dagre.layout(g);
  const gl = g.graph();
  return {
    width: Math.ceil(gl.width ?? 0),
    height: Math.ceil(gl.height ?? 0),
    nodes: input.nodes.map((n) => {
      const p = g.node(n.id);
      return { ...n, x: p.x ?? 0, y: p.y ?? 0 };
    }),
    edges: input.edges.map((e) => {
      const p = g.edge({ v: e.from, w: e.to, name: e.key });
      return { ...e, points: p.points ?? [], ...(e.labelText && p.x !== undefined && p.y !== undefined ? { at: { x: p.x, y: p.y } } : {}) };
    }),
  };
}

/* ---------- rendu ---------- */

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Courbe lisse passant près des points de dagre (même principe qu'une B-spline simple). */
export function edgePath(points: Point[]): string {
  if (!points.length) return "";
  const [p0, ...rest] = points;
  let d = `M${r1(p0!.x)} ${r1(p0!.y)}`;
  for (let i = 0; i < rest.length - 1; i++) {
    const p = rest[i]!;
    const q = rest[i + 1]!;
    d += ` Q${r1(p.x)} ${r1(p.y)} ${r1((p.x + q.x) / 2)} ${r1((p.y + q.y) / 2)}`;
  }
  const last = rest.at(-1);
  if (last) d += ` L${r1(last.x)} ${r1(last.y)}`;
  return d;
}

export interface SvgOptions {
  /** Préfixe unique des identifiants (marqueurs) : plusieurs schémas vivent dans la même page. */
  uid: string;
  diagramId: string;
  mode: DiagramMode;
  /** Fils non résolus sur le nœud ou sur son composant. */
  badge: (n: DiagramNode) => number;
  /** Nœud sélectionné, et composant sélectionné (ses nœuds sont mis en avant). */
  selected: { node?: string; component?: string };
  /** Largeur affichée en pixels ; null : ajustée à la boîte. */
  zoom: number | null;
}

export function diagramSVG(L: DiagramLayout, o: SvgOptions): string {
  const dash = o.mode === "changes";
  const statuses: DiagramStatus[] = ["added", "modified", "removed", "unchanged"];
  const marker = (s: DiagramStatus) => `${o.uid}-${s}`;
  const defs = statuses
    .map((s) => `<marker id="${marker(s)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="ah s-${s}"/></marker>`)
    .join("");
  const edges = L.edges
    .map((e) => {
      const cls = `de s-${e.status}${dash && e.status === "removed" ? " dash" : ""}`;
      const label = e.at
        ? `<g class="el s-${e.status}" transform="translate(${r1(e.at.x)} ${r1(e.at.y)})"><rect x="${-e.width / 2}" y="-8" width="${e.width}" height="16" rx="4"/><text dy="3.8">${esc(e.labelText)}</text></g>`
        : "";
      return `<path class="${cls}" d="${edgePath(e.points)}" marker-end="url(#${marker(e.status)})"><title>${esc(e.label ?? `${e.from} → ${e.to}`)} (${STATUS_TEXT[e.status]})</title></path>${label}`;
    })
    .join("");
  const nodes = L.nodes
    .map((n) => {
      const on = o.selected.node === n.id || (!!o.selected.component && n.component === o.selected.component);
      const cls = `dn s-${n.status}${dash && n.status === "removed" ? " dash" : ""}${on ? " on" : ""}`;
      const count = o.badge(n);
      const tip = `${n.fullLabel} : ${STATUS_TEXT[n.status]}${n.note ? `\n${n.note}` : ""}${count ? `\n${count} fil${count > 1 ? "s" : ""} ouvert${count > 1 ? "s" : ""}` : ""}`;
      return `<g class="${cls}" data-act="node" data-dg="${esc(o.diagramId)}" data-node="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(tip)}" transform="translate(${r1(n.x - n.width / 2)} ${r1(n.y - n.height / 2)})">
        <title>${esc(tip)}</title><rect width="${n.width}" height="${n.height}" rx="8"/>
        <text class="nl" x="${n.width / 2}" y="${n.note ? 21 : 22}">${esc(n.label)}</text>
        ${n.note ? `<text class="nn" x="${n.width / 2}" y="38">${esc(n.note)}</text>` : ""}
        ${count ? `<g class="nb" transform="translate(${n.width - 2} 2)"><circle r="9"/><text dy="3.5">${count > 99 ? "99+" : count}</text></g>` : ""}</g>`;
    })
    .join("");
  const size = o.zoom === null ? `style="width:100%;max-width:${L.width}px"` : `style="width:${o.zoom}px;max-width:none"`;
  return `<svg class="dg" viewBox="0 0 ${L.width} ${L.height}" ${size} role="group" aria-label="Schéma" xmlns="http://www.w3.org/2000/svg"><defs>${defs}</defs>${edges}${nodes}</svg>`;
}
