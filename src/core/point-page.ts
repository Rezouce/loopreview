// The page of one point of a round: a static HTML file next to the evaluation's page
// (findings/<n>.html), with the point, its code, and for an earlier point the owner's answer and
// the reviewers' verdicts. It holds that point only, without the page's app, and links to its
// neighbours and back by relative paths with no anchor: it works opened from a file:/// link.

import { ACCEPTANCE, type Evaluation, type Extract, type ResponseStatus, type RoundPoint, type Verdict } from "./model.ts";
import { lineNumber, locationText } from "./extracts.ts";
import { badge, esc, lines } from "./html.ts";

/** An extract longer than this is folded: the reader opens it. */
export const FOLD_LINES = 30;

/** The folder of the points' pages, next to the evaluation's page. */
export const FINDINGS_DIR = "findings";

/** A point's page, from the evaluation's page. */
export const pointHref = (n: number) => `${FINDINGS_DIR}/${n}.html`;

/** The colour of a point's status, the same in the Review tab and on its page: none while new, red while open, green once closed. */
export const statusTone = (p: Pick<RoundPoint, "open" | "status">) => (!p.open ? "ok" : p.status === "new" ? "" : "bad");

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
  const shown = x.lines.filter((l) => lineNumber(l) !== null).length;
  const code = x.lines.length > FOLD_LINES ? `<details class="ext-f"><summary>Show the ${shown} lines</summary>${codeRows(x)}</details>` : codeRows(x);
  return `<div class="ext">${head}${code}</div>`;
}

const extractsHTML = (title: string, list: Extract[], none = "") =>
  list.length || none ? `<section class="card"><h2>${esc(title)}</h2>${list.length ? list.map((x) => extractHTML(x)).join("") : `<p class="mut">${esc(none)}</p>`}</section>` : "";

const ANSWER: Record<ResponseStatus, string> = { fixed: "The owner fixed it", other_fix: "The owner fixed it another way", disputed: "The owner disputes it" };
const VERDICT: Record<Verdict, [string, string]> = {
  fixed: ["fix confirmed", "ok"],
  not_fixed: ["not fixed", "bad"],
  agree: ["reviewer agrees", "ok"],
  disagree: ["reviewer disagrees", "bad"],
};

/** For an earlier point: the owner's answer with its code (after), and the reviewers' verdicts, with where a fix they refuse still fails. */
function answerHTML(p: RoundPoint): string {
  const r = p.response;
  if (!r) return "";
  const after = r.locations.map((x) => extractHTML(x, OWNER_ROLE)).join("");
  const verdicts = (p.verdicts ?? []).map(
    (v) => `<div class="verdict"><div class="hrow wrap"><span class="tag ${VERDICT[v.verdict][1]}">${VERDICT[v.verdict][0]}</span><span class="mut">${esc(v.agent)}</span></div>${v.note ? `<div>${lines(v.note)}</div>` : ""}${(v.locations ?? []).map((x) => extractHTML(x)).join("")}</div>`,
  );
  const none = p.status === "accepted by the user" ? "The user accepted the owner's answer." : "No reviewer judged the answer.";
  return `<section class="card"><h2>${ANSWER[r.status]}</h2><div class="mtext">${lines(r.text)}</div>${after ? `<h3 class="sub">After: the code the owner points at</h3>${after}` : ""}</section>
    <section class="card"><h2>The reviewers' verdicts</h2>${verdicts.length ? verdicts.join("") : `<p class="mut">${none}</p>`}</section>`;
}

export interface PointPageContext {
  project: string;
  evaluation: Evaluation;
  /** How many points the round has: the last one has no Next. */
  count: number;
  css: string;
  icon: string;
}

/** The HTML of a point's page, at findings/<number>.html. */
export function pointPageHTML(p: RoundPoint, ctx: PointPageContext): string {
  const e = ctx.evaluation;
  const criterion = e.criteria.find((c) => c.id === p.criterion)?.name ?? p.criterion;
  const link = (n: number, label: string) => (n >= 1 && n <= ctx.count ? `<a class="btn sm" href="${n}.html">${label}</a>` : `<span class="btn sm" aria-disabled="true">${label}</span>`);
  const nav = `<nav class="pnav hrow" aria-label="Points">${link(p.number - 1, "← Previous")}<a class="btn sm" href="../index.html">Back to the review</a>${link(p.number + 1, "Next →")}<span class="sp"></span><span class="mut">Point ${p.number} of ${ctx.count}</span></nav>`;
  const status = `<span class="tag ${statusTone(p)}">${esc(p.status)}</span>`;
  const before = p.previous !== null ? `<span class="mut">Point ${p.previous} in the previous round</span>` : "";
  const where = p.criterion === ACCEPTANCE
    ? `<section class="card"><h2>Where</h2><p class="mut">On the request: the Request tab of the <a href="../index.html">review</a> shows the item and what Acceptance saw.</p></section>`
    : extractsHTML(p.response ? "Before: where the point was" : "Where", p.locations, "No code: the point is about the change as a whole.");
  const title = `${p.number}. ${p.title} · #${e.id} ${e.head} · ${ctx.project} · LoopReview`.replace(/[<&]/g, "");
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
  <header class="top"><a class="brand" href="../index.html"><span class="logo"></span>LoopReview</a><span class="crumbs"><span class="crumb-sep">/</span>${esc(ctx.project)}<span class="crumb-sep">/</span>Evaluation #${e.id}<span class="crumb-sep">/</span>Point ${p.number}</span></header>
  <main class="page narrow">
    ${nav}
    <section class="card">
      <div class="hrow wrap">${badge(p.score, "", undefined, p.minimum)}<span class="chip">${esc(criterion)}</span>${status}${before}</div>
      <h1 class="ptitle">${esc(p.title)}</h1>
      ${block("Problem", p.detail)}${block("Fix", p.fix)}
    </section>
    ${where}
    ${answerHTML(p)}
    ${nav}
  </main>
</body>
</html>
`;
}
