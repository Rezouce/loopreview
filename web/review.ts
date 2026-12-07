import { RUNNERS, type EvalFile, type Evaluation, type FixedPoint, type OwnerResponse, type Verdict, type VerdictRef } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { minimumOf, reviewers, reviewPoints, reviewStatus, verdicts, type ReviewPoint } from "../src/core/scores.ts";
import { placeText, pointWhere, shownInCode } from "../src/core/places.ts";
import { pageHead } from "./shell.ts";
import { REFUSED_TAG, badge, block, critName, esc, plural, refusedHTML, scoreVar } from "./util.ts";

export interface ReviewState {
  minor: boolean;
  contested: boolean;
  fixed: boolean;
}

/** The reviewers of the detailed review in a line, identical ones grouped: "7 agents · Claude Code · opus · reasoning low". */
export function agentsLine(e: Evaluation): string {
  const groups = new Map<string, number>();
  const agents = reviewers(e);
  for (const a of agents) {
    const how = [RUNNERS.find((r) => r.id === a.runner)?.name ?? a.runner, a.model, a.effort && `reasoning ${a.effort}`].filter(Boolean).join(" · ");
    groups.set(how, (groups.get(how) ?? 0) + 1);
  }
  const waiting = agents.filter((a) => a.status !== "done").length;
  const list = groups.size === 1 ? [...groups.keys()][0] : [...groups].map(([how, n]) => `${n} × ${how}`).join(", ");
  return `${plural(agents.length, "agent")} · ${list}${waiting ? ` · ${waiting} still at work` : ""}`;
}

const head = (p: { score: number; criterion: string; title: string; minimum?: number }, extra = "") =>
  `${badge(p.score, "s", undefined, p.minimum)}<span class="chip">${esc(critName(p.criterion))}</span><span class="rt">${esc(p.title)}</span>${extra}<span class="go" aria-hidden="true">›</span>`;

/** A point: a link to its place in the code, or, with no place there, a row that opens here. */
export function pointRow(p: ReviewPoint, files: EvalFile[]): string {
  const style = `style="${scoreVar(p.score, p.minimum)}"`;
  const inCode = shownInCode(p, files);
  if (p.notFixed)
    return `<details class="row2d" ${style}><summary class="row2">${head(p, REFUSED_TAG)}</summary>
      <div class="row2b">${refusedHTML(p.detail, p.notFixed)}${
        inCode ? `<a class="btn sm" href="#finding/${esc(p.id)}">Show where it still is</a>` : p.path ? block("Still at", placeText(p)) : ""
      }</div></details>`;
  if (!inCode)
    return `<details class="row2d" ${style}><summary class="row2">${head(p, `<span class="mut${p.path ? " mono" : ""}">${esc(placeText(p))}</span>`)}</summary>
      <div class="row2b">${block("Problem", p.detail)}${block("Fix", p.fix)}</div></details>`;
  return `<a class="row2" ${style} href="#finding/${esc(p.id)}">${head(p)}</a>`;
}

const VERDICT: Record<Verdict, [string, string]> = {
  fixed: ["fix confirmed", "ok"],
  not_fixed: ["not fixed", "bad"],
  agree: ["reviewer agrees", "ok"],
  disagree: ["reviewer disagrees", "bad"],
};

/** An owner's response to a point, after a pill that says which, with the reviewers' verdicts on it. */
function responseRow(r: OwnerResponse, judged: VerdictRef[], pill: string, owner: string, id: string, minimum: number, ruling = ""): string {
  const tags = ruling + judged.map((v) => `<span class="tag ${VERDICT[v.verdict][1]}">${VERDICT[v.verdict][0]}</span>`).join("") || `<span class="tag">not checked</span>`;
  const notes = judged.map((v) => block(VERDICT[v.verdict][0], v.note)).join("");
  return `<details class="row2d" id="${esc(id)}" style="${scoreVar(r.point.score, minimum)}"><summary class="row2">${pill}${head({ ...r.point, minimum }, tags)}</summary>
    <div class="row2b">${block("Where", pointWhere(r.point))}${block("Problem", r.point.detail)}${block(owner, r.text)}${notes}</div></details>`;
}

const contestRow = (r: OwnerResponse, judged: VerdictRef[], minimum: number) => responseRow(r, judged, `<span class="pill k-warn">${esc(r.contest!)}</span>`, "The owner", `contest-${r.contest}`, minimum);

const HOW_FIXED: Record<FixedPoint["response"]["status"], string> = { fixed: "Fixed", other_fix: "Other fix" };

const fixedRow = (f: FixedPoint, minimum: number) =>
  responseRow(f.response, f.verdicts, `<span class="pill k-ok">round ${f.round}</span>`, HOW_FIXED[f.response.status], `fixed-${f.evaluation}-${f.response.finding}`, minimum, f.acceptedByUser ? `<span class="tag ok">accepted by the user</span>` : "");

/** A folded section: its title and count, and its rows once the reader shows them. */
const folded = (title: string, hint: string, n: number, act: string, open: boolean, rows: string, lead = "") =>
  `<section class="card${open ? "" : " collapsed"}">
    <div class="hrow wrap"><h2 class="mut">${title}</h2><span class="mut">${hint} · ${n}</span><span class="sp"></span><button class="btn sm" data-act="${act}">${open ? "Hide" : "Show"}</button></div>
    ${open ? `${lead}<div class="rows2">${rows}</div>` : ""}
  </section>`;

/** The points fixed over the rounds, folded: none on a first round. */
const fixedSection = (e: Evaluation, fixed: FixedPoint[], st: ReviewState) =>
  fixed.length ? folded("Fixed", "over the rounds, newest first", fixed.length, "fixed", st.fixed, fixed.map((f) => fixedRow(f, minimumOf(e, f.response.point.criterion))).join("")) : "";

/** Each reviewed criterion's minimum, as the To fix heading names them: "Security 10 · Code quality 7". */
const minimumsLine = (e: Evaluation) =>
  e.criteria.filter((c) => reviewers(e).some((a) => a.criteria.includes(c.id))).map((c) => `${critName(c.id)} ${c.minimum}`).join(" · ");

export function reviewHTML(e: Evaluation, st: ReviewState, fixed: FixedPoint[], files: EvalFile[]): string {
  const status = reviewStatus(e);
  if (status === "draft" && e.acceptanceLoop)
    return `<section class="banner k-info"><span>No review in this round: it is one of Acceptance's own loop, after a series that ended below 10. Acceptance runs alone, on the Request tab; the next round of the detailed review runs the same reviewers again.</span></section>${fixedSection(e, fixed, st)}`;
  if (status === "draft" && e.reviewedBefore)
    return `<section class="banner k-info"><span>No review in this round yet. The branch had a detailed review: its reviewers run again on this round, without Acceptance, whose latest result is on the Request tab.</span></section>${fixedSection(e, fixed, st)}`;
  if (status === "draft")
    return `<section class="banner k-info"><span>No review yet. Acceptance runs first, on the Request tab; once you say it is fine, the agent that prepared this evaluation asks you which criteria and agents to run, and this tab shows what they found.</span></section>${fixedSection(e, fixed, st)}`;
  const { toFix, minor, contested } = reviewPoints(e);
  const judged = verdicts(e);
  const verdict = `<section class="card"><div class="verdict2">
      <span><span class="n r">${toFix.length}</span>to fix</span>
      <span class="mut"><span class="n m">${minor.length}</span>minor</span>
      ${contested.length ? `<span class="mut"><span class="n m">${contested.length}</span>contested</span>` : ""}
      ${fixed.length ? `<span class="mut"><span class="n m">${fixed.length}</span>fixed</span>` : ""}
      <span class="sp"></span><span class="mut hint">${esc(agentsLine(e))}</span></div></section>`;
  const fix = `<section class="card">
      <div class="hrow wrap"><h2>To fix</h2><span class="mut">below their criterion's minimum: ${esc(minimumsLine(e))}</span></div>
      ${
        toFix.length
          ? `<div class="rows2">${toFix.map((p) => pointRow(p, files)).join("")}</div>`
          : `<p class="mut">${status === "running" ? "The agents are still at work." : "Nothing to fix."}</p>`
      }
    </section>`;
  // This round's contestations wait for the user's decision. The disputes closed in earlier rounds are not shown: the reviewers get them in their prompt.
  const contest = contested.length
    ? folded(
        "Contested",
        "disputed by the owner",
        contested.length,
        "contested",
        st.contested,
        contested.map((r) => contestRow(r, judged.get(r.finding) ?? [], minimumOf(e, r.point.criterion))).join(""),
        `<p class="mut hint">The reviewers did not agree: the owner answers again in the next round, unless you settle one when you ask for it (${contested.map((r) => r.contest).join(", ")}): refuse it (the owner fixes it) or accept it.</p>`,
      )
    : "";
  const minors = minor.length ? folded("Minor", "at or above their criterion's minimum, optional to fix", minor.length, "minor", st.minor, minor.map((p) => pointRow(p, files)).join("")) : "";
  return `${verdict}${fix}${contest}${minors}${fixedSection(e, fixed, st)}`;
}

export function renderReview(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  const st: ReviewState = { minor: false, contested: reviewPoints(e).contested.length > 0, fixed: false };
  document.title = `#${e.id} ${e.head} · Review · ${data.project} · LoopReview`;
  const draw = () => {
    const y = window.scrollY;
    app.innerHTML = `${pageHead(data, "review")}<main class="page">${reviewHTML(e, st, data.view.fixed, data.view.files)}</main>`;
    window.scrollTo(0, y);
  };
  app.onclick = (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!b) return;
    const act = b.dataset.act as keyof ReviewState;
    if (act in st) {
      st[act] = !st[act];
      draw();
    }
  };
  draw();
  window.scrollTo(0, 0);
}
