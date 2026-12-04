// The owner's responses on the Summary page: each point the previous round left, what the owner
// did about it, and what the reviewers of this round made of it. The disputes carry the number
// (C1, C2…) the user refuses them by when asking for the next round.

import type { Evaluation, OwnerResponse, Verdict } from "../src/core/model.ts";
import { verdicts, type VerdictRef } from "../src/core/scores.ts";
import { badge, critName, esc } from "./util.ts";

const VERDICT: Record<Verdict, { label: string; kind: "ok" | "bad" }> = {
  fixed: { label: "fix confirmed", kind: "ok" },
  not_fixed: { label: "not fixed", kind: "bad" },
  agree: { label: "reviewer agrees", kind: "ok" },
  disagree: { label: "reviewer disagrees", kind: "bad" },
};

const WHY: Record<OwnerResponse["reason"], string> = {
  finding: "",
  not_fixed: "its earlier fix was not accepted",
  declined: "you refused its contestation",
};

const text = (s: string) => `<div class="mtext">${esc(s).replace(/\n/g, "<br>")}</div>`;

function verdictHTML(v: VerdictRef): string {
  const k = VERDICT[v.verdict];
  return `<div class="note"><span class="tag ${k.kind}">${k.label}</span><span class="mut mono">${esc(v.agent)}</span>${esc(v.note)}</div>`;
}

function responseHTML(r: OwnerResponse, judged: VerdictRef[], running: boolean): string {
  const p = r.point;
  const status = r.contest ? `<span class="pill k-warn">${r.contest} · disputed</span>` : `<span class="pill k-ok">fixed</span>`;
  const why = WHY[r.reason] ? `<span class="tag warn">${WHY[r.reason]}</span>` : "";
  const verdictsHTML = judged.length
    ? judged.map(verdictHTML).join("")
    : `<div class="mut">${running ? "Reviewers at work." : "No reviewer of this round judges this criterion: not checked."}</div>`;
  return `<details class="resp" id="resp-${esc(r.finding)}"${r.contest || judged.some((v) => v.verdict === "not_fixed" || v.verdict === "disagree") ? " open" : ""}>
    <summary class="finding-h">${status}${badge(p.score, "s")}<span class="chip">${esc(critName(p.criterion))}</span><b>${esc(p.title)}</b>${why}
      <span class="sp"></span><a class="mono mut fid" href="../${p.evaluation}/index.html">${esc(p.id)}</a></summary>
    <div class="resp-b">
      <div class="mut">${esc(p.where)}${p.detail ? `: ${esc(p.detail)}` : ""}</div>
      <div class="resp-o"><span class="mut">The owner</span>${text(r.text)}</div>
      <div class="mnotes">${verdictsHTML}</div>
    </div></details>`;
}

/** The section, or "" on a first round. */
export function responsesHTML(e: Evaluation, running: boolean): string {
  const list = e.responses ?? [];
  const settled = e.settled ?? [];
  if (!list.length && !settled.length) return "";
  const judged = verdicts(e);
  const contests = list.filter((r) => r.contest);
  // A fresh analysis answers no round, but keeps the points closed before it.
  const head =
    e.previous === null || e.previous === undefined
      ? `<h2>Points closed earlier</h2><span class="mut">a fresh analysis: it answers no earlier round</span>`
      : `<h2>Responses to evaluation #${e.previous}</h2><span class="mut">every point it left, fixed or disputed by the owner</span>`;
  return `<section class="card">
    <div class="hrow">${head}</div>
    ${
      contests.length
        ? `<div class="banner k-warn"><span><b>${contests.length === 1 ? "1 contestation" : `${contests.length} contestations`}: ${contests.map((r) => `<a href="#resp-${esc(r.finding)}">${r.contest}</a>`).join(", ")}.</b> When you ask for the next round, name those you refuse: the owner will have to fix them. Those you do not name are accepted.</span></div>`
        : ""
    }
    <div class="resps">${list.map((r) => responseHTML(r, judged.get(r.finding) ?? [], running)).join("")}</div>
    ${
      settled.length
        ? `<details class="settled"><summary class="mut">${settled.length === 1 ? "1 point" : `${settled.length} points`} closed earlier: contestations you accepted</summary>
          ${settled.map((s) => `<div class="note"><span class="mono mut">#${s.evaluation} ${s.contest}</span><span class="chip">${esc(critName(s.point.criterion))}</span><b>${esc(s.point.title)}</b> ${esc(s.text)}</div>`).join("")}</details>`
        : ""
    }
  </section>`;
}
