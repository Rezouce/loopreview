// The HTML helpers the evaluation page and the remarks' pages share: escaping, the owner's and
// reviewers' text, and a score in its colour.

import { STATE_LABEL, type Remark } from "./model.ts";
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

/** The bar at the top of a page: the brand, linking to `home`, then the crumbs, which share one ellipsis on a narrow screen. */
export const topbar = (crumbs: string[], home: string) =>
  `<header class="top"><a class="brand" href="${home}"><span class="logo"></span>LoopReview</a><span class="crumbs">${crumbs.map((c) => `<span class="crumb-sep">/</span>${c}`).join("")}</span></header>`;

/** The colour of a remark's state, the same in the Review tab and on its page: none while new, amber while its reviewer or the user is to judge it, red when refused, green once closed. */
export const statusTone = (r: Pick<Remark, "open" | "state">) =>
  !r.open ? "ok" : r.state === "new" ? "" : r.state === "fixed" || r.state === "disputed" ? "warn" : "bad";

/** A remark's state as a tag in its colour. */
export const statusTag = (r: Pick<Remark, "open" | "state">) => `<span class="tag ${statusTone(r)}">${esc(STATE_LABEL[r.state])}</span>`;
