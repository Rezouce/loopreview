import { RUNNERS, type Evaluation, type RoundPoint } from "../src/core/model.ts";
import { badge, esc, scoreVar, statusTag } from "../src/core/html.ts";
import { pointHref } from "../src/core/point-page.ts";
import type { PageData } from "../src/core/page.ts";
import { contestations, sortPoints } from "../src/core/rounds.ts";
import { reviewers, reviewStatus } from "../src/core/scores.ts";
import { pageHead } from "./shell.ts";
import { critName, plural } from "./util.ts";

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

/** A point: a row that links to its own page, with its number, score, criterion, title and status. */
export function pointRow(p: RoundPoint): string {
  return `<a class="row2" style="${scoreVar(p.score, p.minimum)}" href="${pointHref(p.number)}"><span class="pn mono">${p.number}</span>${badge(p.score, "s", undefined, p.minimum)}<span class="chip">${esc(critName(p.criterion))}</span><span class="rt">${esc(p.title)}</span>${statusTag(p)}<span class="go" aria-hidden="true">›</span></a>`;
}

const listCard = (title: string, hint: string, list: RoundPoint[], empty = "") =>
  list.length || empty
    ? `<section class="card"><div class="hrow wrap"><h2>${title}</h2><span class="mut">${esc(hint)}</span></div>${
        list.length ? `<div class="rows2">${list.map(pointRow).join("")}</div>` : `<p class="mut">${esc(empty)}</p>`
      }</section>`
    : "";

/** Each reviewed criterion's minimum, as the To fix heading names them: "Security 10 · Code quality 7". */
const minimumsLine = (e: Evaluation) =>
  e.criteria.filter((c) => reviewers(e).some((a) => a.criteria.includes(c.id))).map((c) => `${critName(c.id)} ${c.minimum}`).join(" · ");

export function reviewHTML(e: Evaluation, points: RoundPoint[] | null): string {
  const status = reviewStatus(e);
  const list = points ?? [];
  const { acceptance, toFix, minor, closed } = sortPoints(e, list);
  const settle = contestations(e, list);
  const draft = e.acceptanceLoop
    ? "No review in this round: it is one of Acceptance's own loop, after a series that ended below 10. Acceptance runs alone, on the Request tab; the next round of the detailed review runs the same reviewers again."
    : e.reviewedBefore
      ? "No review in this round yet. The branch had a detailed review: its reviewers run again on this round, without Acceptance, whose latest result is on the Request tab."
      : "No review yet. Acceptance runs first, on the Request tab; once you say it is fine, the agent that prepared this evaluation asks you which criteria and agents to run, and this tab lists what they found.";
  const banner =
    status === "draft"
      ? `<section class="banner k-info"><span>${draft}</span></section>`
      : `<section class="card"><div class="verdict2">
      <span><span class="n r">${toFix.length}</span>to fix</span>
      <span class="mut"><span class="n m">${minor.length}</span>minor</span>
      ${closed.length ? `<span class="mut"><span class="n m">${closed.length}</span>closed</span>` : ""}
      <span class="sp"></span><span class="mut hint">${esc(agentsLine(e))}</span></div></section>`;
  const empty = status === "draft" ? "" : !points ? "The agents are still at work." : "Nothing to fix.";
  const minimums = minimumsLine(e);
  const fix = listCard("To fix", `below their criterion's minimum${minimums ? `: ${minimums}` : ""}`, toFix, empty);
  const contest = settle.length
    ? `<p class="mut hint">You may settle a contestation when you ask for the next round, by its number (${settle.map((p) => p.number).join(", ")}): refuse it (the owner fixes it) or accept it (it is closed).</p>`
    : "";
  return `${banner}${fix}${contest}${listCard("Acceptance", "below 10: the Request tab shows what Acceptance saw", acceptance)}${listCard("Minor", "at or above their criterion's minimum, optional to fix", minor)}${listCard("Closed in this round", "fixed, or a contestation the reviewer or the user accepted", closed)}`;
}

export function renderReview(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · Review · ${data.project} · LoopReview`;
  app.innerHTML = `${pageHead(data, "review")}<main class="page">${reviewHTML(e, data.view.points)}</main>`;
  window.scrollTo(0, 0);
}
