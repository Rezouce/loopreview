// The Request tab: the request as it was made, where the change departs from it, and the
// verifications with what Acceptance saw running each one. A reader knows at a glance what was
// asked, what was done and whether it works. It is the first tab until the detailed review has run.

import type { ManifestVerification, Requirement, VerificationRun } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { ACCEPTANCE } from "../src/core/model.ts";
import { acceptanceAgents, acceptanceStatus, ALL_CRITERIA, contextNotes, MAX_SCORE, overall, partScore, verdicts } from "../src/core/scores.ts";
import { item, mediaFile, mediaPair, ownerExtrasHTML, rich, scoreBadge, type ManifestView } from "./manifest.ts";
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

/** What was done: as asked, or each deviation with why, scored by Acceptance on whether it holds. */
function doneCard(data: PageData, v: ManifestView): string {
  const m = data.view.evaluation.manifest;
  if (!m) return "";
  const body = m.deviations.length
    ? m.deviations.map((d) => item(v, `deviation:${d.id}`, d.what, "", `<div class="crow"><span class="lk">Why</span><div>${rich(d.why)}</div></div>`)).join("")
    : `<p class="asked"><span class="ok">✓</span> Done as requested: the owner reports no deviation.</p>`;
  return `<section class="card"><div class="sect">What was done</div>${body}</section>`;
}

const RUN: Record<VerificationRun["result"], [string, string]> = { pass: ["good", "✓ passed"], fail: ["bad", "✗ failed"], not_run: ["warn", "not run"] };

/** One verification: what it shows, how to run it and what to expect; then what Acceptance saw running it. */
function verificationHTML(x: ManifestVerification, v: ManifestView, run: VerificationRun | undefined, waiting: string): string {
  const notes = v.notes.get(`verification:${x.id}`) ?? [];
  const score = partScore(notes, ALL_CRITERIA);
  const status = run ? `<span class="tag ${RUN[run.result][0]}">${RUN[run.result][1]}</span>` : `<span class="st claimed">${waiting}</span>`;
  // Below 10, Acceptance's note says what to fix: it is read here, not on hover.
  const why = score !== null && score < MAX_SCORE ? notes.map((n) => n.note).filter(Boolean) : [];
  const evidence = run
    ? `${run.media.length ? `<div class="mmedia">${run.media.map((name) => mediaFile(v, name, x.shows)).join("")}</div>` : ""}${run.output ? `<pre class="out">${esc(run.output)}</pre>` : ""}`
    : "";
  return `<div class="proof"><div class="proof-h">${scoreBadge(notes)}${status}<b>${rich(x.shows)}</b></div>
    ${why.length ? `<div class="vnote">${why.map(rich).join("<br>")}</div>` : ""}
    <div class="look"><span class="lk">How</span><pre class="how">${esc(x.how)}</pre></div>
    <div class="look"><span class="lk">Expect</span><span>${rich(x.expect)}</span></div>
    ${evidence}</div>`;
}

/** What the request asks, as Acceptance split it: each thing, the verification that shows it, and whether Acceptance saw it working. */
function requirementsHTML(reqs: Requirement[], shows: Map<string, string>): string {
  if (!reqs.length) return "";
  const row = (q: Requirement) => {
    const by = q.verification ? (shows.get(q.verification) ?? q.verification) : "no verification";
    return `<li class="${q.shown ? "shown" : "missing"}"><span class="rq">${q.shown ? "✓" : "✗"}</span><div>${rich(q.asks)} <span class="mut">· ${rich(by)}</span>${q.shown || !q.note ? "" : `<div class="mut">${rich(q.note)}</div>`}</div></li>`;
  };
  return `<ul class="reqs">${reqs.map(row).join("")}</ul>`;
}

/** The verifications: whether they cover the request, then each one with its run. */
function verificationsCard(data: PageData, v: ManifestView): string {
  const e = data.view.evaluation;
  const m = e.manifest;
  if (!m?.verifications.length)
    return `<section class="card"><div class="sect">Verifications</div><div class="verif none"><span class="sc s skip">!</span><div><b>No verification</b><div class="mut">Nothing says how to check that the change works.</div></div></div></section>`;
  const runs = new Map(e.agents.flatMap((a) => (a.criteria.includes(ACCEPTANCE) ? (a.result?.runs ?? []) : [])).map((r) => [r.verification, r] as const));
  const status = acceptanceStatus(e);
  const waiting = status === "none" ? "not run yet" : status === "running" ? "running" : "not run";
  const coverage = v.notes.get("coverage:request") ?? [];
  const cscore = partScore(coverage, ALL_CRITERIA);
  const gap = cscore !== null && cscore < MAX_SCORE ? coverage.map((n) => n.note).filter(Boolean) : [];
  const reqs = acceptanceAgents(e).flatMap((a) => a.result?.requirements ?? []);
  const shows = new Map(m.verifications.map((x) => [x.id, x.shows] as const));
  return `<section class="card"><div class="hrow"><div class="sect">Verifications</div><span class="sp"></span>${cscore !== null ? `<span class="jobv"><span class="mut">Cover the request</span>${scoreBadge(coverage)}</span>` : ""}</div>
    ${gap.length ? `<div class="vnote">${gap.map(rich).join("<br>")}</div>` : ""}
    ${requirementsHTML(reqs, shows)}
    <div class="proofs">${m.verifications.map((x) => verificationHTML(x, v, runs.get(x.id), waiting)).join("")}</div></section>`;
}

const VERDICT: Record<string, string> = { fixed: "fix accepted", not_fixed: "not fixed", agree: "agrees", disagree: "disagrees" };

/** The owner's contestations of Acceptance's points: the owner's reason and Acceptance's answer. Agreed ones are closed; the others go on. */
function contestedCard(data: PageData): string {
  const e = data.view.evaluation;
  const list = (e.responses ?? []).filter((r) => r.contest && r.point.criterion === ACCEPTANCE);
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
    <p class="mut hint">Agreed: closed. Disagreed: the owner answers again in the next round. You can settle one when you ask for it: refuse it (the owner fixes it) or accept it.</p></section>`;
}

export function requestHTML(data: PageData, open: Map<string, boolean>): string {
  const e = data.view.evaluation;
  const m = e.manifest ?? null;
  const v: ManifestView = { notes: contextNotes(e), lens: ALL_CRITERIA, open, fileUrl: fileUrl(data) };
  return `${pageHead(data, "request")}<main class="page">
    ${requestCard(data, v)}
    ${doneCard(data, v)}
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
