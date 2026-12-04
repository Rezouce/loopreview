// The What it does tab: the task, the verifications that show whether the change works, then what
// the change does, folded, each entry with the choice made for it. A reader gets it at a glance.
// It is the first tab until a review has run.

import type { EvaluationView, ManifestChange } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { ALL_CRITERIA, contextNotes, evalStatus, lensCriteria } from "../src/core/scores.ts";
import { item, ownerExtrasHTML, proofsHTML, text, type ManifestView, type ProofState } from "./manifest.ts";
import { fileUrl, pageHead } from "./shell.ts";
import { esc, plural } from "./util.ts";

const ICON: Record<ManifestChange["kind"], [string, string]> = { added: ["add", "+"], changed: ["mod", "~"], removed: ["del", "−"] };

/** A changed file, linked to its first part on the Code tab when the diff scores it. */
function fileLink(view: EvaluationView, path: string): string {
  const part = view.files.find((f) => f.path === path || f.path.endsWith(`/${path}`))?.parts[0];
  return part ? `<a href="#code/${esc(part.id)}">${esc(path)}</a>` : `<span>${esc(path)}</span>`;
}

/** One change: its title on a line, then what it does and why, its files, the options weighed and the agents' notes. */
function changeHTML(view: EvaluationView, v: ManifestView, c: ManifestChange): string {
  const [cls, sign] = ICON[c.kind];
  const options = c.options.length
    ? `<ul class="mopts">${c.options.map((o) => `<li${o === c.choice ? ' class="on"' : ""}>${esc(o)}${o === c.choice ? ' <span class="mut">(chosen)</span>' : ""}</li>`).join("")}</ul>`
    : "";
  const files = c.files.length ? `<div class="cfiles mono">${c.files.map((f) => fileLink(view, f)).join(" · ")}</div>` : "";
  return item(v, `change:${c.id}`, c.title, "", `${text(c.text)}${options}${files}`, `<span class="ic ${cls}" title="${c.kind}">${sign}</span>`);
}

/** What the change does: the owner's changes, or the commits when they listed none. */
export function changesHTML(view: EvaluationView, v: ManifestView): string {
  const changes = view.evaluation.manifest?.changes ?? [];
  if (!changes.length)
    return `<p class="mut">The owner did not say what the change does. Its commits:</p>
      <ul class="commits">${view.commits.map((c) => `<li><span class="mono mut">${esc(c.sha.slice(0, 7))}</span> ${esc(c.subject)}</li>`).join("")}</ul>`;
  return `<div class="changes">${changes.map((c) => changeHTML(view, v, c)).join("")}</div>`;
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
  const n = m?.changes.length || view.commits.length;
  return `${pageHead(data, "what")}<main class="page">
    ${e.intent || ticket ? `<section class="card"><div class="hrow"><div class="sect">The task</div><span class="sp"></span>${ticket}</div>${e.intent ? `<p class="lead">${esc(e.intent).replace(/\n/g, "<br>")}</p>` : ""}</section>` : ""}
    <section class="card"><div class="sect">Verifications</div>${proofsHTML(m, v, state)}</section>
    <details class="card fold" data-item="changes"${open.get("changes") ? " open" : ""}>
      <summary class="hrow"><span class="sect">What the change does</span><span class="mut">${m?.changes.length ? plural(n, "change") : plural(n, "commit")}</span></summary>
      ${changesHTML(view, v)}
    </details>
    ${m ? ownerExtrasHTML(m, v) : ""}
  </main>`;
}

export function renderWhat(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · ${data.project} · LoopReview`;
  app.innerHTML = whatHTML(data, new Map());
  window.scrollTo(0, 0);
}
