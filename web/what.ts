// The What it does tab: the task, what the change does and whether it works, for a reader to get it
// at a glance. It is the first tab until a review has run.

import type { EvaluationView, ManifestChange } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { ALL_CRITERIA, contextNotes, evalStatus, lensCriteria } from "../src/core/scores.ts";
import { ownerExtrasHTML, proofsHTML, type ManifestView, type ProofState } from "./manifest.ts";
import { fileUrl, pageHead } from "./shell.ts";
import { esc } from "./util.ts";

const ICON: Record<ManifestChange["kind"], [string, string]> = { added: ["add", "+"], changed: ["mod", "~"], removed: ["del", "−"] };

/** A changed file, linked to its first part on the Code tab when the diff scores it. */
function fileLink(view: EvaluationView, path: string): string {
  const part = view.files.find((f) => f.path === path || f.path.endsWith(`/${path}`))?.parts[0];
  const name = esc(path.split("/").pop() ?? path);
  return part ? `<a href="#code/${esc(part.id)}" title="${esc(path)}">${name}</a>` : `<span title="${esc(path)}">${name}</span>`;
}

/** The changes the owner listed, or the commits when they listed none. */
export function changesHTML(view: EvaluationView): string {
  const changes = view.evaluation.manifest?.changes ?? [];
  if (!changes.length)
    return `<p class="mut">The owner did not say what the change does. Its commits:</p>
      <div class="changes">${view.commits.map((c) => `<div class="chg"><span class="ic mono">·</span><div><b>${esc(c.subject)}</b></div><span class="f mono mut">${esc(c.sha.slice(0, 7))}</span></div>`).join("")}</div>`;
  return `<div class="changes">${changes
    .map((c) => {
      const [cls, sign] = ICON[c.kind];
      return `<div class="chg"><span class="ic ${cls}" title="${c.kind}">${sign}</span><div><b>${esc(c.title)}</b>${c.text ? `<span class="t">${esc(c.text)}</span>` : ""}</div><span class="f mono">${c.files.map((f) => fileLink(view, f)).join(" · ")}</span></div>`;
    })
    .join("")}</div>`;
}

export function whatHTML(data: PageData, open: Map<string, boolean>): string {
  const view = data.view;
  const e = view.evaluation;
  const m = e.manifest ?? null;
  const v: ManifestView = { notes: contextNotes(e), lens: ALL_CRITERIA, open, fileUrl: fileUrl(data) };
  const asked = lensCriteria(e, ALL_CRITERIA);
  const state: ProofState =
    evalStatus(e) === "draft" ? "waiting" : e.criteria.some((c) => asked.includes(c.id) && c.judges.includes("proof")) ? "judged" : "unjudged";
  const ticket = m?.ticket ? (/^https?:\/\//.test(m.ticket) ? `<a href="${esc(m.ticket)}" target="_blank" rel="noopener">${esc(m.ticket)}</a>` : `<span class="mono">${esc(m.ticket)}</span>`) : "";
  return `${pageHead(data, "what")}<main class="page wide">
    ${e.intent || ticket ? `<section class="card"><div class="hrow"><div class="sect">The task</div><span class="sp"></span>${ticket}</div>${e.intent ? `<p class="lead">${esc(e.intent).replace(/\n/g, "<br>")}</p>` : ""}</section>` : ""}
    <div class="grid2">
      <section class="card"><div class="sect">What the change does</div>${changesHTML(view)}</section>
      <section class="card"><div class="sect">Does it work?</div>${proofsHTML(m, v, state)}</section>
    </div>
    ${m ? ownerExtrasHTML(m, v) : ""}
  </main>`;
}

export function renderWhat(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · ${data.project} · LoopReview`;
  app.innerHTML = whatHTML(data, new Map());
  window.scrollTo(0, 0);
}
