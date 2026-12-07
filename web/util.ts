import type { Criterion } from "../src/core/model.ts";
import { scoreHue } from "../src/core/scores.ts";

/** The names of the page's criteria: a page shows one evaluation, whose criteria are set once as it loads. */
const names = new Map<string, string>();
export const useCriteria = (list: Criterion[]) => list.forEach((c) => names.set(c.id, c.name));
export const critName = (id: string) => names.get(id) ?? id;

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Flashes the element the reader was taken to (the .flash animation). A second jump to it before
 * the first flash ends starts it again.
 */
export function flash(el: HTMLElement): void {
  el.classList.remove("flash");
  void el.offsetWidth; // the browser applies the removal, so adding the class back starts the animation over
  el.classList.add("flash");
  el.addEventListener("animationend", () => el.classList.remove("flash"), { once: true });
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ago(isoDate: string): string {
  const s = (Date.now() - new Date(isoDate).getTime()) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(isoDate).toLocaleDateString("en-US", { day: "numeric", month: "short" });
}


/** The CSS variable that colours an element by score; grey when not scored. A point passes its criterion's minimum as `good`. */
export const scoreVar = (score: number | null, good?: number) => (score === null ? "--h:0;--sat:0%" : `--h:${Math.round(scoreHue(score, good))}`);

/** A score in its colour; `tip`, shown on hover, says why. Without one, hovering shows nothing: the score is already in sight. */
export const badge = (score: number | null, extra = "", tip?: string, good?: number) =>
  `<span class="sc ${extra}${tip ? " tip" : ""}" style="${scoreVar(score, good)}"${tip || score === null ? ` title="${esc(tip ?? "Not scored yet")}"` : ""}>${score === null ? "–" : score}</span>`;

export function topbar(crumbs: string[]): string {
  return `<header class="top"><a class="brand" href="#/"><span class="logo"></span>LoopReview</a>${crumbs.map((c) => `<span class="crumb-sep">/</span>${c}`).join("")}</header>`;
}
