// The page of one remark: a static HTML file next to the evaluation's page (findings/<n>.html),
// with the remark, its code, and its history: the owner's answers with their code, the reviewers'
// verdicts and the user's ruling. It holds that remark only, without the page's app, and links to
// its neighbours and back by relative paths with no anchor: it works opened from a file:/// link.

import { ACCEPTANCE, STATE_LABEL, type Evaluation, type Extract, type Remark, type RemarkEvent } from "./model.ts";
import { locationText } from "./extracts.ts";
import { waitingFor } from "./remarks.ts";
import { badge, esc, lines, statusTag, topbar } from "./html.ts";

/** An extract longer than this is folded: the reader opens it. */
export const FOLD_LINES = 30;

/** The folder of the remarks' pages, next to the evaluation's page. */
export const FINDINGS_DIR = "findings";

/** A remark's page, from the evaluation's page. */
export const pointHref = (n: number) => `${FINDINGS_DIR}/${n}.html`;

const block = (label: string, body: string) => (body ? `<div class="blk"><span class="k">${esc(label)}</span><div>${lines(body)}</div></div>` : "");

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
  fixed: ["the owner says it is fixed", "warn"],
  disputed: ["the owner disputes it", "warn"],
  not_fixed: ["fix refused", "bad"],
  agree: ["dispute accepted", "ok"],
  disagree: ["dispute refused", "bad"],
  holds: ["still holds", "bad"],
  gone: ["gone", "ok"],
  ruling_accepted: ["the user accepts the dispute", "ok"],
  ruling_refused: ["the user refuses the dispute: to fix", "bad"],
};

/** The verdict "fixed" names the reviewer's check, the response "fixed" the owner's claim: the same word, told apart by who said it. */
const actionOf = (h: RemarkEvent): [string, string] => (h.action === "fixed" && h.by !== "owner" ? ["fix verified", "ok"] : ACTION[h.action]);

const who = (h: RemarkEvent) => (h.by === "owner" ? "the owner" : h.by === "user" ? "the user" : `reviewer ${h.by}`);

/** The remark's history after it was raised: each answer, verdict and ruling, with its code. */
function historyHTML(r: Remark): string {
  const steps = r.history.slice(1);
  if (!steps.length) return "";
  const step = (h: RemarkEvent) => {
    const [label, tone] = actionOf(h);
    const roles = h.by === "owner" ? OWNER_ROLE : ROLE;
    return `<div class="verdict"><div class="hrow wrap"><span class="tag ${tone}">${esc(label)}</span><span class="mut">${esc(who(h))} · ${esc(h.commit.slice(0, 10))} · ${esc(h.at.slice(0, 16).replace("T", " "))}</span></div>${h.text ? `<div class="mtext">${lines(h.text)}</div>` : ""}${h.locations.map((x) => extractHTML(x, roles)).join("")}</div>`;
  };
  return `<section class="card"><h2>History</h2>${steps.map(step).join("")}</section>`;
}

/** What the remark waits for, in a sentence. */
const NEXT: Record<NonNullable<ReturnType<typeof waitingFor>>, string> = {
  owner: "Waiting for the owner: a fix or a dispute.",
  reviewer: "Waiting for its reviewer's next pass, to judge the owner's answer.",
  user: "Waiting for you: the reviewer refused the owner's dispute. Accept the dispute (the remark is closed) or refuse it (the owner fixes it).",
};

export interface PointPageContext {
  project: string;
  evaluation: Evaluation;
  /** How many remarks the evaluation has: the last one has no Next. */
  count: number;
  css: string;
  icon: string;
}

/** The HTML of a remark's page, at findings/<number>.html. */
export function pointPageHTML(r: Remark, ctx: PointPageContext): string {
  const e = ctx.evaluation;
  const criterion = e.criteria.find((c) => c.id === r.criterion)?.name ?? r.criterion;
  const link = (n: number, label: string) => (n >= 1 && n <= ctx.count ? `<a class="btn sm" href="${n}.html">${label}</a>` : `<span class="btn sm" aria-disabled="true">${label}</span>`);
  const nav = `<nav class="pnav hrow" aria-label="Remarks">${link(r.number - 1, "← Previous")}<a class="btn sm" href="../index.html">Back to the review</a>${link(r.number + 1, "Next →")}<span class="sp"></span><span class="mut">Remark ${r.number} of ${ctx.count}</span></nav>`;
  const next = waitingFor(r);
  const raised = r.history[0];
  const where = r.criterion === ACCEPTANCE
    ? `<section class="card"><h2>Where</h2><p class="mut">On the request: the Request tab of the <a href="../index.html">review</a> shows the item and what Acceptance saw.</p></section>`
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
      <div class="hrow wrap">${badge(r.score, "", undefined, r.minimum)}<span class="chip">${esc(criterion)}</span>${statusTag(r)}${raised ? `<span class="mut">raised by ${esc(r.agent)} at ${esc(raised.commit.slice(0, 10))}</span>` : ""}</div>
      <h1 class="ptitle">${esc(r.title)}</h1>
      ${block("Problem", r.detail)}${block("Fix", r.fix)}
      ${next ? `<p class="mut">${esc(NEXT[next])}</p>` : `<p class="mut">Closed: ${esc(STATE_LABEL[r.state])}.</p>`}
    </section>
    ${where}
    ${historyHTML(r)}
    ${nav}
  </main>
</body>
</html>
`;
}
