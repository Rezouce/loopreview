// The Split tab: shown only on a page whose head was split (lr split --plan).

import { chunksInReviewOrder, isWebUrl, pullRequestNumber, type Change, type Split, type SplitChunk } from "../src/core/chunks.ts";
import type { PageData } from "../src/core/page.ts";
import { ALL_CRITERIA } from "../src/core/scores.ts";
import { pageHead, scoreFiles, type Scored } from "./shell.ts";
import { badge, esc, plural } from "./util.ts";

type ScoredPart = Scored["parts"][number];

/** A whole-file change covers every part of its file; a hunk, the parts with a head line in its span. */
function reviewPartsOverlappingChange(change: Change, files: Scored[]): ScoredPart[] {
  const file = files.find((f) => f.file.path === change.file);
  if (!file) return [];
  if (!change.headLines) return file.parts;
  const { start, end } = change.headLines;
  return file.parts.filter(({ part }) => part.lines.some((l) => l.n !== null && l.n >= start && l.n <= end));
}

const where = (c: Change) => (c.wholeFileReason ? `whole file, ${c.wholeFileReason}` : c.headLines ? `lines ${c.headLines.start}–${c.headLines.end}` : "");

const SHARED_TAG = ` <span class="tag warn" title="Another pull request of the split holds this change too: merged together, git takes it once.">shared</span>`;

function changeRow(change: Change, parts: ScoredPart[], shared: boolean): string {
  const file = parts[0] ? `<a class="mono" href="#code/${esc(parts[0].part.id)}">${esc(change.file)}</a>` : `<span class="mono">${esc(change.file)}</span>`;
  const size = `<span class="plus">+${change.added}</span> <span class="minus">−${change.removed}</span>`;
  return `<div class="crow"><span class="lk mono">${esc(change.id)}</span><div>${file} <span class="mut">${esc(where(change))} · ${size}</span>${shared ? SHARED_TAG : ""}</div></div>`;
}

/** Plain text unless the address is http or https: a link on the page must not run anything. */
function pullRequestLink(url: string | null): string {
  if (!url) return `<span class="tag">no pull request yet</span>`;
  if (!isWebUrl(url)) return `<span class="mono">${esc(url)}</span>`;
  const num = pullRequestNumber(url);
  return `<a href="${esc(url)}" target="_blank" rel="noopener">${num ? `#${esc(num)}` : "pull request"}</a>`;
}

function chunkCard(split: Split, c: SplitChunk, depth: number, files: Scored[]): string {
  const partsByChange = c.changes.map((change) => ({ change, parts: reviewPartsOverlappingChange(change, files) }));
  const scores = partsByChange.flatMap(({ parts }) => parts.map((p) => p.score)).filter((s): s is number => s !== null);
  const worst = scores.length ? Math.min(...scores) : null;
  const after = c.after ? split.chunks.find((x) => x.branch === c.after) : undefined;
  return `<section class="card chunk" style="margin-left:${depth * 1.5}rem">
    <div class="hrow wrap">${badge(worst, "", worst === null ? "Not scored: no evaluated code in it" : "The worst score of the code it holds")}<b>${esc(c.title)}</b><span class="sp"></span>${pullRequestLink(c.pullRequestUrl)}</div>
    <div class="mut"><span class="mono">${esc(c.branch)}</span> → <span class="mono">${esc(c.pullRequestBase)}</span> · <span class="plus">+${c.added}</span> <span class="minus">−${c.removed}</span>${after ? ` · comes after “${esc(after.title)}”` : ""}</div>
    <div class="chunk-changes">${partsByChange.map(({ change, parts }) => changeRow(change, parts, c.sharedChangeIds.includes(change.id))).join("")}</div></section>`;
}

export function splitHTML(data: PageData): string {
  const split = data.split!;
  const files = scoreFiles(data.view, ALL_CRITERIA);
  const chained = split.chunks.filter((c) => c.after).length;
  return `${pageHead(data, "split")}<main class="page">
    <p class="lead">The branch is split into ${plural(split.chunks.length, "pull request")}, each reviewable on its own. ${
      chained ? `${chained === 1 ? "One comes" : `${chained} come`} after another: it targets that branch, and is merged after it.` : "Each one can be merged on its own, in any order."
    }</p>
    ${chunksInReviewOrder(split).map(({ chunk, depth }) => chunkCard(split, chunk, depth, files)).join("")}
  </main>`;
}

export function renderSplit(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · split · ${data.project} · LoopReview`;
  app.innerHTML = splitHTML(data);
  window.scrollTo(0, 0);
}
