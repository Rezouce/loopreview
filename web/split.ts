import { chunksDepthFirst, isWebUrl, pullRequestNumber, type Change, type Split, type SplitChunk } from "../src/core/chunks.ts";
import type { PageData } from "../src/core/page.ts";
import { ALL_CRITERIA, codePoints } from "../src/core/scores.ts";
import { pageHead, scoreFiles, type Scored } from "./shell.ts";
import { badge, esc, plural } from "./util.ts";

type ScoredPart = Scored["parts"][number];

function reviewPartsOverlappingChange(change: Change, files: Scored[]): ScoredPart[] {
  const file = files.find((f) => f.file.path === change.file);
  const span = change.headLines;
  if (!file || !span) return file?.parts ?? [];
  const inSpan = (n: number | null) => n !== null && n >= span.start && n <= span.end;
  return file.parts.filter(({ part }) => part.lines.some((l) => inSpan(l.n)));
}

const where = (c: Change) => (c.wholeFileReason ? `whole file, ${c.wholeFileReason}` : c.headLines ? `lines ${c.headLines.start}–${c.headLines.end}` : "");

const SHARED_TAG = ` <span class="tag warn" title="Another pull request of the split holds this change too: merged together, git takes it once.">shared</span>`;

function changeRow(change: Change, parts: ScoredPart[], shared: boolean): string {
  const file = parts[0] ? `<a class="mono" href="#code/${esc(parts[0].part.id)}">${esc(change.file)}</a>` : `<span class="mono">${esc(change.file)}</span>`;
  const size = `<span class="plus">+${change.added}</span> <span class="minus">−${change.removed}</span>`;
  return `<div class="crow"><span class="lk mono">${esc(change.id)}</span><div>${file} <span class="mut">${esc(where(change))} · ${size}</span>${shared ? SHARED_TAG : ""}</div></div>`;
}

function pullRequestAddressHTML(url: string | null): string {
  if (!url) return `<span class="tag">no pull request yet</span>`;
  if (!isWebUrl(url)) return `<span class="tag warn" title="Not an http or https address, or one with a user name or password: record the pull request again with lr split --link.">invalid address</span>`;
  const num = pullRequestNumber(url);
  return `<a href="${esc(url)}" target="_blank" rel="noopener">${num ? `#${esc(num)}` : "pull request"}</a>`;
}

interface ChunkView {
  chunk: SplitChunk;
  depth: number;
  partsByChange: { change: Change; parts: ScoredPart[] }[];
  worst: number | null;
  after: SplitChunk | undefined;
}

function chunkView(split: Split, chunk: SplitChunk, depth: number, files: Scored[]): ChunkView {
  const partsByChange = chunk.changes.map((change) => ({ change, parts: reviewPartsOverlappingChange(change, files) }));
  // A point on a file outside its parts (no lines, or lines in no part) counts in every chunk that changes the file.
  const onFiles = files.filter((f) => chunk.changes.some((c) => c.file === f.file.path)).flatMap((f) => f.fileLevelPoints.map((p) => p.score));
  const scores = [...partsByChange.flatMap(({ parts }) => parts.map((p) => p.score)), ...onFiles].filter((s): s is number => s !== null);
  return {
    chunk,
    depth,
    partsByChange,
    worst: scores.length ? Math.min(...scores) : null,
    after: chunk.after ? split.chunks.find((x) => x.branch === chunk.after) : undefined,
  };
}

function chunkCard({ chunk: c, depth, partsByChange, worst, after }: ChunkView): string {
  return `<section class="card chunk" style="margin-left:${depth * 1.5}rem">
    <div class="hrow wrap">${badge(worst, "", worst === null ? "Not scored: no evaluated code in it" : "The worst score of the code it holds")}<b>${esc(c.title)}</b><span class="sp"></span>${pullRequestAddressHTML(c.pullRequestUrl)}</div>
    <div class="mut"><span class="mono">${esc(c.branch)}</span> → <span class="mono">${esc(c.pullRequestBase)}</span> · <span class="plus">+${c.added}</span> <span class="minus">−${c.removed}</span>${after ? ` · comes after “${esc(after.title)}”` : ""}</div>
    <div class="chunk-changes">${partsByChange.map(({ change, parts }) => changeRow(change, parts, c.sharedChangeIds.includes(change.id))).join("")}</div></section>`;
}

export function splitHTML(data: PageData): string {
  const split = data.split!;
  const files = scoreFiles(data.view, ALL_CRITERIA, codePoints(data.view.evaluation));
  const chained = split.chunks.filter((c) => c.after).length;
  return `${pageHead(data, "split")}<main class="page">
    <p class="lead">The branch is split into ${plural(split.chunks.length, "pull request")}, each reviewable on its own. ${
      chained === 1
        ? "One comes after another: it targets that branch, and is merged after it."
        : chained
          ? `${chained} come after another one: each targets the branch of the one it comes after, and is merged after it.`
          : "Each one can be merged on its own, in any order."
    }</p>
    ${chunksDepthFirst(split).map(({ chunk, depth }) => chunkCard(chunkView(split, chunk, depth, files))).join("")}
  </main>`;
}

export function renderSplit(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${e.head} · split · ${data.project} · LoopReview`;
  app.innerHTML = splitHTML(data);
  window.scrollTo(0, 0);
}
