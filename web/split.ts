import { chunksDepthFirst, isWebUrl, pullRequestNumber, type Change, type Split, type SplitChunk } from "../src/core/chunks.ts";
import { headLabel, isOpen, type Evaluation, type Extract, type Remark } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { pageHead } from "./shell.ts";
import { badge, esc } from "../src/core/html.ts";
import { MAX_SCORE, reviewers } from "../src/core/scores.ts";
import { plural } from "./util.ts";

/** The code a remark names: where it was raised, where the owner answered it, and where a reviewer says it still fails. */
const codeOf = (r: Remark) => [...r.locations, ...r.history.filter((h) => h.action !== "raised").flatMap((h) => h.locations)];

const overlaps = (l: { lineStart: number; lineEnd: number }, span: Change["headLines"]) => !!span && l.lineStart <= span.end && l.lineEnd >= span.start;

/**
 * Whether a remark shows code of a change. Its lines are read at this evaluation's commits: a line
 * of the head or of the base the change covers, or its file for a change of a whole file. A remark
 * whose code is all at an older commit (an earlier pass's, not answered with code at this head)
 * has lines that cannot be mapped to this head: it counts for every change of its files.
 */
const touches = (e: Pick<Evaluation, "baseSha" | "headSha">, p: Remark, c: Change, headName: (path: string) => string) => {
  // A change names a renamed file as the head does; a line of the base names it as the base did.
  const named = (l: Extract) => (l.side === "base" ? headName(l.path) : l.path) === c.file;
  const code = codeOf(p);
  const now = code.filter((l) => l.commit === (l.side === "head" ? e.headSha : e.baseSha));
  if (!now.length) return code.some((l) => headName(l.path) === c.file);
  return now.some((l) => named(l) && (c.wholeFileReason !== null || overlaps(l, l.side === "head" ? c.headLines : c.baseLines)));
};

const where = (c: Change) => (c.wholeFileReason ? `whole file, ${c.wholeFileReason}` : c.headLines ? `lines ${c.headLines.start}–${c.headLines.end}` : "");

const SHARED_TAG = ` <span class="tag warn" title="Another pull request of the split holds this change too: merged together, git takes it once.">shared</span>`;

function changeRow(change: Change, shared: boolean): string {
  const size = `<span class="plus">+${change.added}</span> <span class="minus">−${change.removed}</span>`;
  return `<div class="crow"><span class="lk mono">${esc(change.id)}</span><div><span class="mono">${esc(change.file)}</span> <span class="mut">${esc(where(change))} · ${size}</span>${shared ? SHARED_TAG : ""}</div></div>`;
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
  worst: number | null;
  /** Whether no open remark shows its code, once a reviewer handed in on this head and none is at work. */
  clean: boolean;
  /** Whether a reviewer is still at work: the score may change. */
  atWork: boolean;
  after: SplitChunk | undefined;
}

/** A chunk with the worst score of the open remarks that show its code. */
function chunkView(split: Split, chunk: SplitChunk, depth: number, remarks: Remark[], e: Evaluation, headName: (path: string) => string): ChunkView {
  const scores = remarks.filter((p) => isOpen(p) && chunk.changes.some((c) => touches(e, p, c, headName))).map((p) => p.score);
  // Once a reviewer has handed in on this head and none is at work, a chunk no open remark touches is clean: 10.
  const atWork = reviewers(e).some((a) => a.status === "waiting");
  const clean = !scores.length && !atWork && reviewers(e).some((a) => a.status === "done" && a.headSha === e.headSha);
  return { chunk, depth, clean, atWork, worst: scores.length ? Math.min(...scores) : clean ? MAX_SCORE : null, after: chunk.after ? split.chunks.find((x) => x.branch === chunk.after) : undefined };
}

/** What a chunk's score stands for, in words next to it: a score is provisional while reviewers are at work. */
function chunkStatus({ worst, clean, atWork }: ChunkView): string {
  if (clean) return "no open remark on its code";
  if (atWork) return worst === null ? "reviewers at work" : "provisional: reviewers at work";
  return worst === null ? "not reviewed on this head" : "worst open remark on its code";
}

function chunkCard(view: ChunkView): string {
  const { chunk: c, depth, worst, atWork, after } = view;
  const status = chunkStatus(view);
  return `<section class="card chunk" style="margin-left:${depth * 1.5}rem">
    <div class="hrow wrap">${badge(worst)}<span class="${atWork ? "tag warn" : "mut"}">${esc(status)}</span><b>${esc(c.title)}</b><span class="sp"></span>${pullRequestAddressHTML(c.pullRequestUrl)}</div>
    <div class="mut"><span class="mono">${esc(c.branch)}</span> → <span class="mono">${esc(c.pullRequestBase)}</span> · <span class="plus">+${c.added}</span> <span class="minus">−${c.removed}</span>${after ? ` · comes after “${esc(after.title)}”` : ""}</div>
    <div class="chunk-changes">${c.changes.map((change) => changeRow(change, c.sharedChangeIds.includes(change.id))).join("")}</div></section>`;
}

export function splitHTML(data: PageData): string {
  const split = data.split!;
  const remarks = data.view.remarks;
  const renamed = new Map(data.view.files.filter((f) => f.oldPath && f.oldPath !== f.path).map((f) => [f.oldPath!, f.path] as const));
  const headName = (path: string) => renamed.get(path) ?? path;
  const chained = split.chunks.filter((c) => c.after).length;
  return `${pageHead(data, "split")}<main class="page">
    <p class="lead">The branch is split into ${plural(split.chunks.length, "pull request")}, each reviewable on its own. ${
      chained === 1
        ? "One comes after another: it targets that branch, and is merged after it."
        : chained
          ? `${chained} come after another one: each targets the branch of the one it comes after, and is merged after it.`
          : "Each one can be merged on its own, in any order."
    }</p>
    ${chunksDepthFirst(split).map(({ chunk, depth }) => chunkCard(chunkView(split, chunk, depth, remarks, data.view.evaluation, headName))).join("")}
  </main>`;
}

export function renderSplit(app: HTMLElement, data: PageData) {
  const e = data.view.evaluation;
  document.title = `#${e.id} ${headLabel(e.head)} · split · ${data.project} · LoopReview`;
  app.innerHTML = splitHTML(data);
  window.scrollTo(0, 0);
}
