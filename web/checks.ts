import type { RoundCheck } from "../src/core/model.ts";
import { CHECK_HOW_HINT, CHECK_HOW_LABEL } from "../src/core/checks.ts";
import { esc } from "./util.ts";

// What a reviewer checked in a round (ADR 0025), as the History shows it under the round. Pure.

export function checksListHTML(checks: RoundCheck[]): string {
  return `<ul class="chks">${checks
    .map(
      (c) =>
        `<li><span class="chow h-${c.how}" title="${esc(CHECK_HOW_HINT[c.how])}">${CHECK_HOW_LABEL[c.how]}</span><span class="cwhat">${esc(c.what)}${
          c.result ? `<span class="cres"> → ${esc(c.result)}</span>` : ""
        }</span></li>`,
    )
    .join("")}</ul>`;
}
