// Draws a manifest diagram as SVG: laid out by dagre, the colour is the node's change status and its
// outline what it is (a decision, a person, an external system, a state).

import dagre from "@dagrejs/dagre";
import type { DiagramEdge, DiagramKind, DiagramNode, ManifestDiagram } from "../src/core/model.ts";
import { esc } from "../src/core/html.ts";

const PAD = 14;
const LABEL_CH = 7.4;
const NOTE_CH = 6.3;
const EDGE_CH = 6.2;
const MIN_W = 96;
const MAX_W = 220;
/** The points a decision adds on each side of its text. */
const POINT = 12;

export const clip = (s: string, max: number) => (s.length > max ? s.slice(0, Math.max(1, max - 1)) + "…" : s);

export function nodeBox(n: DiagramNode, kind: DiagramKind) {
  const side = kind === "flow" && n.type === "decision" ? POINT : 0;
  const want = (len: number, ch: number) => Math.ceil(len * ch) + 2 * (PAD + side);
  const width = Math.min(MAX_W, Math.max(MIN_W, want(n.label.length, LABEL_CH), n.note ? want(n.note.length, NOTE_CH) : 0));
  const fit = (s: string, ch: number) => clip(s, Math.floor((width - 2 * (PAD + side)) / ch));
  return { width, height: n.note ? 52 : 36, shownLabel: fit(n.label, LABEL_CH), shownNote: n.note ? fit(n.note, NOTE_CH) : "" };
}

export interface Point {
  x: number;
  y: number;
}

export interface DiagramLayout {
  kind: DiagramKind;
  width: number;
  height: number;
  nodes: (DiagramNode & ReturnType<typeof nodeBox> & Point)[];
  edges: (DiagramEdge & { key: string; labelText: string; width: number; points: Point[]; at: Point | null })[];
}

export function layoutDiagram(d: ManifestDiagram): DiagramLayout {
  const nodes = d.nodes.map((n) => ({ ...n, ...nodeBox(n, d.kind) }));
  const edges = d.edges.map((e, i) => {
    const labelText = e.label ? clip(e.label, 28) : "";
    return { ...e, key: `e${i}`, labelText, width: labelText ? Math.ceil(labelText.length * EDGE_CH) + 10 : 0 };
  });
  if (!nodes.length) return { kind: d.kind, width: 0, height: 0, nodes: [], edges: [] };
  const g = new dagre.graphlib.Graph({ multigraph: true });
  // A flow and states read left to right, in the order things happen; a data model reads top to bottom.
  const across = d.kind !== "data";
  g.setGraph({ rankdir: across ? "LR" : "TB", nodesep: 28, ranksep: across ? 56 : 46, edgesep: 14, marginx: d.kind === "states" ? 34 : 16, marginy: 16 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.width, height: n.height });
  for (const e of edges) g.setEdge(e.from, e.to, { width: e.width, height: e.labelText ? 16 : 0, labelpos: "c" }, e.key);
  dagre.layout(g);
  const gl = g.graph();
  return {
    kind: d.kind,
    width: Math.ceil(gl.width ?? 0),
    height: Math.ceil(gl.height ?? 0),
    nodes: nodes.map((n) => {
      const p = g.node(n.id);
      return { ...n, x: p.x ?? 0, y: p.y ?? 0 };
    }),
    edges: edges.map((e) => {
      const p = g.edge({ v: e.from, w: e.to, name: e.key });
      return { ...e, points: p.points ?? [], at: e.labelText && p.x !== undefined && p.y !== undefined ? { x: p.x, y: p.y } : null };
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

export function nodeShape(kind: DiagramKind, n: Pick<DiagramNode, "type" | "initial" | "final">, w: number, h: number): string {
  if (kind === "flow" && n.type === "decision") return `<path class="nshape" d="M${POINT} 0H${w - POINT}L${w} ${h / 2}L${w - POINT} ${h}H${POINT}L0 ${h / 2}Z"/>`;
  if (kind === "flow" && n.type === "human") return `<rect class="nshape" width="${w}" height="${h}" rx="${h / 2}"/>`;
  if (kind === "flow" && n.type === "external") return `<rect class="nshape" width="${w}" height="${h}" rx="3"/><path class="nside" d="M7 0V${h}M${w - 7} 0V${h}"/>`;
  if (kind === "states") {
    const rx = Math.min(16, h / 2);
    const fin = n.final ? `<rect class="nfinal" x="3.5" y="3.5" width="${w - 7}" height="${h - 7}" rx="${rx - 3}"/>` : "";
    const ini = n.initial ? `<g class="ninit"><circle cx="-24" cy="${h / 2}" r="5"/><path d="M-19 ${h / 2}H-4"/><path d="M-8 ${h / 2 - 4}L-2 ${h / 2}L-8 ${h / 2 + 4}Z"/></g>` : "";
    return `<rect class="nshape" width="${w}" height="${h}" rx="${rx}"/>${fin}${ini}`;
  }
  return `<rect class="nshape" width="${w}" height="${h}" rx="8"/>`;
}

const TYPE_TEXT: Record<string, string> = { decision: "decision", external: "external system", human: "a person acts" };

export function diagramSVG(d: ManifestDiagram, uid: string): string {
  const L = layoutDiagram(d);
  const statuses = ["added", "modified", "removed", "unchanged"];
  const marker = (s: string) => `${uid}-${s}`;
  const defs = statuses
    .map((s) => `<marker id="${marker(s)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" class="ah s-${s}"/></marker>`)
    .join("");
  const edges = L.edges
    .map((e) => {
      const back = L.kind === "flow" && e.type === "back";
      const label = e.at
        ? `<g class="el s-${e.status}${e.type === "branch" ? " br" : ""}" transform="translate(${r1(e.at.x)} ${r1(e.at.y)})"><rect x="${-e.width / 2}" y="-8" width="${e.width}" height="16" rx="4"/><text dy="3.8">${esc(e.labelText)}</text></g>`
        : "";
      return `<path class="de s-${e.status}${e.status === "removed" ? " dash" : ""}${back ? " back" : ""}" d="${edgePath(e.points)}" marker-end="url(#${marker(e.status)})"><title>${esc(`${e.label || `${e.from} → ${e.to}`} (${e.status})`)}</title></path>${label}`;
    })
    .join("");
  const nodes = L.nodes
    .map((n) => {
      const what = [n.status, n.type && TYPE_TEXT[n.type], n.initial && "initial state", n.final && "final state"].filter(Boolean).join(", ");
      const tip = `${n.label}: ${what}${n.note ? `\n${n.note}` : ""}`;
      return `<g class="dn s-${n.status}${n.status === "removed" ? " dash" : ""}" transform="translate(${r1(n.x - n.width / 2)} ${r1(n.y - n.height / 2)})"><title>${esc(tip)}</title>${nodeShape(L.kind, n, n.width, n.height)}
        <text class="nl" x="${n.width / 2}" y="${n.shownNote ? 21 : 22}">${esc(n.shownLabel)}</text>${n.shownNote ? `<text class="nn" x="${n.width / 2}" y="38">${esc(n.shownNote)}</text>` : ""}</g>`;
    })
    .join("");
  return `<svg class="dg" viewBox="0 0 ${L.width} ${L.height}" style="width:100%;max-width:${Math.round(L.width * 1.25)}px" role="img" aria-label="${esc(d.title)}" xmlns="http://www.w3.org/2000/svg"><defs>${defs}</defs>${edges}${nodes}</svg>`;
}
