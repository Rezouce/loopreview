// The HTML helpers the evaluation page and the points' pages share: escaping, the owner's and
// reviewers' text, and a score in its colour.

import { scoreHue } from "./scores.ts";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A short text the owner wrote, with `code` in backticks shown as code. */
export const rich = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

/** A text the owner wrote on several lines, kept on several lines. */
export const lines = (s: string) => rich(s).replace(/\n/g, "<br>");

export const scoreVar = (score: number | null, good?: number) => (score === null ? "--h:0;--sat:0%" : `--h:${Math.round(scoreHue(score, good))}`);

/** A score in its colour; `tip`, shown on hover, says why. Without one, hovering shows nothing: the score is already in sight. */
export const badge = (score: number | null, extra = "", tip?: string, good?: number) =>
  `<span class="sc ${extra}${tip ? " tip" : ""}" style="${scoreVar(score, good)}"${tip || score === null ? ` title="${esc(tip ?? "Not scored yet")}"` : ""}>${score === null ? "–" : score}</span>`;
