import type { Manifest, ManifestView, ReviewView, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { ICON_C } from "./ui.ts";
import { esc } from "./util.ts";

export const REVIEW_TARGET: ThreadTarget = { type: "review" };

export const targetKey = (t: ThreadTarget): string => {
  switch (t.type) {
    case "review":
    case "summary":
      return t.type;
    case "attention":
      return `attention:${t.index}`;
    case "node":
      return `node:${t.diagram}/${t.id}`;
    default:
      return `${t.type}:${t.id}`;
  }
};

export const sameTarget = (a: ThreadTarget, b: ThreadTarget) => targetKey(a) === targetKey(b);

/**
 * The tab that shows a thread on a block. Threads on the whole review are in the History tab, under the thread list:
 * they ask nothing of the reader of the Summary. Components and nodes have the Architecture tab only when the
 * manifest has diagrams; without them (or after a version that dropped them) the Summary shows them, missing ones
 * included.
 */
export const targetTab = (t: ThreadTarget, hasDiagrams: boolean): "summary" | "architecture" | "history" =>
  t.type === "review" ? "history" : (t.type === "node" || t.type === "diagram" || t.type === "component") && hasDiagrams ? "architecture" : "summary";

export const PANEL_SECTIONS = ["General", "Summary", "Architecture"] as const;
export type PanelSection = (typeof PANEL_SECTIONS)[number];

/** The group of a manifest thread in the comment list, named after the tab that shows it. */
export const panelSection = (t: ThreadTarget, hasDiagrams: boolean): PanelSection =>
  t.type === "review" ? "General" : targetTab(t, hasDiagrams) === "architecture" ? "Architecture" : "Summary";

export function targetShort(t: ThreadTarget, m: Manifest | null | undefined): string {
  switch (t.type) {
    case "review":
      return "Whole review";
    case "summary":
      return "Summary";
    case "attention":
      return `Attention point ${t.index + 1}`;
    case "media":
      return `Media "${m?.media?.find((x) => x.id === t.id)?.title ?? t.id}"`;
    case "proof":
      return `Proof "${m?.proofs?.find((x) => x.id === t.id)?.title ?? t.id}"`;
    case "component":
      return `Component "${m?.components?.find((x) => x.id === t.id)?.name ?? t.id}"`;
    case "diagram":
      return `Diagram "${m?.diagrams?.find((x) => x.id === t.id)?.title ?? t.id}"`;
    case "node": {
      const n = m?.diagrams?.find((d) => d.id === t.diagram)?.nodes.find((x) => x.id === t.id);
      return `Node "${n?.label ?? t.id}"`;
    }
  }
}

export function targetOrder(t: ThreadTarget, m: Manifest | null | undefined): number {
  const idx = (i: number | undefined) => (i === undefined || i < 0 ? 999 : i);
  switch (t.type) {
    case "review":
      return -1;
    case "summary":
      return 0;
    case "attention":
      return 1000 + t.index;
    case "media":
      return 2000 + idx(m?.media?.findIndex((x) => x.id === t.id));
    case "proof":
      return 1900 + idx(m?.proofs?.findIndex((x) => x.id === t.id));
    case "component":
      return 3000 + idx(m?.components?.findIndex((x) => x.id === t.id));
    // A diagram's own threads come before the threads on its nodes.
    case "diagram":
      return 4000 + idx(m?.diagrams?.findIndex((x) => x.id === t.id)) * 1000;
    case "node": {
      const d = m?.diagrams?.findIndex((x) => x.id === t.diagram) ?? -1;
      const n = d >= 0 ? m!.diagrams![d]!.nodes.findIndex((x) => x.id === t.id) : -1;
      return 4000 + idx(d) * 1000 + 1 + idx(n);
    }
  }
}

/**
 * The History tab's card of the threads on the whole review, in full with their composer (`block` renders them):
 * the Summary does not show them. Nothing when there is no such thread and no composer on it.
 */
export function generalCardHTML(block: (target: ThreadTarget) => string): string {
  const list = block(REVIEW_TARGET);
  return list ? `<div class="card blk" id="b-review"><h2>Whole review</h2>${list}</div>` : "";
}

export const threadsOn = (threads: ThreadView[], target: ThreadTarget) =>
  threads.filter((t) => t.target && sameTarget(t.target, target));

export const unresolvedOn = (threads: ThreadView[], target: ThreadTarget) => threadsOn(threads, target).filter((t) => t.status !== "resolved").length;

export const commentBtn = (target: ThreadTarget, label = "Comment") =>
  `<button class="btn sm cbtn" data-act="t-comment" data-target="${esc(JSON.stringify(target))}">${ICON_C} ${esc(label)}</button>`;

export interface BlockCtx {
  view: ReviewView;
  manifest: ManifestView;
  block(target: ThreadTarget): string;
  missing(tab: "summary" | "architecture"): string;
  mediaUrl(mediaId: string): string;
}

export function noManifestHTML(reviewId: number, what: string) {
  return `<div class="empty"><h3>The owner has not described this branch yet</h3>
    <p>${esc(what)} comes from the owner's description of the branch (review #${reviewId}):
    summary, before/after screenshots, attention points, components and diagrams.</p>
    <p>Meanwhile, the code can be read in the
    <button class="lnk" data-act="tab" data-tab="code">Code</button> tab.</p></div>`;
}
