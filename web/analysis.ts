// The Analysis tab: the owner's manifest with verify's verdicts and what it saw running the
// evidence, and the branch's impact. It is the first tab until the detailed review has run.

import type { Evaluation, EvidenceRun, Manifest, ManifestEvidence } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { hasAnalysis, isCheckOk, scriptShownName, VERIFY } from "../src/core/model.ts";
import { checkBadge, checkTag, esc, lines, rich } from "../src/core/html.ts";
import { evidenceFor, provedTexts } from "../src/core/manifest.ts";
import { remarkHref } from "../src/core/remark-page.ts";
import { verifyWaiting, VERIFY_WAITING, verifyRuns, verifyStatus, unconfirmed, contextNotes, itemOk, overall, latest } from "../src/core/scores.ts";
import { lastResponse, userAcceptedItems, waitingFor } from "../src/core/remarks.ts";
import { acceptedTag, item, itemCheck, mediaFile, mediaPair, ownerExtrasHTML, tag, type ManifestView } from "./manifest.ts";
import { fileUrl, pageHead } from "./shell.ts";
import { flash } from "./util.ts";
import { impactCard } from "./impact.ts";

/** Verify's verdict on the latest analysis and commits: not run, at work, or its latest pass's check (✓ or ✗) with its reason on hover. */
function verdict(all: Evaluation): string {
  if (!all.criteria.some((c) => c.id === VERIFY)) return "";
  const waiting = verifyWaiting(all);
  if (waiting) return `<span class="st claimed">Verify · ${waiting}</span>`;
  const e = latest(all);
  const score = overall(e)[VERIFY] ?? null;
  const why = e.agents.flatMap((a) => (a.criteria.includes(VERIFY) ? (a.result?.summary.filter((s) => s.criterion === VERIFY) ?? []) : [])).sort((a, b) => a.score - b.score)[0]?.summary;
  return `<span class="jobv"><span class="mut">Verify</span>${score === null ? "" : checkBadge(isCheckOk(score), "", why || undefined)}</span>`;
}

const row = (label: string, text: string) => `<div class="crow"><span class="lk">${label}</span><div>${lines(text)}</div></div>`;

/** On a ✗, verify's notes say what to fix: they are read on the page, not on hover. */
function lowNote(v: ManifestView, key: string): string {
  const notes = v.notes.get(key) ?? [];
  const why = itemOk(notes) === false ? notes.filter((n) => n.note) : [];
  return why.length ? `<div class="vnote">${why.map((n) => rich(n.note)).join("<br>")}</div>` : "";
}

/** The intent: the request as it was made, why the change exists, its context; and whether the criteria cover it. The intent alone for an evaluation without a manifest. */
function intentCard(data: PageData, v: ManifestView): string {
  const e = data.view.evaluation;
  const intent = e.manifest?.intent;
  const text = intent?.request || e.intent;
  const link = intent?.link ? (/^https?:\/\//.test(intent.link) ? `<a href="${esc(intent.link)}" target="_blank" rel="noopener">${esc(intent.link)}</a>` : `<span class="mono">${esc(intent.link)}</span>`) : "";
  const media = intent?.media ? e.manifest!.media.find((x) => x.id === intent.media) : undefined;
  const coverage = v.notes.get("coverage:intent") ?? [];
  const covered = coverage.length ? `<span class="jobv"><span class="mut">Criteria cover it</span>${itemCheck(coverage)}${acceptedTag(v, "coverage:intent")}</span>` : "";
  return `<section class="card"><div class="hrow"><div class="sect">Intent</div><span class="sp"></span>${covered}${hasAnalysis(e) ? verdict(e) : ""}</div>
    ${text ? `<p class="lead">${lines(text)}</p>` : `<p class="mut">${hasAnalysis(e) ? "The owner did not say what was asked." : "No analysis of this branch yet: the reviewers judge the changes against the base alone. Write a manifest (<code>lr help manifest</code>) and record it with <code>lr analyze --manifest</code>: this tab then shows what was asked and how to check it."}</p>`}${link ? `<div class="rlink mut">From ${link}</div>` : ""}${media ? mediaPair(v, media) : ""}
    ${intent?.why ? row("Why", intent.why) : ""}${intent?.context ? row("Context", intent.context) : ""}
    ${lowNote(v, "coverage:intent")}</section>`;
}

const RUN: Record<EvidenceRun["result"], [string, string]> = { pass: ["good", "✓ passed"], fail: ["bad", "✗ failed"], not_run: ["warn", "not run"] };

/** Where verify is with an evidence item: its run's result, or that it has not run it yet. */
interface RunState {
  runs: Map<string, EvidenceRun>;
  waiting: string;
}

const runTag = (run: EvidenceRun | undefined, s: RunState) => (run ? `<span class="tag ${RUN[run.result][0]}">${RUN[run.result][1]}</span>` : `<span class="st claimed">${s.waiting}</span>`);

/** What verify saw running an evidence item: its screenshots and output, and the script that makes them again. */
const runHTML = (v: ManifestView, run: EvidenceRun | undefined, alt: string) =>
  run
    ? `${run.media.length ? `<div class="mmedia">${run.media.map((name) => mediaFile(v, name, alt)).join("")}</div>` : ""}${run.output ? `<pre class="out">${esc(run.output)}</pre>` : ""}${
        run.script?.length ? `<div class="look"><span class="lk">Script</span><span>${run.script.map((f) => `<a href="${esc(v.fileUrl(f))}" download>${esc(scriptShownName(f))}</a>`).join(" ")}</span></div>` : ""
      }`
    : "";

const evidenceAnchor = (id: string) => `evidence-${id}`;

/** The evidence that proves a criterion or an invariant, each with its run's result: its output and screenshots show once, under Evidence. */
function provedBy(m: Manifest, id: string, s: RunState): string {
  return `<div class="proofs">${evidenceFor(m, id)
    .map((x) => `<div class="proof"><div class="proof-h">${runTag(s.runs.get(x.id), s)}<span class="mut">Evidence expects</span><a href="#analysis" data-goto="${esc(evidenceAnchor(x.id))}"><b>${rich(x.expect)}</b></a></div></div>`)
    .join("")}</div>`;
}

/** Whether verify saw a criterion's human proof: ✓ shown, ✗ missing with what to make, or nothing before it checked. */
function proofCheck(v: ManifestView, id: string, shown: boolean | null): string {
  const notes = v.notes.get(`proof:${id}`) ?? [];
  if (shown === null) return "";
  const why = shown ? "" : notes.filter((n) => n.note).map((n) => rich(n.note)).join("<br>");
  return `<div class="proof"><div class="proof-h">${checkTag(shown)}<span class="mut">${shown ? "Shown on the page" : "No human proof"}</span>${acceptedTag(v, `proof:${id}`)}</div>${why ? `<div class="vnote">${why}</div>` : ""}</div>`;
}

/** The acceptance criteria: how we know the change is done, each with its human proof and the evidence that proves it. */
function criteriaCard(m: Manifest, v: ManifestView, s: RunState): string {
  const body = m.acceptance_criteria
    .map((c) => {
      const proof = itemOk(v.notes.get(`proof:${c.id}`) ?? []);
      return item(v, `acceptance_criterion:${c.id}`, c.what, proof === false ? checkTag(false) : "", `${lowNote(v, `acceptance_criterion:${c.id}`)}${proofCheck(v, c.id, proof)}${provedBy(m, c.id, s)}`);
    })
    .join("");
  return `<section class="card"><div class="sect">Acceptance criteria</div>${body}</section>`;
}

/** The invariants: what the change must not break, each with the evidence that proves it still holds. */
function invariantsCard(m: Manifest, v: ManifestView, s: RunState): string {
  const body = m.invariants.length
    ? m.invariants.map((x) => item(v, `invariant:${x.id}`, x.what, "", `${lowNote(v, `invariant:${x.id}`)}${x.why ? row("Why", x.why) : ""}${provedBy(m, x.id, s)}`)).join("")
    : `<p class="mut">The owner names nothing the change must keep working.</p>`;
  return `<section class="card"><div class="sect">Invariants</div>${body}</section>`;
}

const TO_CONFIRM = tag("to confirm by you", "warn");

/** Why an item waits for the user, and how they answer: the page is static, the agent records the answer in the manifest. */
const confirmNote = (why: string) => `<div class="vnote">${esc(why)} Tell the agent that wrote the analysis whether it is true: it records your answer and changes what rests on it.</div>`;

/** The assumptions: what the owner takes for true about the users or the domain; verify checks what backs each, and leaves one nothing backs to the user. */
function assumptionsCard(m: Manifest, v: ManifestView, toConfirm: Set<string>): string {
  const body = m.assumptions.length
    ? m.assumptions
        .map((x) => {
          const key = `assumption:${x.id}`;
          const confirm = toConfirm.has(key);
          const unbacked = x.source ? "Its source does not show it, and nothing else in the branch or the request backs it" : "Nothing in the branch or the request backs it";
          const why = confirm ? confirmNote(`${unbacked}: the change may miss its users if it is false.`) : lowNote(v, key);
          return item(v, key, x.what, confirm ? TO_CONFIRM : "", `${why}${x.source ? row("Source", x.source) : ""}`, { toConfirm: confirm });
        })
        .join("")
    : `<p class="mut">The owner states no assumption about the users or the domain.</p>`;
  return `<section class="card"><div class="sect">Assumptions</div>${body}</section>`;
}

/** The decisions: each choice with why, those that depart from the intent marked; verify checks whether each holds. */
function decisionsCard(m: Manifest, v: ManifestView, toConfirm: Set<string>): string {
  // A departure that rests on an agreement verify could not check waits for the user: verify does not check it.
  const body = m.decisions.length
    ? m.decisions
        .map((d) => {
          const confirm = toConfirm.has(`decision:${d.id}`);
          const tags = (d.departs ? tag("departs from the intent", "warn") : "") + (confirm ? TO_CONFIRM : "");
          const why = confirm ? confirmNote("Its reason is the requester's agreement, and nothing shows they agreed.") : lowNote(v, `decision:${d.id}`);
          return item(v, `decision:${d.id}`, d.what, tags, `${why}${row("Why", d.why)}${d.agreed ? row("Agreed", d.agreed) : ""}`, { toConfirm: confirm });
        })
        .join("")
    : `<p class="asked"><span class="ok">✓</span> Done as requested: the owner reports no decision of their own.</p>`;
  return `<section class="card"><div class="sect">Decisions</div>${body}</section>`;
}

/** One evidence item: what it proves, how to run it and what to expect; then what verify saw running it. */
function evidenceHTML(m: Manifest, x: ManifestEvidence, v: ManifestView, s: RunState): string {
  const notes = v.notes.get(`evidence:${x.id}`) ?? [];
  const run = s.runs.get(x.id);
  const proves = provedTexts(m, x);
  return `<div class="proof" id="${esc(evidenceAnchor(x.id))}"><div class="proof-h">${notes.length ? `<span class="mut">Verify</span>${itemCheck(notes)}${acceptedTag(v, `evidence:${x.id}`)}<span class="mut">Run</span>` : ""}${runTag(run, s)}<span class="mut">Expects</span><b>${rich(x.expect)}</b></div>
    ${lowNote(v, `evidence:${x.id}`)}
    <div class="look"><span class="lk">Proves</span><span>${proves.map(rich).join("<br>")}</span></div>
    <div class="look"><span class="lk">How</span><pre class="how">${esc(x.how)}</pre></div>
    ${x.shows ? `<div class="look"><span class="lk">Shows</span><span>${rich(x.shows)}</span></div>` : ""}
    ${x.files.length ? `<div class="look"><span class="lk">Files</span><span>${x.files.map((f) => `<a href="${esc(v.fileUrl(f))}" download>${esc(f)}</a>`).join(" ")}</span></div>` : ""}
    ${runHTML(v, run, x.expect)}</div>`;
}

function evidenceCard(m: Manifest, v: ManifestView, s: RunState): string {
  return `<section class="card"><div class="sect">Evidence</div><div class="proofs">${m.evidence.map((x) => evidenceHTML(m, x, v, s)).join("")}</div></section>`;
}

/** The owner's disputes of verify's remarks that wait for verify or for the user: the owner's reason and verify's answer, each by its remark's number. */
function contestedCard(data: PageData): string {
  const list = data.view.remarks.filter((r) => r.criterion === VERIFY && (r.state === "disputed" || waitingFor(r) === "user"));
  if (!list.length) return "";
  const contest = (r: (typeof list)[number]) => {
    const said = lastResponse(r);
    const refused = r.state === "dispute_refused" ? r.history.findLast((h) => h.action === "disagree") : undefined;
    const answer = refused
      ? `<div class="crow"><span class="lk">Verify disagrees</span><div>${rich(refused.text)}</div></div>`
      : `<div class="crow"><span class="lk">Verify</span><div class="mut">not checked yet</div></div>`;
    return `<div class="contest"><div class="proof-h"><a class="pill k-warn" href="${remarkHref(r.number)}">Remark ${r.number}</a><b>${rich(r.title)}</b></div>
      ${row("Remark", r.detail)}
      ${said ? row("The owner", said.text) : ""}${answer}</div>`;
  };
  return `<section class="card"><div class="sect">Disputed by the owner</div>${list.map(contest).join("")}
    <p class="mut hint">A dispute verify refuses waits for you: accept it (the remark is closed) or refuse it (the owner fixes it), by its number.</p></section>`;
}

export function analysisHTML(data: PageData, open: Map<string, boolean>): string {
  const e = data.view.evaluation;
  const m = hasAnalysis(e) ? e.manifest : null;
  const shown = latest(e);
  const v: ManifestView = { notes: contextNotes(shown), accepted: userAcceptedItems(data.view.remarks), open, fileUrl: fileUrl(data) };
  const status = verifyStatus(e);
  const s: RunState = { runs: verifyRuns(shown), waiting: status === "done" ? "not run" : VERIFY_WAITING[status] };
  // What verify left to the user: it did not check these.
  const toConfirm = unconfirmed(shown);
  return `${pageHead(data, "analysis")}<main class="page">
    ${intentCard(data, v)}
    ${impactCard(e, data.tip)}
    ${m ? assumptionsCard(m, v, toConfirm) + criteriaCard(m, v, s) + invariantsCard(m, v, s) + decisionsCard(m, v, toConfirm) + evidenceCard(m, v, s) : ""}
    ${contestedCard(data)}
    ${m ? ownerExtrasHTML(m, v) : ""}
  </main>`;
}

export function renderAnalysis(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · ${data.project} · LoopReview`;
  app.innerHTML = analysisHTML(data, new Map());
  app.onclick = followEvidenceLink;
  window.scrollTo(0, 0);
}

/** Scrolls to the evidence a criterion's link names, without leaving the tab, and moves the focus there for the keyboard and screen readers. */
export function followEvidenceLink(ev: MouseEvent): void {
  const link = (ev.target as Element).closest<HTMLElement>("[data-goto]");
  if (!link) return;
  ev.preventDefault();
  const target = document.getElementById(link.dataset.goto!);
  if (!target) return;
  target.scrollIntoView({ block: "start" });
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  // Near the end of the page the scroll stops short: the flash shows which item was reached.
  flash(target);
}
