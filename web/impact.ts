// How much care a change needs, as lr impact's agent rated it: on the Analysis tab for the branch,
// on the Split tab for each pull request.

import { AXES, AXIS_NAMES, ratesTip, type Level, type Rating } from "../src/core/chunks.ts";
import type { Evaluation } from "../src/core/model.ts";
import { esc } from "../src/core/html.ts";
import { locationText } from "../src/core/extracts.ts";

const LEVEL_TAG: Record<Level, string> = { low: "good", medium: "warn", high: "bad" };

/** The three levels at a glance, then why each one holds and the code it is based on; `none` when no agent rated it yet. */
export function ratingHTML(r: Rating | null, none: string, note = ""): string {
  if (!r) return `<div class="chunk-rating mut">${esc(none)}</div>`;
  const tags = AXES.map((a) => `<span class="tag ${LEVEL_TAG[r[a].level]}" title="${esc(r[a].why)}">${esc(AXIS_NAMES[a])} · ${esc(r[a].level)}</span>`).join(" ");
  const reasons = AXES.map(
    (a) =>
      `<div class="rating-axis"><b>${esc(AXIS_NAMES[a])}: ${esc(r[a].level)}.</b> ${esc(r[a].why)}${r[a].code
        .map((c) => `<div class="mut"><span class="mono">${esc(locationText(c))}</span> ${esc(c.note)}</div>`)
        .join("")}</div>`,
  ).join("");
  return `<details class="chunk-rating"><summary>${tags}${note}</summary>${reasons}</details>`;
}

/** The branch's impact on the Analysis tab: its rating, and a note when it was rated on an older head than `tip`, where the branch is now. */
export function impactCard(e: Pick<Evaluation, "headSha" | "impact">, tip = e.headSha): string {
  const impact = e.impact ?? null;
  const older = impact && !ratesTip(impact, tip) ? ` <span class="tag warn" title="The branch moved since it was rated: run lr impact to rate it again.">rated at ${esc(impact.headSha.slice(0, 10))}, an older head</span>` : "";
  return `<section class="card"><div class="sect">Impact</div>${ratingHTML(impact?.rating ?? null, "Not rated yet: lr impact gets an agent to rate how much care the change needs.", older)}</section>`;
}
