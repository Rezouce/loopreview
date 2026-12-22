// The page of one remark: a static HTML file next to the evaluation's page (findings/<n>.html),
// with the remark, its code, and its history: the owner's answers with their code, the reviewers'
// verdicts and the user's ruling. It holds that remark only, without the page's app, and links to
// its neighbours and back by relative paths with no anchor: it works opened from a file:/// link.

import { VERIFY, STATE_LABEL, type Evaluation, type Extract, type Remark, type RemarkEvent } from "./model.ts";
import { locationText } from "./extracts.ts";
import { waitingFor } from "./remarks.ts";
import { remarkMarkdown, remarkParts } from "./finding-text.ts";
import { esc, labelTag, lines, remarkBadge, statusTag, topbar } from "./html.ts";

/** An extract longer than this is folded: the reader opens it. */
export const FOLD_LINES = 30;

/** The folder of the remarks' pages, next to the evaluation's page. */
export const FINDINGS_DIR = "findings";

/** A remark's page, from the evaluation's page. */
export const remarkHref = (n: number) => `${FINDINGS_DIR}/${n}.html`;

const block = (label: string, body: string) => (body ? `<div class="blk"><span class="k">${esc(label)}</span><div>${lines(body)}</div></div>` : "");

/** The remark as a pull request comment, to copy: a button where the browser lets it, the text to select anyway. */
function markdownHTML(r: Remark): string {
  if (r.criterion === VERIFY) return "";
  const md = remarkMarkdown(r);
  return `<details class="md-copy"><summary>Markdown for a GitHub or GitLab comment</summary>
      <button type="button" class="btn sm" onclick="navigator.clipboard.writeText(this.nextElementSibling.value).then(() => { this.textContent = 'Copied'; })">Copy</button><textarea readonly aria-label="Markdown of remark ${r.number}" rows="${md.split("\n").length + 1}" onfocus="this.select()">${esc(md)}</textarea></details>`;
}

const ROLE: Record<Extract["role"], string> = { problem: "Problem", context: "Context", change: "To change" };
/** The roles of the owner's locations: where the fix is, or the code that backs a dispute. */
const OWNER_ROLE: Record<Extract["role"], string> = { problem: "Problem", context: "Backs the answer", change: "The fix" };

function codeRows(x: Extract): string {
  const row = (l: Extract["lines"][number]) => {
    const cls = l.t === "+" ? " add" : l.t === "-" ? " del" : "";
    return `<div class="ln${cls}"><span class="no">${l.o ?? ""}</span><span class="no">${l.n ?? ""}</span><span class="sg">${l.t === " " ? "" : l.t === "-" ? "−" : "+"}</span><span class="tx">${esc(l.text)}</span></div>`;
  };
  return `<div class="code rows">${x.lines.map(row).join("")}</div>`;
}

/** An extract: its role, where it is, at which commit, why it is shown, and its code, folded when long. */
export function extractHTML(x: Extract, roles = ROLE): string {
  const head = `<div class="ext-h"><span class="pill k-info">${roles[x.role]}</span><span class="mono">${esc(locationText(x))}</span><span class="mut mono">${esc(x.commit.slice(0, 10))}</span></div>${x.note ? `<div class="ext-n">${lines(x.note)}</div>` : ""}`;
  const code = x.lines.length > FOLD_LINES ? `<details class="ext-f"><summary>Show the ${x.lines.length} lines</summary>${codeRows(x)}</details>` : codeRows(x);
  return `<div class="ext">${head}${code}</div>`;
}

const extractsHTML = (title: string, list: Extract[], none = "") =>
  list.length || none ? `<section class="card"><h2>${esc(title)}</h2>${list.length ? list.map((x) => extractHTML(x)).join("") : `<p class="mut">${esc(none)}</p>`}</section>` : "";

/** What each step of a remark's history says, and its colour. */
const ACTION: Record<RemarkEvent["action"], [string, string]> = {
  raised: ["raised", ""],
  answered_fixed: ["the owner says it is fixed", "warn"],
  answered_disputed: ["the owner disputes it", "warn"],
  fixed: ["fix verified", "ok"],
  not_fixed: ["fix refused", "bad"],
  agree: ["dispute accepted", "ok"],
  disagree: ["dispute refused", "bad"],
  holds: ["still holds", "bad"],
  gone: ["gone", "ok"],
  ruling_accepted: ["the user accepts the dispute", "ok"],
  ruling_refused: ["the user refuses the dispute: to fix", "bad"],
};


const who = (h: RemarkEvent) => (h.by === "owner" ? "the owner" : h.by === "user" ? "the user" : `reviewer ${h.by}`);

/** The remark's history after it was raised: each answer, verdict and ruling, with its code. */
function historyHTML(r: Remark): string {
  const steps = r.history.slice(1);
  if (!steps.length) return "";
  const step = (h: RemarkEvent) => {
    const [label, tone] = ACTION[h.action];
    const roles = h.by === "owner" ? OWNER_ROLE : ROLE;
    return `<div class="verdict"><div class="hrow wrap"><span class="tag ${tone}">${esc(label)}</span><span class="mut">${esc(who(h))} · ${esc(h.commit.slice(0, 10))} · ${esc(h.at.slice(0, 16).replace("T", " "))}</span></div>${h.text ? `<div class="mtext">${lines(h.text)}</div>` : ""}${h.locations.map((x) => extractHTML(x, roles)).join("")}</div>`;
  };
  return `<section class="card"><h2>History</h2>${steps.map(step).join("")}</section>`;
}

/** What the remark waits for, in a sentence: once the user refused its dispute, only a fix. */
function nextStep(r: Remark): string | null {
  switch (waitingFor(r)) {
    case "owner":
      return r.ruling === "refused" ? "Waiting for the owner's fix: you refused the dispute." : "Waiting for the owner: a fix or a dispute.";
    case "reviewer":
      return "Waiting for its reviewer's next pass, to judge the owner's answer.";
    case "user":
      return "Waiting for you: the reviewer refused the owner's dispute. Accept the dispute (the remark is closed) or refuse it (the owner fixes it).";
    default:
      return null;
  }
}

export interface RemarkPageContext {
  project: string;
  evaluation: Evaluation;
  /** The numbers of the evaluation's remarks, in the order Previous and Next follow. */
  order: number[];
  css: string;
  icon: string;
}

/** The HTML of a remark's page, at findings/<number>.html. */
export function remarkPageHTML(r: Remark, ctx: RemarkPageContext): string {
  const e = ctx.evaluation;
  const criterion = e.criteria.find((c) => c.id === r.criterion)?.name ?? r.criterion;
  const position = ctx.order.indexOf(r.number);
  const link = (n: number | undefined, label: string) => (n !== undefined ? `<a class="btn sm" href="${n}.html">${label}</a>` : `<span class="btn sm" aria-disabled="true">${label}</span>`);
  const nav = `<nav class="pnav hrow" aria-label="Remarks">${link(ctx.order[position - 1], "← Previous")}<a class="btn sm" href="../index.html">Back to the review</a>${link(ctx.order[position + 1], "Next →")}</nav>`;
  const next = nextStep(r);
  const raised = r.history[0];
  const where = r.criterion === VERIFY
    ? `<section class="card"><h2>Where</h2><p class="mut">On the request: the Analysis tab of the <a href="../index.html">review</a> shows the item and what verify saw.</p></section>`
    : extractsHTML("Where it was raised", r.locations, "No code: the remark is about the change as a whole.");
  const title = `${r.number}. ${r.title} · #${e.id} ${e.head} · ${ctx.project} · LoopReview`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  ${ctx.icon ? `<link rel="icon" href="${ctx.icon}">` : ""}
  <style>${ctx.css}</style>
</head>
<body>
  ${topbar([esc(ctx.project), `Evaluation #${e.id}`, `Remark ${r.number}`], "../index.html")}
  <main class="page narrow">
    ${nav}
    <section class="card">
      <div class="hrow wrap">${remarkBadge(r)}${labelTag(r)}<span class="chip">${esc(criterion)}</span>${statusTag(r)}${raised ? `<span class="mut">raised by ${esc(r.agent)} at ${esc(raised.commit.slice(0, 10))}</span>` : ""}</div>
      <h1 class="ptitle">${esc(r.title)}</h1>
      ${remarkParts(r).map(([name, text]) => block(name, text)).join("")}${block("Fix", r.fix)}
      ${r.proof ? `<details class="how-known"><summary>How we know</summary><div>${lines(r.proof)}</div></details>` : ""}
      ${markdownHTML(r)}
      ${next ? `<p class="mut">${esc(next)}</p>` : `<p class="mut">Closed: ${esc(STATE_LABEL[r.state])}.</p>`}
    </section>
    ${where}
    ${historyHTML(r)}
    ${nav}
  </main>
</body>
</html>
`;
}
