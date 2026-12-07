// The Request tab: the owner's manifest with Acceptance's verdicts and what it saw running the
// evidence. It is the first tab until the detailed review has run.

import type { EvidenceRun, Manifest, ManifestEvidence } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { ACCEPTANCE } from "../src/core/model.ts";
import { badge, esc, lines, rich } from "../src/core/html.ts";
import { evidenceFor, provedTexts } from "../src/core/manifest.ts";
import { pointHref } from "../src/core/point-page.ts";
import { acceptanceRuns, acceptanceStatus, unconfirmed, contextNotes, lowestScore, MAX_SCORE, overall, shownAcceptance } from "../src/core/scores.ts";
import { isContestation } from "../src/core/rounds.ts";
import { item, mediaFile, mediaPair, ownerExtrasHTML, scoreBadge, tag, type ManifestView } from "./manifest.ts";
import { fileUrl, pageHead } from "./shell.ts";
import { critName, flash } from "./util.ts";

type Shown = ReturnType<typeof shownAcceptance>;

/** Acceptance's verdict: not run, at work, or its score with its reason on hover, and the earlier round it comes from when this one ran none. */
function verdict({ e, from }: Shown): string {
  if (!e.criteria.some((c) => c.id === ACCEPTANCE)) return "";
  const status = acceptanceStatus(e);
  if (status !== "done") return `<span class="st claimed">Acceptance · ${status === "none" ? "not run yet" : "at work"}</span>`;
  const score = overall(e)[ACCEPTANCE] ?? null;
  const why = e.agents.flatMap((a) => (a.criteria.includes(ACCEPTANCE) ? (a.result?.summary.filter((s) => s.criterion === ACCEPTANCE) ?? []) : [])).sort((a, b) => a.score - b.score)[0]?.summary;
  const earlier = from ? `<span class="mut">from #${from}, an earlier round: this one has not run Acceptance</span>` : "";
  return `<span class="jobv"><span class="mut">Acceptance</span>${badge(score, "", why || undefined)}${earlier}</span>`;
}

const row = (label: string, text: string) => `<div class="crow"><span class="lk">${label}</span><div>${lines(text)}</div></div>`;

/** Below 10, the notes say what to fix: they are read on the page, not on hover, each with the criterion that wrote it when several score the item (a decision). */
function lowNote(v: ManifestView, key: string): string {
  const notes = v.notes.get(key) ?? [];
  const score = lowestScore(notes);
  const several = new Set(notes.map((n) => n.criterion)).size > 1;
  const why = score !== null && score < MAX_SCORE ? notes.filter((n) => n.note) : [];
  const said = (n: (typeof notes)[number]) => `${several ? `<b>${esc(critName(n.criterion))}</b>: ` : ""}${rich(n.note)}`;
  return why.length ? `<div class="vnote">${why.map(said).join("<br>")}</div>` : "";
}

/** The intent: the request as it was made, why the change exists, its context; and whether the criteria cover it. The intent alone for an evaluation without a manifest. */
function intentCard(data: PageData, v: ManifestView, shown: Shown): string {
  const e = data.view.evaluation;
  const intent = e.manifest?.intent;
  const text = intent?.request || e.intent;
  const link = intent?.link ? (/^https?:\/\//.test(intent.link) ? `<a href="${esc(intent.link)}" target="_blank" rel="noopener">${esc(intent.link)}</a>` : `<span class="mono">${esc(intent.link)}</span>`) : "";
  const media = intent?.media ? e.manifest!.media.find((x) => x.id === intent.media) : undefined;
  const coverage = v.notes.get("coverage:intent") ?? [];
  const covered = lowestScore(coverage) !== null ? `<span class="jobv"><span class="mut">Criteria cover it</span>${scoreBadge(coverage)}</span>` : "";
  return `<section class="card"><div class="hrow"><div class="sect">Intent</div><span class="sp"></span>${covered}${verdict(shown)}</div>
    ${text ? `<p class="lead">${lines(text)}</p>` : `<p class="mut">The owner did not say what was asked.</p>`}${link ? `<div class="rlink mut">From ${link}</div>` : ""}${media ? mediaPair(v, media) : ""}
    ${intent?.why ? row("Why", intent.why) : ""}${intent?.context ? row("Context", intent.context) : ""}
    ${lowNote(v, "coverage:intent")}</section>`;
}

const RUN: Record<EvidenceRun["result"], [string, string]> = { pass: ["good", "✓ passed"], fail: ["bad", "✗ failed"], not_run: ["warn", "not run"] };

/** Where Acceptance is with an evidence item: its run's result, or that it has not run it yet. */
interface RunState {
  runs: Map<string, EvidenceRun>;
  waiting: string;
}

const runTag = (run: EvidenceRun | undefined, s: RunState) => (run ? `<span class="tag ${RUN[run.result][0]}">${RUN[run.result][1]}</span>` : `<span class="st claimed">${s.waiting}</span>`);

/** What Acceptance saw running an evidence item: its screenshots and output. */
const runHTML = (v: ManifestView, run: EvidenceRun | undefined, alt: string) =>
  run ? `${run.media.length ? `<div class="mmedia">${run.media.map((name) => mediaFile(v, name, alt)).join("")}</div>` : ""}${run.output ? `<pre class="out">${esc(run.output)}</pre>` : ""}` : "";

const evidenceAnchor = (id: string) => `evidence-${id}`;

/** The evidence that proves a criterion or an invariant, each with its run's result: its output and screenshots show once, under Evidence. */
function provedBy(m: Manifest, id: string, s: RunState): string {
  return `<div class="proofs">${evidenceFor(m, id)
    .map((x) => `<div class="proof"><div class="proof-h">${runTag(s.runs.get(x.id), s)}<span class="mut">Evidence expects</span><a href="#request" data-goto="${esc(evidenceAnchor(x.id))}"><b>${rich(x.expect)}</b></a></div></div>`)
    .join("")}</div>`;
}

/** The acceptance criteria: how we know the change is done, each with the evidence that proves it. */
function criteriaCard(m: Manifest, v: ManifestView, s: RunState): string {
  const body = m.acceptance_criteria.map((c) => item(v, `acceptance_criterion:${c.id}`, c.what, "", `${lowNote(v, `acceptance_criterion:${c.id}`)}${provedBy(m, c.id, s)}`)).join("");
  return `<section class="card"><div class="sect">Acceptance criteria</div>${body}</section>`;
}

/** The invariants: what the change must not break, each with the evidence that proves it still holds. */
function invariantsCard(m: Manifest, v: ManifestView, s: RunState): string {
  const body = m.invariants.length
    ? m.invariants.map((x) => item(v, `invariant:${x.id}`, x.what, "", `${lowNote(v, `invariant:${x.id}`)}${x.why ? row("Why", x.why) : ""}${provedBy(m, x.id, s)}`)).join("")
    : `<p class="mut">The owner names nothing the change must keep working.</p>`;
  return `<section class="card"><div class="sect">Invariants</div>${body}</section>`;
}

/** The decisions: each choice with why, those that depart from the intent marked; Acceptance scores whether each holds. */
function decisionsCard(m: Manifest, v: ManifestView, shown: Shown): string {
  // A departure that rests on an agreement Acceptance could not check waits for the user: it is not scored.
  const toConfirm = unconfirmed(shown.e);
  const body = m.decisions.length
    ? m.decisions
        .map((d) => {
          const tags = (d.departs ? tag("departs from the intent", "warn") : "") + (d.departs && toConfirm.has(d.id) ? tag("to confirm by you", "warn") : "");
          return item(v, `decision:${d.id}`, d.what, tags, `${lowNote(v, `decision:${d.id}`)}${row("Why", d.why)}${d.agreed ? row("Agreed", d.agreed) : ""}`);
        })
        .join("")
    : `<p class="asked"><span class="ok">✓</span> Done as requested: the owner reports no decision of their own.</p>`;
  return `<section class="card"><div class="sect">Decisions</div>${body}</section>`;
}

/** One evidence item: what it proves, how to run it and what to expect; then what Acceptance saw running it. */
function evidenceHTML(m: Manifest, x: ManifestEvidence, v: ManifestView, s: RunState): string {
  const notes = v.notes.get(`evidence:${x.id}`) ?? [];
  const run = s.runs.get(x.id);
  const proves = provedTexts(m, x);
  return `<div class="proof" id="${esc(evidenceAnchor(x.id))}"><div class="proof-h">${scoreBadge(notes)}${runTag(run, s)}<span class="mut">Expects</span><b>${rich(x.expect)}</b></div>
    ${lowNote(v, `evidence:${x.id}`)}
    <div class="look"><span class="lk">Proves</span><span>${proves.map(rich).join("<br>")}</span></div>
    <div class="look"><span class="lk">How</span><pre class="how">${esc(x.how)}</pre></div>
    ${x.files.length ? `<div class="look"><span class="lk">Files</span><span>${x.files.map((f) => `<a href="${esc(v.fileUrl(f))}" download>${esc(f)}</a>`).join(" ")}</span></div>` : ""}
    ${runHTML(v, run, x.expect)}</div>`;
}

function evidenceCard(m: Manifest, v: ManifestView, s: RunState): string {
  return `<section class="card"><div class="sect">Evidence</div><div class="proofs">${m.evidence.map((x) => evidenceHTML(m, x, v, s)).join("")}</div></section>`;
}

const VERDICT: Record<string, string> = { fixed: "fix accepted", not_fixed: "not fixed", agree: "agrees", disagree: "disagrees" };

/** The owner's contestations of Acceptance's points still open: the owner's reason and Acceptance's answer, each by its point's number. */
function contestedCard(data: PageData): string {
  const list = (data.view.points ?? []).filter((p) => p.criterion === ACCEPTANCE && p.open && isContestation(p));
  if (!list.length) return "";
  const contest = (p: (typeof list)[number]) => {
    const vs = p.verdicts ?? [];
    const answer = vs.length ? vs.map((x) => `<div class="crow"><span class="lk">Acceptance ${VERDICT[x.verdict]}</span><div>${rich(x.note)}</div></div>`).join("") : `<div class="crow"><span class="lk">Acceptance</span><div class="mut">not checked yet</div></div>`;
    return `<div class="contest"><div class="proof-h"><a class="pill k-warn" href="${pointHref(p.number)}">Point ${p.number}</a><b>${rich(p.title)}</b></div>
      ${row("Point", p.detail)}
      ${row("The owner", p.response!.text)}${answer}</div>`;
  };
  return `<section class="card"><div class="sect">Contested by the owner</div>${list.map(contest).join("")}
    <p class="mut hint">Acceptance did not agree: the owner answers again in the next round, unless you settle it when you ask for it: refuse it (the owner fixes it) or accept it.</p></section>`;
}

export function requestHTML(data: PageData, open: Map<string, boolean>): string {
  const e = data.view.evaluation;
  const m = e.manifest ?? null;
  const shown = shownAcceptance(e);
  const v: ManifestView = { notes: contextNotes(shown.e), open, fileUrl: fileUrl(data) };
  const status = acceptanceStatus(shown.e);
  const s: RunState = { runs: acceptanceRuns(shown.e), waiting: status === "none" ? "not run yet" : status === "running" ? "running" : "not run" };
  return `${pageHead(data, "request")}<main class="page">
    ${intentCard(data, v, shown)}
    ${m ? criteriaCard(m, v, s) + invariantsCard(m, v, s) + decisionsCard(m, v, shown) + evidenceCard(m, v, s) : ""}
    ${contestedCard(data)}
    ${m ? ownerExtrasHTML(m, v) : ""}
  </main>`;
}

export function renderRequest(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · ${data.project} · LoopReview`;
  app.innerHTML = requestHTML(data, new Map());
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
