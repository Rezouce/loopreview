// The HTML helpers the evaluation page and the remarks' pages share: escaping, the owner's and
// reviewers' text, and a score in its colour.

import { STATE_LABEL, checkScore, isCheck, isCheckOk, isClosed, type Remark } from "./model.ts";
import { remarkGood, scoreHue } from "./scores.ts";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A short text the owner wrote, with `code` in backticks shown as code. */
export const rich = (s: string) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");

/** A text the owner wrote on several lines, kept on several lines. */
export const lines = (s: string) => rich(s).replace(/\n/g, "<br>");

export const scoreVar = (score: number | null, good?: number) => (score === null ? "--h:0;--sat:0%" : `--h:${Math.round(scoreHue(score, good))}`);

/** A human proof's check: shown or missing, not a score. */
export const checkTag = (shown: boolean, tip?: string) =>
  `<span class="tag ${shown ? "good" : "bad"}${tip ? " tip" : ""}"${tip ? ` title="${esc(tip)}"` : ""}>${shown ? "✓ shown" : "✗ missing"}</span>`;

/** A mark in a score's colour; `tip`, shown on hover, says why. */
const mark = (text: string | number, style: string, extra: string, tip: string | undefined) =>
  `<span class="sc ${extra}${tip ? " tip" : ""}" style="${style}"${tip === undefined ? "" : ` title="${esc(tip)}"`}>${text}</span>`;

/** Verify's check in the place of a score: ✓ or ✗ in its colour; `tip`, shown on hover, says why. */
export const checkBadge = (ok: boolean, extra = "", tip?: string) => mark(ok ? "✓" : "✗", scoreVar(checkScore(ok)), extra, tip || (ok ? "Holds" : "Does not hold"));

/** A remark's score in its colour, or ✗ for verify's: a check has no score. */
export const remarkBadge = (r: Pick<Remark, "score" | "blocking" | "criterion">, extra = "") =>
  isCheck(r) ? checkBadge(isCheckOk(r.score), extra) : badge(r.score, extra, undefined, remarkGood(r));

/** A score in its colour; `tip`, shown on hover, says why. Without one, hovering shows nothing: the score is already in sight. */
export const badge = (score: number | null, extra = "", tip?: string, good?: number) =>
  mark(score === null ? "–" : score, scoreVar(score, good), extra, tip || (score === null ? "Not scored yet" : undefined));

/** The bar at the top of a page: the brand, linking to `home`, then the crumbs, which share one ellipsis on a narrow screen. */
export const topbar = (crumbs: string[], home: string) =>
  `<header class="top"><a class="brand" href="${home}"><span class="logo"></span>LoopReview</a><span class="crumbs">${crumbs.map((c) => `<span class="crumb-sep">/</span>${c}`).join("")}</span></header>`;

/** The colour of a remark's state, the same in the Review tab and on its page. */
export const statusTone = (r: Pick<Remark, "state">) =>
  isClosed(r.state) ? "ok" : r.state === "new" ? "" : r.state === "fixed" || r.state === "disputed" ? "warn" : "bad";

/** A remark's label as a tag: none on verify's. */
export const labelTag = (r: Pick<Remark, "label">) => (r.label ? `<span class="tag lbl">${esc(r.label)}</span>` : "");

/** A remark's state as a tag in its colour. */
export const statusTag = (r: Pick<Remark, "state">) => `<span class="tag ${statusTone(r)}">${esc(STATE_LABEL[r.state])}</span>`;
