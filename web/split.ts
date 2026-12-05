// The Split tab, once the branch is split (lr split --plan): each chunk with its branch,
// the branch its pull request targets, its changes, and the worst score of the code it holds. A
// chunk that comes after another sits under it. The tab shows only on a page whose head was split.

import type { PageData } from "../src/core/page.ts";
import { ALL_CRITERIA } from "../src/core/scores.ts";
import { chunkTree, prNumber, type Change, type Split, type SplitChunk } from "../src/core/chunks.ts";
import { pageHead, scoreFiles, type Scored } from "./shell.ts";
import { badge, esc, plural } from "./util.ts";

/** The parts of the evaluation a change covers: same file, a changed line in its lines. */
function partsOf(change: Change, files: Scored[]): Scored["parts"] {
  const file = files.find((f) => f.file.path === change.file);
  if (!file) return [];
  if (!change.lines) return file.parts;
  const { start, end } = change.lines;
  return file.parts.filter(({ part }) => part.lines.some((l) => l.n !== null && l.n >= start && l.n <= end));
}

const where = (c: Change) => (c.whole ? `whole file, ${c.whole}` : c.lines ? `lines ${c.lines.start}–${c.lines.end}` : "");

function chunkCard(split: Split, c: SplitChunk, depth: number, files: Scored[]): string {
  const parts = c.changes.flatMap((x) => partsOf(x, files));
  const scores = parts.map((p) => p.score).filter((s): s is number => s !== null);
  const score = scores.length ? Math.min(...scores) : null;
  const after = c.after ? split.chunks.find((x) => x.branch === c.after) : undefined;
  const num = c.pr ? prNumber(c.pr) : null;
  const pr = c.pr ? `<a href="${esc(c.pr)}" target="_blank" rel="noopener">${num ? `#${esc(num)}` : "pull request"}</a>` : `<span class="tag">no pull request yet</span>`;
  const rows = c.changes
    .map((x) => {
      const first = partsOf(x, files)[0];
      const name = first ? `<a class="mono" href="#code/${esc(first.part.id)}">${esc(x.file)}</a>` : `<span class="mono">${esc(x.file)}</span>`;
      return `<div class="crow"><span class="lk mono">${esc(x.id)}</span><div>${name} <span class="mut">${esc(where(x))} · <span class="plus">+${x.added}</span> <span class="minus">−${x.removed}</span></span>${c.shared.includes(x.id) ? ` <span class="tag warn" title="Another pull request of the split holds this change too: merged together, git takes it once.">shared</span>` : ""}</div></div>`;
    })
    .join("");
  return `<section class="card chunk" style="margin-left:${depth * 1.5}rem">
    <div class="hrow wrap">${badge(score, "", score === null ? "Not scored: no evaluated code in it" : "The worst score of the code it holds")}<b>${esc(c.title)}</b><span class="sp"></span>${pr}</div>
    <div class="mut"><span class="mono">${esc(c.branch)}</span> → <span class="mono">${esc(c.target)}</span> · <span class="plus">+${c.added}</span> <span class="minus">−${c.removed}</span>${after ? ` · comes after “${esc(after.title)}”` : ""}</div>
    <div class="chunk-changes">${rows}</div></section>`;
}

export function splitHTML(data: PageData): string {
  const split = data.split!;
  const files = scoreFiles(data.view, ALL_CRITERIA);
  const chained = split.chunks.filter((c) => c.after).length;
  return `${pageHead(data, "split")}<main class="page">
    <p class="lead">The branch is split into ${plural(split.chunks.length, "pull request")}, each reviewable on its own. ${
      chained ? `${chained === 1 ? "One comes" : `${chained} come`} after another: it targets that branch, and is merged after it.` : "Each one can be merged on its own, in any order."
    }</p>
    ${chunkTree(split).map(({ chunk, depth }) => chunkCard(split, chunk, depth, files)).join("")}
  </main>`;
}

export function renderSplit(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · split · ${data.project} · LoopReview`;
  app.innerHTML = splitHTML(data);
  window.scrollTo(0, 0);
}
