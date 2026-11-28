import type { DiagramEdge, DiagramEvidence, DiagramKind, DiagramNode, Manifest, ManifestDiagram } from "./model.ts";

/** A diagram written before kinds existed shows things and their relations (ADR 0033). */
export const kindOf = (d: Pick<ManifestDiagram, "kind">): DiagramKind => d.kind ?? "data";

/** Only a code review owes evidence: an architecture review comes before the code (ADR 0006). */
export const owesEvidence = (m: Pick<Manifest, "review">) => m.review !== "architecture";

const hasEvidence = (p: DiagramEvidence) => !!(p.proofs?.length || p.tests?.length);

/** A part the branch adds or changes, with no proof or test, in a code review (ADR 0033). */
export function isUnproven(m: Pick<Manifest, "review">, p: (DiagramNode | DiagramEdge) & DiagramEvidence): boolean {
  return owesEvidence(m) && (p.status === "added" || p.status === "modified") && !hasEvidence(p);
}

export interface EvidenceCount {
  changed: number;
  unproven: number;
}

/** The unproven parts of a diagram, named for an agent: `Label (id)` for a node, `from → to (label)` for an edge. */
export function unprovenParts(m: Pick<Manifest, "review">, d: ManifestDiagram): string[] {
  const name = (id: string) => d.nodes.find((n) => n.id === id)?.label ?? id;
  return [
    ...d.nodes.filter((n) => isUnproven(m, n)).map((n) => (n.label && n.label !== n.id ? `${n.label} (${n.id})` : n.id)),
    ...(d.edges ?? []).filter((e) => isUnproven(m, e)).map((e) => `${name(e.from)} → ${name(e.to)}${e.label ? ` (${e.label})` : ""}`),
  ];
}

/** The parts of a diagram the branch adds or changes, and how many of them are unproven. */
export function evidenceCount(m: Pick<Manifest, "review">, d: ManifestDiagram): EvidenceCount {
  const parts: (DiagramNode | DiagramEdge)[] = [...d.nodes, ...(d.edges ?? [])];
  const changed = parts.filter((p) => p.status === "added" || p.status === "modified");
  return { changed: changed.length, unproven: changed.filter((p) => isUnproven(m, p)).length };
}
