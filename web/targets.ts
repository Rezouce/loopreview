import type { Manifest, ManifestView, ReviewView, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { targetSection } from "../src/core/manifest.ts";
import { ICON_C } from "./ui.ts";
import { esc } from "./util.ts";

/**
 * Targeted threads (on the whole review or a manifest block): identity of a target, tab where it
 * is shown, "Comment" button. The threads themselves render like code threads (threads.ts).
 */

/** The whole review: general threads, shown at the top of the Overview tab. */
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

/** Tab where the block of a target is shown (the whole review: at the top of the overview). */
export const targetTab = (t: ThreadTarget): "overview" | "architecture" => (targetSection(t) === "Architecture" ? "architecture" : "overview");

/** Short label of a target, for a thread header (the block is right above). */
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
    case "component":
      return `Component "${m?.components?.find((x) => x.id === t.id)?.name ?? t.id}"`;
    case "node": {
      const n = m?.diagrams?.find((d) => d.id === t.diagram)?.nodes.find((x) => x.id === t.id);
      return `Node "${n?.label ?? t.id}"`;
    }
  }
}

/** Display order of targets: the whole review first, then the blocks in the manifest's order. */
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
    case "component":
      return 3000 + idx(m?.components?.findIndex((x) => x.id === t.id));
    case "node": {
      const d = m?.diagrams?.findIndex((x) => x.id === t.diagram) ?? -1;
      const n = d >= 0 ? m!.diagrams![d]!.nodes.findIndex((x) => x.id === t.id) : -1;
      return 4000 + idx(d) * 1000 + idx(n);
    }
  }
}

export const threadsOn = (threads: ThreadView[], target: ThreadTarget) =>
  threads.filter((t) => t.target && sameTarget(t.target, target));

/** Unresolved threads (drafts included) on a target: basis of the badges and counters. */
export const unresolvedOn = (threads: ThreadView[], target: ThreadTarget) => threadsOn(threads, target).filter((t) => t.status !== "resolved").length;

/** "Comment" button of a block: the target travels as JSON in data-target. */
export const commentBtn = (target: ThreadTarget, label = "Comment") =>
  `<button class="btn sm cbtn" data-act="t-comment" data-target="${esc(JSON.stringify(target))}">${ICON_C} ${esc(label)}</button>`;

/** What the Overview and Architecture screens need, provided by the review page. */
export interface BlockCtx {
  view: ReviewView;
  manifest: ManifestView;
  /** Threads of a target and, if any, the form open on it. */
  block(target: ThreadTarget): string;
  /** Targeted threads whose target disappeared from the current manifest, for a tab. */
  missing(tab: "overview" | "architecture"): string;
  mediaUrl(mediaId: string): string;
}

/** Screen without a manifest: how to produce one. */
export function noManifestHTML(reviewId: number, what: string) {
  return `<div class="empty"><h3>No manifest yet</h3>
    <p>${esc(what)} comes from the manifest the owner publishes with <code class="mono">lr publish</code> (review #${reviewId}):
    summary, before/after screenshots, attention points, components and diagrams.</p>
    <p>The format and a full example are in the <code class="mono">loopreview-owner</code> skill (<code class="mono">lr install-skills</code>). Meanwhile, the code can be read in the
    <button class="lnk" data-act="tab" data-tab="code">Code</button> tab.</p></div>`;
}
