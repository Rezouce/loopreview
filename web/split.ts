import { AXES, AXIS_NAMES, chunksDepthFirst, isWebUrl, pullRequestNumber, type Change, type ChunkRating, type Level, type RatedCode, type Split, type SplitChunk } from "../src/core/chunks.ts";
import { isOpen, VERIFY, type Evaluation, type Extract, type Remark } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { pageHead } from "./shell.ts";
import { esc } from "../src/core/html.ts";
import { remarkHref } from "../src/core/remark-page.ts";
import { reviewers } from "../src/core/scores.ts";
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

const LEVEL_TAG: Record<Level, string> = { low: "good", medium: "warn", high: "bad" };

const ratedCodeText = (c: RatedCode) => `${c.path}:${c.lineStart}${c.lineEnd !== c.lineStart ? `–${c.lineEnd}` : ""}${c.side === "base" ? " before the change" : ""}`;

/**
 * A chunk's three levels at a glance, then why each one holds and the code it is based on; a note
 * when no agent rated it yet.
 */
function ratingHTML(r: ChunkRating | null): string {
  if (!r) return `<div class="chunk-rating mut">Not rated yet: lr split --rate gets an agent to rate it.</div>`;
  const tags = AXES.map((a) => `<span class="tag ${LEVEL_TAG[r[a].level]}" title="${esc(r[a].why)}">${esc(AXIS_NAMES[a])} · ${esc(r[a].level)}</span>`).join(" ");
  const reasons = AXES.map(
    (a) =>
      `<div class="rating-axis"><b>${esc(AXIS_NAMES[a])}: ${esc(r[a].level)}.</b> ${esc(r[a].why)}${r[a].code
        .map((c) => `<div class="mut"><span class="mono">${esc(ratedCodeText(c))}</span> ${esc(c.note)}</div>`)
        .join("")}</div>`,
  ).join("");
  return `<details class="chunk-rating"><summary>${tags}</summary>${reasons}</details>`;
}

interface ChunkView {
  chunk: SplitChunk;
  depth: number;
  /** The open remarks that show its code, by number; null when the branch has no remark and no reviewer handed in. */
  open: Remark[] | null;
  /** Whether a reviewer handed in on this head and none is at work: a chunk with no open remark is then clean. */
  reviewedHere: boolean;
  /** Whether a reviewer is still at work: more remarks may come. */
  atWork: boolean;
  after: SplitChunk | undefined;
}

/** A chunk with the open remarks that show its code, once the branch has remarks or a reviewer handed in. */
function chunkView(split: Split, chunk: SplitChunk, depth: number, remarks: Remark[], e: Evaluation, headName: (path: string) => string): ChunkView {
  // Verify's remarks are about the request, not the code: only a reviewer's say the code was looked at.
  const codeRemarks = remarks.filter((r) => r.criterion !== VERIFY);
  const reviewed = codeRemarks.length > 0 || reviewers(e).some((a) => a.status === "done");
  const open = reviewed ? codeRemarks.filter((p) => isOpen(p) && chunk.changes.some((c) => touches(e, p, c, headName))).sort((a, b) => a.number - b.number) : null;
  const atWork = reviewers(e).some((a) => a.status === "waiting");
  const reviewedHere = !atWork && reviewers(e).some((a) => a.status === "done" && a.headSha === e.headSha);
  return { chunk, depth, open, reviewedHere, atWork, after: chunk.after ? split.chunks.find((x) => x.branch === chunk.after) : undefined };
}

/**
 * The open remarks on a chunk's code, each linked to its page; nothing on a branch no reviewer
 * looked at. A chunk with none is clean only once a reviewer handed in on this head: code that
 * came after the last pass is not reviewed yet.
 */
function chunkRemarks({ open, reviewedHere, atWork }: ChunkView): string {
  const busy = atWork ? `<span class="tag warn">reviewers at work</span>` : "";
  if (open === null) return busy;
  if (!open.length) return reviewedHere ? `<span class="mut">no open remark on its code</span>` : busy || `<span class="mut">not reviewed on this head</span>`;
  return `<span class="tag warn chunk-open">${plural(open.length, "open remark")}</span>${busy}`;
}

/** Each open remark on a chunk's code, its number and its title linking to its page. */
const remarkRows = ({ open }: ChunkView) =>
  open?.length ? `<div class="chunk-remarks">${open.map((r) => `<div><a href="${remarkHref(r.number)}">Remark ${r.number}</a> <span class="mut">${esc(r.title)}</span></div>`).join("")}</div>` : "";

function chunkCard(view: ChunkView): string {
  const { chunk: c, depth, after } = view;
  return `<section class="card chunk" style="margin-left:${depth * 1.5}rem">
    <div class="hrow wrap"><b>${esc(c.title)}</b>${chunkRemarks(view)}<span class="sp"></span>${pullRequestAddressHTML(c.pullRequestUrl)}</div>
    <div class="mut"><span class="mono">${esc(c.branch)}</span> → <span class="mono">${esc(c.pullRequestBase)}</span> · <span class="plus">+${c.added}</span> <span class="minus">−${c.removed}</span>${after ? ` · comes after “${esc(after.title)}”` : ""}</div>
    ${ratingHTML(c.rating)}${remarkRows(view)}<div class="chunk-changes">${c.changes.map((change) => changeRow(change, c.sharedChangeIds.includes(change.id))).join("")}</div></section>`;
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
  document.title = `#${e.id} ${e.head} · split · ${data.project} · LoopReview`;
  app.innerHTML = splitHTML(data);
  window.scrollTo(0, 0);
}
