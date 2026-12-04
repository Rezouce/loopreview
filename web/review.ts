// The Review tab: what this round's reviewers found, and nothing of the rounds before, which they
// read and judged again. The points to fix first, then the contestations, then the minor findings.
// A point opens the Code tab where it is; one with no place in the code opens here.

import { RUNNERS, type Evaluation, type OwnerResponse, type Verdict } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { GOOD_SCORE, URGENT_SCORE, reviewers, reviewPoints, reviewStatus, verdicts, type ReviewPoint, type VerdictRef } from "../src/core/scores.ts";
import { pageHead } from "./shell.ts";
import { badge, critName, esc, plural, scoreVar } from "./util.ts";

export interface ReviewState {
  /** Every point to fix, not only those scored URGENT_SCORE or less. */
  all: boolean;
  minor: boolean;
  contested: boolean;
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

const head = (p: { score: number; criterion: string; title: string }, extra = "") =>
  `${badge(p.score, "s")}<span class="chip">${esc(critName(p.criterion))}</span><span class="rt">${esc(p.title)}</span>${extra}<span class="go" aria-hidden="true">›</span>`;

const block = (label: string, body: string) => (body ? `<div class="blk"><span class="k">${label}</span><div>${esc(body)}</div></div>` : "");

/** A point: a link to its place in the code, or, with no place there, a row that opens here. */
export function pointRow(p: ReviewPoint): string {
  const style = `style="${scoreVar(p.score)}"`;
  if (p.notFixed)
    return `<details class="row2d" ${style}><summary class="row2">${head(p, `<span class="tag bad">fix not accepted</span>`)}</summary>
      <div class="row2b">${block("Where", p.notFixed.where)}${block("Problem", p.detail)}${block("Still", p.notFixed.note)}</div></details>`;
  if (!p.part)
    return `<details class="row2d" ${style}><summary class="row2">${head(p, `<span class="mut">whole change</span>`)}</summary>
      <div class="row2b">${block("Problem", p.detail)}${block("Fix", p.fix ?? "")}</div></details>`;
  return `<a class="row2" ${style} href="#finding/${esc(p.id)}">${head(p)}</a>`;
}

const VERDICT: Record<Verdict, [string, string]> = {
  fixed: ["fix confirmed", "ok"],
  not_fixed: ["not fixed", "bad"],
  agree: ["reviewer agrees", "ok"],
  disagree: ["reviewer disagrees", "bad"],
};

function contestRow(r: OwnerResponse, judged: VerdictRef[]): string {
  const tags = judged.map((v) => `<span class="tag ${VERDICT[v.verdict][1]}">${VERDICT[v.verdict][0]}</span>`).join("") || `<span class="tag">not checked</span>`;
  const notes = judged.map((v) => block(VERDICT[v.verdict][0], v.note)).join("");
  return `<details class="row2d" id="contest-${esc(r.contest!)}" style="${scoreVar(r.point.score)}"><summary class="row2"><span class="pill k-warn">${esc(r.contest!)}</span>${head(r.point, tags)}</summary>
    <div class="row2b">${block("Where", r.point.where)}${block("Problem", r.point.detail)}${block("The owner", r.text)}${notes}</div></details>`;
}

function settledRow(s: NonNullable<Evaluation["settled"]>[number]): string {
  return `<details class="row2d" style="${scoreVar(s.point.score)}"><summary class="row2">${head(s.point, `<span class="tag">accepted in #${s.evaluation}</span>`)}</summary>
    <div class="row2b">${block("Where", s.point.where)}${block("The owner", s.text)}</div></details>`;
}

/** A folded section: its title and count, and its rows once the reader shows them. */
const folded = (title: string, hint: string, n: number, act: string, open: boolean, rows: string, lead = "") =>
  `<section class="card${open ? "" : " collapsed"}">
    <div class="hrow wrap"><h2 class="mut">${title}</h2><span class="mut">${hint} · ${n}</span><span class="sp"></span><button class="btn sm" data-act="${act}">${open ? "Hide" : "Show"}</button></div>
    ${open ? `${lead}<div class="rows2">${rows}</div>` : ""}
  </section>`;

export function reviewHTML(e: Evaluation, st: ReviewState): string {
  const status = reviewStatus(e);
  if (status === "draft")
    return `<section class="banner k-info"><span>No review yet. Does the job runs first, on the What it does tab; once you say it is fine, the agent that prepared this evaluation asks you which criteria and agents to run, and this tab shows what they found.</span></section>`;
  const { toFix, minor, contested } = reviewPoints(e);
  const settled = e.settled ?? [];
  const judged = verdicts(e);
  const shown = st.all ? toFix : toFix.filter((p) => p.score <= URGENT_SCORE);
  const more = toFix.length - shown.length;
  const verdict = `<section class="card"><div class="verdict2">
      <span><span class="n r">${toFix.length}</span>to fix</span>
      <span class="mut"><span class="n m">${minor.length}</span>minor</span>
      ${contested.length ? `<span class="mut"><span class="n m">${contested.length}</span>contested</span>` : ""}
      <span class="sp"></span><span class="mut hint">${esc(agentsLine(e))}</span></div></section>`;
  const fix = `<section class="card">
      <div class="hrow"><h2>To fix</h2><span class="mut">score ${GOOD_SCORE - 1} or less</span></div>
      ${
        toFix.length
          ? `${shown.length ? `<div class="rows2">${shown.map(pointRow).join("")}</div>` : ""}
            ${more ? `<button class="btn sm showall" data-act="all">Show all · ${more} more at ${GOOD_SCORE - 1}</button>` : st.all && toFix.some((p) => p.score > URGENT_SCORE) ? `<button class="btn sm showall" data-act="all">Show fewer</button>` : ""}`
          : `<p class="mut">${status === "running" ? "The agents are still at work." : "Nothing to fix."}</p>`
      }
    </section>`;
  // This round's contestations wait for the user's decision; the points closed earlier are there so that nobody raises them again.
  const contest =
    contested.length || settled.length
      ? folded(
          "Contested",
          "disputed by the owner",
          contested.length + settled.length,
          "contested",
          st.contested,
          [...contested.map((r) => contestRow(r, judged.get(r.finding) ?? [])), ...settled.map(settledRow)].join(""),
          contested.length
            ? `<p class="mut hint">When you ask for the next round, name the contestations you refuse (${contested.map((r) => r.contest).join(", ")}): the owner will have to fix them. Those you do not name are accepted.</p>`
            : "",
        )
      : "";
  const minors = minor.length ? folded("Minor", `score ${GOOD_SCORE} or more`, minor.length, "minor", st.minor, minor.map(pointRow).join("")) : "";
  return `${verdict}${fix}${contest}${minors}`;
}

export function renderReview(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  const st: ReviewState = { all: false, minor: false, contested: reviewPoints(e).contested.length > 0 };
  document.title = `#${e.id} ${e.head} · Review · ${data.project} · LoopReview`;
  const draw = () => {
    const y = window.scrollY;
    app.innerHTML = `${pageHead(data, "review")}<main class="page">${reviewHTML(e, st)}</main>`;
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
