import { hasAnalysis, RUNNERS, type Evaluation, type Remark } from "../src/core/model.ts";
import { esc, remarkBadge, scoreVar, statusTag } from "../src/core/html.ts";
import { remarkHref } from "../src/core/remark-page.ts";
import type { PageData } from "../src/core/page.ts";
import { GROUP_ORDER, sortRemarks, type RemarkGroup } from "../src/core/remarks.ts";
import { remarkGood, reviewers, reviewStatus, ruleText } from "../src/core/scores.ts";
import { pageHead } from "./shell.ts";
import { critName, plural } from "./util.ts";

/** The passes of the detailed review in a line, identical reviewers grouped: "7 passes · Claude Code · opus · reasoning low". */
export function agentsLine(e: Evaluation): string {
  const groups = new Map<string, number>();
  const agents = reviewers(e);
  for (const a of agents) {
    const how = [RUNNERS.find((r) => r.id === a.runner)?.name ?? a.runner, a.model, a.effort && `reasoning ${a.effort}`].filter(Boolean).join(" · ");
    groups.set(how, (groups.get(how) ?? 0) + 1);
  }
  const waiting = agents.filter((a) => a.status === "waiting").length;
  const list = groups.size === 1 ? [...groups.keys()][0] : [...groups].map(([how, n]) => `${n} × ${how}`).join(", ");
  return `${plural(agents.length, "pass", "passes")} · ${list}${waiting ? ` · ${waiting} still at work` : ""}`;
}

/** A remark: a row that links to its own page, with its number, score, criterion, title and state. */
export function remarkRow(r: Remark): string {
  return `<a class="row2" style="${scoreVar(r.score, remarkGood(r))}" href="${remarkHref(r.number)}"><span class="pn mono">${r.number}</span>${remarkBadge(r, "s")}${r.label ? `<span class="tag">${esc(r.label)}</span>` : ""}<span class="chip">${esc(critName(r.criterion))}</span><span class="rt">${esc(r.title)}</span>${statusTag(r)}<span class="go" aria-hidden="true">›</span></a>`;
}

const listCard = (title: string, hint: string, list: Remark[], empty = "") =>
  list.length || empty
    ? `<section class="card"><div class="hrow wrap"><h2>${title}</h2><span class="mut">${esc(hint)}</span></div>${
        list.length ? `<div class="rows2">${list.map(remarkRow).join("")}</div>` : `<p class="mut">${esc(empty)}</p>`
      }</section>`
    : "";

/** What blocks on each reviewed criterion, as the To fix heading names it: "Security: every finding blocks · Code quality: breaks or misleads, normal or maintainer reach". */
const rulesLine = (e: Evaluation) =>
  e.criteria.filter((c) => reviewers(e).some((a) => a.criteria.includes(c.id))).map((c) => `${critName(c.id)}: ${ruleText(c.blocks)}`).join(" · ");

export function reviewHTML(e: Evaluation, remarks: Remark[]): string {
  const status = reviewStatus(e);
  const groups = sortRemarks(remarks);
  const { toFix, minor, toVerify, toSettle, closed } = groups;
  const banner =
    status === "draft"
      ? `<section class="banner k-info"><span>No review yet. ${hasAnalysis(e) ? "The Analysis tab shows the analysis and what verify saw; once" : "Once"} a reviewer runs, this tab lists its remarks, which stay here, each with its state, for as long as the branch lives.</span></section>`
      : `<section class="card"><div class="verdict2">
      <span><span class="n r">${toFix.length}</span>to fix</span>
      <span class="mut"><span class="n m">${minor.length}</span>minor</span>
      ${toVerify.length ? `<span class="mut"><span class="n m">${toVerify.length}</span>to verify</span>` : ""}
      ${toSettle.length ? `<span><span class="n r">${toSettle.length}</span>for you to settle</span>` : ""}
      ${closed.length ? `<span class="mut"><span class="n m">${closed.length}</span>closed</span>` : ""}
      <span class="sp"></span><span class="mut hint">${esc(agentsLine(e))}</span></div></section>`;
  const empty = status === "draft" ? "" : status === "running" && !remarks.length ? "The reviewers are still at work." : "Nothing to fix.";
  const rules = rulesLine(e);
  // Each group's card: its title, what it holds, and what it says when empty.
  const cards: Record<RemarkGroup, [string, string, string?]> = {
    toSettle: ["To settle", "the reviewer refused the owner's dispute: accept it (closed) or refuse it (the owner fixes it), by its number"],
    toFix: ["To fix", `blocking by their criterion's rule${rules ? `: ${rules}` : ""}`, empty],
    verify: ["Verify", "its open remarks, each an item it marked ✗: the Analysis tab shows what verify saw"],
    minor: ["Minor", "not blocking by their criterion's rule: fix now or keep the code as is"],
    toVerify: ["To verify", "the owner answered: its reviewer judges the answer in its next pass"],
    closed: ["Closed", "fixed and verified, or a dispute accepted"],
  };
  return [banner, ...GROUP_ORDER.map((g) => listCard(cards[g][0], cards[g][1], groups[g], cards[g][2]))].join("");
}

export function renderReview(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · Review · ${data.project} · LoopReview`;
  app.innerHTML = `${pageHead(data, "review")}<main class="page">${reviewHTML(e, data.view.remarks)}</main>`;
  window.scrollTo(0, 0);
}
