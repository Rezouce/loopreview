import dagre from "@dagrejs/dagre";
import { isUnproven, kindOf } from "../src/core/diagrams.ts";
import type { DiagramEdge, DiagramEvidence, DiagramKind, DiagramNode, DiagramStatus, Manifest, ManifestDiagram } from "../src/core/model.ts";
import { esc, UI_SCALE } from "./util.ts";

export type DiagramMode = "changes" | "before" | "after";
export const DIAGRAM_MODES: [DiagramMode, string][] = [
  ["changes", "Changes"],
  ["before", "Before"],
  ["after", "After"],
];

export const STATUS_TEXT: Record<DiagramStatus, string> = { added: "added", modified: "modified", removed: "removed", unchanged: "unchanged" };

export function filterDiagram(d: ManifestDiagram, mode: DiagramMode): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  const hidden: DiagramStatus | null = mode === "before" ? "added" : mode === "after" ? "removed" : null;
  const nodes = d.nodes.filter((n) => n.status !== hidden);
  const ids = new Set(nodes.map((n) => n.id));
  const edges = (d.edges ?? []).filter((e) => (e.status ?? "unchanged") !== hidden && ids.has(e.from) && ids.has(e.to));
  return { nodes, edges };
}

const PAD = 14;
const LABEL_CH = 7.4;
const NOTE_CH = 6.3;
const EDGE_CH = 6.2;
const MIN_W = 96;
const MAX_W = 220;

export const clip = (s: string, max: number) => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + "…" : s);

/** The points a decision adds on each side of its text. */
const POINT = 12;

export interface NodeBox {
  width: number;
  height: number;
  label: string;
  note?: string;
}

export function nodeBox(n: DiagramNode, kind: DiagramKind = "data"): NodeBox {
  const label = n.label ?? n.id;
  const side = kind === "flow" && n.type === "decision" ? POINT : 0;
  const want = (len: number, ch: number) => Math.ceil(len * ch) + 2 * (PAD + side);
  const width = Math.min(MAX_W, Math.max(MIN_W, want(label.length, LABEL_CH), n.note ? want(n.note.length, NOTE_CH) : 0));
  const fit = (s: string, ch: number) => clip(s, Math.floor((width - 2 * (PAD + side)) / ch));
  return { width, height: n.note ? 52 : 36, label: fit(label, LABEL_CH), ...(n.note ? { note: fit(n.note, NOTE_CH) } : {}) };
}

/** What covers a part, in one line for its tooltip (ADR 0033). Nothing when the review owes no evidence. */
export function evidenceText(p: DiagramEvidence, unproven: boolean): string {
  if (unproven) return "No proof or test";
  const proofs = p.proofs?.length ?? 0;
  const tests = p.tests?.length ?? 0;
  if (!proofs && !tests) return "";
  return `Covered by ${[proofs ? `${proofs} proof${proofs === 1 ? "" : "s"}` : "", tests ? `${tests} test${tests === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")}`;
}

export interface LayoutInput {
  kind: DiagramKind;
  nodes: (DiagramNode & NodeBox & { fullLabel: string; unproven: boolean })[];
  edges: (DiagramEdge & { key: string; labelText?: string; width: number; height: number; unproven: boolean })[];
}

export function layoutInput(d: ManifestDiagram, mode: DiagramMode, m: Pick<Manifest, "review"> = {}): LayoutInput {
  const { nodes, edges } = filterDiagram(d, mode);
  const kind = kindOf(d);
  // The evidence is about the new code: the Before drawing carries no mark, or it would read as the old code lacking a proof.
  const owed = mode !== "before";
  return {
    kind,
    nodes: nodes.map((n) => ({ ...n, ...nodeBox(n, kind), fullLabel: n.label ?? n.id, unproven: owed && isUnproven(m, n) })),
    edges: edges.map((e, i) => {
      const labelText = e.label ? clip(e.label, 28) : undefined;
      const status = e.status ?? "unchanged";
      return {
        ...e,
        status,
        key: `e${i}`,
        ...(labelText ? { labelText } : {}),
        width: labelText ? Math.ceil(labelText.length * EDGE_CH) + 10 : 0,
        height: labelText ? 16 : 0,
        unproven: owed && isUnproven(m, { ...e, status }),
      };
    }),
  };
}

export interface Point {
  x: number;
  y: number;
}

export interface DiagramLayout {
  kind: DiagramKind;
  width: number;
  height: number;
  nodes: (LayoutInput["nodes"][number] & Point)[];
  edges: (LayoutInput["edges"][number] & { points: Point[]; at?: Point })[];
}

export function layoutDiagram(input: LayoutInput): DiagramLayout {
  if (!input.nodes.length) return { kind: input.kind, width: 0, height: 0, nodes: [], edges: [] };
  const g = new dagre.graphlib.Graph({ multigraph: true });
  // A flow and states read left to right, in the order things happen; a data model reads top to bottom (ADR 0033).
  // States leave room on the left for the arrow into an initial state.
  const across = input.kind !== "data";
  g.setGraph({ rankdir: across ? "LR" : "TB", nodesep: 28, ranksep: across ? 56 : 46, edgesep: 14, marginx: input.kind === "states" ? 34 : 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of input.nodes) g.setNode(n.id, { width: n.width, height: n.height });
  for (const e of input.edges) g.setEdge(e.from, e.to, { width: e.width, height: e.height, labelpos: "c" }, e.key);
  dagre.layout(g);
  const gl = g.graph();
  return {
    kind: input.kind,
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

const r1 = (v: number) => Math.round(v * 10) / 10;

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
  uid: string;
  diagramId: string;
  mode: DiagramMode;
  badge: (n: DiagramNode) => number;
  selected: { node?: string; component?: string };
  zoom: number | null;
}

/** The outline of a node, by its kind and type (ADR 0033): its shape says what it is, the color stays the diff status. */
export function nodeShape(kind: DiagramKind, n: Pick<DiagramNode, "type" | "initial" | "final">, w: number, h: number): string {
  if (kind === "flow" && n.type === "decision") {
    return `<path class="nshape" d="M${POINT} 0H${w - POINT}L${w} ${h / 2}L${w - POINT} ${h}H${POINT}L0 ${h / 2}Z"/>`;
  }
  if (kind === "flow" && n.type === "human") return `<rect class="nshape" width="${w}" height="${h}" rx="${h / 2}"/>`;
  if (kind === "flow" && n.type === "external") {
    return `<rect class="nshape" width="${w}" height="${h}" rx="3"/><path class="nside" d="M7 0V${h}M${w - 7} 0V${h}"/>`;
  }
  if (kind === "states") {
    const rx = Math.min(16, h / 2);
    const own = `<rect class="nshape" width="${w}" height="${h}" rx="${rx}"/>`;
    const fin = n.final ? `<rect class="nfinal" x="3.5" y="3.5" width="${w - 7}" height="${h - 7}" rx="${rx - 3}"/>` : "";
    const ini = n.initial ? `<g class="ninit"><circle cx="-24" cy="${h / 2}" r="5"/><path d="M-19 ${h / 2}H-4"/><path d="M-8 ${h / 2 - 4}L-2 ${h / 2}L-8 ${h / 2 + 4}Z"/></g>` : "";
    return own + fin + ini;
  }
  return `<rect class="nshape" width="${w}" height="${h}" rx="8"/>`;
}

const NODE_TYPE_TEXT = { step: "step", decision: "decision", external: "external system", human: "a person acts" } as const;

/** What a node is, beyond its label, for its tooltip and its panel: "decision", "initial state"… */
export function nodeTypeText(kind: DiagramKind, n: Pick<DiagramNode, "type" | "initial" | "final">): string {
  if (kind === "flow") return n.type && n.type !== "step" ? NODE_TYPE_TEXT[n.type] : "";
  if (kind === "states") return n.initial && n.final ? "initial and final state" : n.initial ? "initial state" : n.final ? "final state" : "";
  return "";
}

const unprovenMark = (x: number, y: number) =>
  `<g class="unp" transform="translate(${r1(x)} ${r1(y)})"><circle r="7"/><text dy="3.5">!</text></g>`;

/** The middle of an edge's path, for the marker of an edge without a label. */
function midPoint(points: Point[]): Point | undefined {
  return points[Math.floor(points.length / 2)];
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
      const back = L.kind === "flow" && e.type === "back";
      const branch = L.kind === "flow" && e.type === "branch";
      const cls = `de s-${e.status}${dash && e.status === "removed" ? " dash" : ""}${back ? " back" : ""}`;
      const label = e.at
        ? `<g class="el s-${e.status}${branch ? " br" : ""}" transform="translate(${r1(e.at.x)} ${r1(e.at.y)})"><rect x="${-e.width / 2}" y="-8" width="${e.width}" height="16" rx="4"/><text dy="3.8">${esc(e.labelText)}</text></g>`
        : "";
      const where = e.at ? { x: e.at.x - e.width / 2 - 9, y: e.at.y } : midPoint(e.points);
      const mark = e.unproven && where ? unprovenMark(where.x, where.y) : "";
      const ev = evidenceText(e, e.unproven);
      const tip = `${e.label ?? `${e.from} → ${e.to}`} (${STATUS_TEXT[e.status]}${back ? ", goes back" : ""})${ev ? `\n${ev}` : ""}`;
      return `<path class="${cls}" d="${edgePath(e.points)}" marker-end="url(#${marker(e.status)})"><title>${esc(tip)}</title></path>${label}${mark}`;
    })
    .join("");
  const nodes = L.nodes
    .map((n) => {
      const on = o.selected.node === n.id || (!!o.selected.component && n.component === o.selected.component);
      const cls = `dn s-${n.status}${dash && n.status === "removed" ? " dash" : ""}${on ? " on" : ""}`;
      const count = o.badge(n);
      const what = nodeTypeText(L.kind, n);
      const ev = evidenceText(n, n.unproven);
      const tip = `${n.fullLabel}: ${STATUS_TEXT[n.status]}${what ? `, ${what}` : ""}${n.note ? `\n${n.note}` : ""}${ev ? `\n${ev}` : ""}${count ? `\n${count} open thread${count === 1 ? "" : "s"}` : ""}`;
      return `<g class="${cls}" data-act="node" data-dg="${esc(o.diagramId)}" data-node="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(tip)}" transform="translate(${r1(n.x - n.width / 2)} ${r1(n.y - n.height / 2)})">
        <title>${esc(tip)}</title>${nodeShape(L.kind, n, n.width, n.height)}
        <text class="nl" x="${n.width / 2}" y="${n.note ? 21 : 22}">${esc(n.label)}</text>
        ${n.note ? `<text class="nn" x="${n.width / 2}" y="38">${esc(n.note)}</text>` : ""}
        ${n.unproven ? unprovenMark(2, 2) : ""}
        ${count ? `<g class="nb" transform="translate(${n.width - 2} 2)"><circle r="9"/><text dy="3.5">${count > 99 ? "99+" : count}</text></g>` : ""}</g>`;
    })
    .join("");
  // At its natural size, a diagram is drawn at the UI scale, like the text around it.
  const size = o.zoom === null ? `style="width:100%;max-width:${Math.round(L.width * UI_SCALE)}px"` : `style="width:${o.zoom}px;max-width:none"`;
  return `<svg class="dg" viewBox="0 0 ${L.width} ${L.height}" ${size} role="group" aria-label="Diagram" xmlns="http://www.w3.org/2000/svg"><defs>${defs}</defs>${edges}${nodes}</svg>`;
}
