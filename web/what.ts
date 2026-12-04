// The What it does tab: the task, the verifications that show whether the change works, then what
// the change does, folded, each entry with what was there before, the choice made and the risk run.
// A reader gets it at a glance. It is the first tab until a review has run.

import type { EvaluationView, ManifestChange } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { JOB } from "../src/core/model.ts";
import { ALL_CRITERIA, contextNotes, GOOD_SCORE, jobStatus, overall, partScore } from "../src/core/scores.ts";
import { item, mediaPair, ownerExtrasHTML, proofsHTML, rich, scoreBadge, type ManifestView, type ProofState } from "./manifest.ts";
import { fileUrl, pageHead } from "./shell.ts";
import { badge, esc, plural } from "./util.ts";

const ICON: Record<ManifestChange["kind"], [string, string]> = { added: ["add", "+"], changed: ["mod", "~"], removed: ["del", "−"] };

/** A changed file, linked to its first part on the Code tab when the diff scores it. */
function fileLink(view: EvaluationView, path: string): string {
  const part = view.files.find((f) => f.path === path || f.path.endsWith(`/${path}`))?.parts[0];
  return part ? `<a href="#code/${esc(part.id)}">${esc(path)}</a>` : `<span>${esc(path)}</span>`;
}

/**
 * One change: what the reader sees now on a line, with a ⚠ when it runs a risk and the state of
 * the proofs that show it working; opened, what was there before, why, the options, the risk and its files.
 */
function changeHTML(view: EvaluationView, v: ManifestView, c: ManifestChange): string {
  const [cls, sign] = ICON[c.kind];
  const proofs = view.evaluation.manifest?.proofs.filter((p) => p.proves.includes(c.id)) ?? [];
  // A proof the owner attached is only a claim until an agent scores it: grey, then green or red.
  const scores = proofs.map((p) => partScore(v.notes.get(`proof:${p.id}`) ?? [], ALL_CRITERIA)).filter((s): s is number => s !== null);
  const worst = scores.length ? Math.min(...scores) : null;
  const [pcls, plabel] = worst === null ? ["", "proof"] : worst < GOOD_SCORE ? ["bad", "✗ proof fails"] : ["good", "✓ proved"];
  const tags =
    (c.risk ? `<span class="tag ${c.risk.level === "breaking" ? "bad" : "warn"}" title="${esc(c.risk.text)}">⚠ ${esc(c.risk.level)}</span>` : "") +
    (proofs.length ? `<span class="tag${pcls ? ` ${pcls}` : ""}" title="${esc(proofs.map((p) => p.claim).join("\n"))}">${plabel}</span>` : "");
  const row = (label: string, html: string) => (html ? `<div class="crow"><span class="lk">${label}</span><div>${html}</div></div>` : "");
  const options = c.options.length
    ? `<ul class="mopts">${c.options.map((o) => `<li${o === c.choice ? ' class="on"' : ""}>${rich(o)}${o === c.choice ? ' <span class="mut">(chosen)</span>' : ""}</li>`).join("")}</ul>`
    : "";
  const body =
    row("Before", c.before && rich(c.before)) +
    row("Why", c.why && rich(c.why)) +
    row("Options", options) +
    row(c.risk ? `⚠ ${esc(c.risk.level)}` : "", c.risk ? rich(c.risk.text) : "") +
    row("Proved by", proofs.map((p) => rich(p.claim)).join("<br>")) +
    row("Files", c.files.length ? `<div class="cfiles mono">${c.files.map((f) => fileLink(view, f)).join(" · ")}</div>` : "");
  return item(v, `change:${c.id}`, c.now, tags, body, `<span class="ic ${cls}" title="${c.kind}">${sign}</span>`);
}

/** What the change does: the owner's changes, or the commits when they listed none. */
export function changesHTML(view: EvaluationView, v: ManifestView): string {
  const changes = view.evaluation.manifest?.changes ?? [];
  if (!changes.length)
    return `<p class="mut">The owner did not say what the change does. Its commits:</p>
      <ul class="commits">${view.commits.map((c) => `<li><span class="mono mut">${esc(c.sha.slice(0, 7))}</span> ${esc(c.subject)}</li>`).join("")}</ul>`;
  return `<div class="changes">${changes.map((c) => changeHTML(view, v, c)).join("")}</div>`;
}

/** Does the job's verdict on the task: not run, at work, or its score with its reason on hover. */
function jobVerdict(data: PageData): string {
  const e = data.view.evaluation;
  if (!e.criteria.some((c) => c.id === JOB)) return "";
  const status = jobStatus(e);
  if (status !== "done") return `<span class="st claimed">Does the job · ${status === "none" ? "not checked yet" : "at work"}</span>`;
  const score = overall(e)[JOB] ?? null;
  const why = e.agents.flatMap((a) => (a.criteria.includes(JOB) ? (a.result?.summary.filter((s) => s.criterion === JOB) ?? []) : [])).sort((a, b) => a.score - b.score)[0]?.summary;
  return `<span class="jobv"><span class="mut">Does the job</span>${badge(score, "", why ? `Does the job ${score}/10: ${why}` : undefined)}</span>`;
}

/** The task: its goal, its points (each with Does the job's score, the reason on hover) and its picture; the intent as one text for older evaluations. */
function taskHTML(data: PageData, v: ManifestView): string {
  const e = data.view.evaluation;
  const m = e.manifest ?? null;
  const ticket = m?.ticket ? (/^https?:\/\//.test(m.ticket) ? `<a href="${esc(m.ticket)}" target="_blank" rel="noopener">${esc(m.ticket)}</a>` : `<span class="mono">${esc(m.ticket)}</span>`) : "";
  const t = m?.task;
  const media = t?.media ? m!.media.find((x) => x.id === t.media) : undefined;
  const scored = (key: string, bullet = "") => scoreBadge(v.notes.get(key) ?? []) || bullet;
  const body = t
    ? `<p class="goal">${t.points.length ? "" : scored("task:goal")}${rich(t.goal)}</p>${
        t.points.length ? `<ul class="points">${t.points.map((p, i) => `<li>${scored(`task:${i + 1}`, `<span class="bul">•</span>`)}<span>${rich(p)}</span></li>`).join("")}</ul>` : ""
      }${media ? mediaPair(v, media) : ""}`
    : e.intent
      ? `<p class="lead">${esc(e.intent).replace(/\n/g, "<br>")}</p>`
      : "";
  if (!body && !ticket) return "";
  return `<section class="card"><div class="hrow"><div class="sect">The task</div><span class="sp"></span>${ticket}${jobVerdict(data)}</div>${body}</section>`;
}

export function whatHTML(data: PageData, open: Map<string, boolean>): string {
  const view = data.view;
  const e = view.evaluation;
  const m = e.manifest ?? null;
  const v: ManifestView = { notes: contextNotes(e), lens: ALL_CRITERIA, open, fileUrl: fileUrl(data) };
  // The proofs wait for Does the job; on an older evaluation, for a criterion that judges them.
  const asked = new Set(e.agents.flatMap((a) => a.criteria));
  const state: ProofState = !e.agents.length ? "waiting" : e.criteria.some((c) => asked.has(c.id) && c.judges.includes("proof")) ? "judged" : "unjudged";
  const n = m?.changes.length || view.commits.length;
  return `${pageHead(data, "what")}<main class="page">
    ${taskHTML(data, v)}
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
