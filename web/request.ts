// The Request tab: the request as it was made, where the change departs from it, and the
// verifications with what Acceptance saw running each one. A reader knows at a glance what was
// asked, where the change departs from it and whether it works. It is the first tab until the
// detailed review has run.

import type { ManifestVerification, VerificationRun } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { ACCEPTANCE } from "../src/core/model.ts";
import { acceptanceRuns, acceptanceStatus, unconfirmed, ALL_CRITERIA, contextNotes, MAX_SCORE, openContests, overall, partScore, verdicts } from "../src/core/scores.ts";
import { item, mediaFile, mediaPair, ownerExtrasHTML, rich, scoreBadge, tag, type ManifestView } from "./manifest.ts";
import { fileUrl, pageHead } from "./shell.ts";
import { badge, esc } from "./util.ts";

/** Acceptance's verdict: not run, at work, or its score with its reason on hover. */
function verdict(data: PageData): string {
  const e = data.view.evaluation;
  if (!e.criteria.some((c) => c.id === ACCEPTANCE)) return "";
  const status = acceptanceStatus(e);
  if (status !== "done") return `<span class="st claimed">Acceptance · ${status === "none" ? "not run yet" : "at work"}</span>`;
  const score = overall(e)[ACCEPTANCE] ?? null;
  const why = e.agents.flatMap((a) => (a.criteria.includes(ACCEPTANCE) ? (a.result?.summary.filter((s) => s.criterion === ACCEPTANCE) ?? []) : [])).sort((a, b) => a.score - b.score)[0]?.summary;
  return `<span class="jobv"><span class="mut">Acceptance</span>${badge(score, "", why || undefined)}</span>`;
}

/** The request as it was made, with the link to where it was made; the intent alone for an evaluation without a manifest. */
function requestCard(data: PageData, v: ManifestView): string {
  const e = data.view.evaluation;
  const r = e.manifest?.request;
  const text = r?.text || e.intent;
  const link = r?.link ? (/^https?:\/\//.test(r.link) ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.link)}</a>` : `<span class="mono">${esc(r.link)}</span>`) : "";
  const media = r?.media ? e.manifest!.media.find((x) => x.id === r.media) : undefined;
  return `<section class="card"><div class="hrow"><div class="sect">The request</div><span class="sp"></span>${verdict(data)}</div>
    ${text ? `<p class="lead">${rich(text).replace(/\n/g, "<br>")}</p>` : `<p class="mut">The owner did not say what was asked.</p>`}${link ? `<div class="rlink mut">From ${link}</div>` : ""}${media ? mediaPair(v, media) : ""}</section>`;
}

/** Deviations: none (done as asked), or each one with why, scored by Acceptance on whether it holds. */
function deviationsCard(data: PageData, v: ManifestView): string {
  const m = data.view.evaluation.manifest;
  if (!m) return "";
  // A deviation that rests on an agreement Acceptance could not check waits for the user: it is not scored.
  const toConfirm = unconfirmed(data.view.evaluation);
  const row = (label: string, text: string) => `<div class="crow"><span class="lk">${label}</span><div>${rich(text)}</div></div>`;
  const body = m.deviations.length
    ? m.deviations
        .map((d) =>
          item(v, `deviation:${d.id}`, d.what, toConfirm.has(d.id) ? tag("to confirm by you", "warn") : "", `${lowNote(v, `deviation:${d.id}`)}${row("Why", d.why)}${d.agreed ? row("Agreed", d.agreed) : ""}`),
        )
        .join("")
    : `<p class="asked"><span class="ok">✓</span> Done as requested: the owner reports no deviation.</p>`;
  return `<section class="card"><div class="sect">Deviations</div>${body}</section>`;
}

/** Below 10, Acceptance's note says what to fix: it is read on the page, not on hover. */
function lowNote(v: ManifestView, key: string): string {
  const notes = v.notes.get(key) ?? [];
  const score = partScore(notes, ALL_CRITERIA);
  const why = score !== null && score < MAX_SCORE ? notes.map((n) => n.note).filter(Boolean) : [];
  return why.length ? `<div class="vnote">${why.map(rich).join("<br>")}</div>` : "";
}

const RUN: Record<VerificationRun["result"], [string, string]> = { pass: ["good", "✓ passed"], fail: ["bad", "✗ failed"], not_run: ["warn", "not run"] };

/** One verification: what it shows, how to run it and what to expect; then what Acceptance saw running it. */
function verificationHTML(x: ManifestVerification, v: ManifestView, run: VerificationRun | undefined, waiting: string): string {
  const notes = v.notes.get(`verification:${x.id}`) ?? [];
  const status = run ? `<span class="tag ${RUN[run.result][0]}">${RUN[run.result][1]}</span>` : `<span class="st claimed">${waiting}</span>`;
  const evidence = run
    ? `${run.media.length ? `<div class="mmedia">${run.media.map((name) => mediaFile(v, name, x.shows)).join("")}</div>` : ""}${run.output ? `<pre class="out">${esc(run.output)}</pre>` : ""}`
    : "";
  return `<div class="proof"><div class="proof-h">${scoreBadge(notes)}${status}<b>${rich(x.shows)}</b></div>
    ${lowNote(v, `verification:${x.id}`)}
    <div class="look"><span class="lk">How</span><pre class="how">${esc(x.how)}</pre></div>
    <div class="look"><span class="lk">Expect</span><span>${rich(x.expect)}</span></div>
    ${x.files.length ? `<div class="look"><span class="lk">Files</span><span>${x.files.map((f) => `<a href="${esc(v.fileUrl(f))}" download>${esc(f)}</a>`).join(" ")}</span></div>` : ""}
    ${evidence}</div>`;
}

/** The verifications: whether they cover the request, then each one with its run. */
function verificationsCard(data: PageData, v: ManifestView): string {
  const e = data.view.evaluation;
  const m = e.manifest;
  if (!m?.verifications.length)
    return `<section class="card"><div class="sect">Verifications</div><div class="verif none"><span class="sc s skip">!</span><div><b>No verification</b><div class="mut">Nothing says how to check that the change works.</div></div></div></section>`;
  const runs = acceptanceRuns(e);
  const status = acceptanceStatus(e);
  const waiting = status === "none" ? "not run yet" : status === "running" ? "running" : "not run";
  const coverage = v.notes.get("coverage:request") ?? [];
  const cscore = partScore(coverage, ALL_CRITERIA);
  const gap = cscore !== null && cscore < MAX_SCORE ? coverage.map((n) => n.note).filter(Boolean) : [];
  return `<section class="card"><div class="hrow"><div class="sect">Verifications</div><span class="sp"></span>${cscore !== null ? `<span class="jobv"><span class="mut">Cover the request</span>${scoreBadge(coverage)}</span>` : ""}</div>
    ${gap.length ? `<div class="vnote">${gap.map(rich).join("<br>")}</div>` : ""}
    <div class="proofs">${m.verifications.map((x) => verificationHTML(x, v, runs.get(x.id), waiting)).join("")}</div></section>`;
}

const VERDICT: Record<string, string> = { fixed: "fix accepted", not_fixed: "not fixed", agree: "agrees", disagree: "disagrees" };

/** The owner's contestations of Acceptance's points: the owner's reason and Acceptance's answer. Agreed ones are closed; the others go on. */
function contestedCard(data: PageData): string {
  const e = data.view.evaluation;
  const list = openContests(e, true);
  if (!list.length) return "";
  const judged = verdicts(e);
  const row = (r: (typeof list)[number]) => {
    const vs = judged.get(r.finding) ?? [];
    const answer = vs.length ? vs.map((x) => `<div class="crow"><span class="lk">Acceptance ${VERDICT[x.verdict]}</span><div>${rich(x.note)}</div></div>`).join("") : `<div class="crow"><span class="lk">Acceptance</span><div class="mut">not checked yet</div></div>`;
    return `<div class="contest"><div class="proof-h"><span class="pill k-warn">${esc(r.contest!)}</span><b>${rich(r.point.title)}</b></div>
      <div class="crow"><span class="lk">Point</span><div>${rich(r.point.detail)}</div></div>
      <div class="crow"><span class="lk">The owner</span><div>${rich(r.text)}</div></div>${answer}</div>`;
  };
  return `<section class="card"><div class="sect">Contested by the owner</div>${list.map(row).join("")}
    <p class="mut hint">Acceptance did not agree: the owner answers again in the next round, unless you settle it when you ask for it: refuse it (the owner fixes it) or accept it.</p></section>`;
}

export function requestHTML(data: PageData, open: Map<string, boolean>): string {
  const e = data.view.evaluation;
  const m = e.manifest ?? null;
  const v: ManifestView = { notes: contextNotes(e), lens: ALL_CRITERIA, open, fileUrl: fileUrl(data) };
  return `${pageHead(data, "request")}<main class="page">
    ${requestCard(data, v)}
    ${deviationsCard(data, v)}
    ${verificationsCard(data, v)}
    ${contestedCard(data)}
    ${m ? ownerExtrasHTML(m, v) : ""}
  </main>`;
}

export function renderRequest(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · ${data.project} · LoopReview`;
  app.innerHTML = requestHTML(data, new Map());
  window.scrollTo(0, 0);
}
