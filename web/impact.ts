// The same three axes on the Analysis tab and in each pull request of a split.
import { AXES, AXIS_NAMES, LEVELS, ratesTip, type Level, type Rating } from "../src/core/chunks.ts";
import type { Evaluation } from "../src/core/model.ts";
import { esc, rich } from "../src/core/html.ts";
import { extractHTML } from "../src/core/remark-page.ts";

function meter(level: Level): string {
  const bars = LEVELS.map((_, i) => `<i${i <= LEVELS.indexOf(level) ? ' class="filled"' : ""}></i>`).join("");
  return `<span class="impact-level ${level}"><span aria-hidden="true">${bars}</span>${level}</span>`;
}

/** Keep the check and the reasons visible. Only the supporting code starts folded. */
function ratingHTML(r: Rating): string {
  const rows = AXES.map((a) => {
    const { level, why, code } = r[a];
    return `<details class="impact-axis">
      <summary><b>${AXIS_NAMES[a]}</b>${meter(level)}<span class="impact-why">${rich(why)}</span></summary>
      ${code.map((x) => extractHTML(x)).join("")}
    </details>`;
  }).join("");
  return `<div class="impact">
    <div class="impact-focus"><b><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M7 10l2 2 4-4"/></svg>Check first</b>${rich(r.focus)}</div>
    ${rows}
    <div class="impact-hint mut">Open a row to see the code.</div>
  </div>`;
}

/** A short summary for comparing pull requests without opening each one. */
export function chunkRatingHTML(r: Rating | null, none: string): string {
  if (!r) return `<div class="chunk-rating mut">${esc(none)}</div>`;
  const levels = AXES.map((a) => `<span>${AXIS_NAMES[a]} ${meter(r[a].level)}</span>`).join("");
  return `<details class="chunk-rating"><summary>${levels}</summary>${ratingHTML(r)}</details>`;
}

/** The branch's impact on the Analysis tab: its rating, and a note when it was rated on an older head than `tip`, where the branch is now. */
export function impactCard(e: Pick<Evaluation, "headSha" | "impact">, tip = e.headSha): string {
  const impact = e.impact ?? null;
  const older = impact && !ratesTip(impact, tip) ? `<span class="tag warn" title="The branch moved since it was rated: run lr impact to rate it again.">rated at ${esc(impact.headSha.slice(0, 10))}, an older head</span>` : "";
  const body = impact ? ratingHTML(impact.rating) : '<div class="mut">Not rated yet: lr impact gets an agent to rate how much care the change needs.</div>';
  return `<section class="card"><div class="sect">Impact</div>${older}${body}</section>`;
}
