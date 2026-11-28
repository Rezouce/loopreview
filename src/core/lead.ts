import type { Manifest } from "./model.ts";

// The Subject card of the Summary leads with what changes for the user, and folds how it is built (ADR 0024).
// A manifest with `details` already says which is which. One written before `details` existed holds both in its
// summary: its first paragraph, or its first sentences, become the lead and the rest is folded. Pure: shared by
// the CLI and the web UI (ADR 0013).

/** The longest summary a manifest may carry, and the longest lead cut out of an older one. */
export const SUMMARY_MAX = 300;

/** The most sentences a published summary may have: it is read by a human before the code. */
export const SUMMARY_SENTENCES = 2;

export interface SummaryParts {
  /** Markdown shown first: what changes for the user. */
  lead: string;
  /** Markdown folded under "How it's built"; empty when there is nothing to fold. */
  details: string;
}

export function summaryParts(m: Pick<Manifest, "summary" | "details"> | null | undefined): SummaryParts {
  const summary = norm(m?.summary ?? "");
  const details = norm(m?.details ?? "");
  if (details) return { lead: summary, details };
  return cutSummary(summary);
}

const norm = (s: string) => s.replace(/\r\n?/g, "\n").trim();

const ITEM = /^\s{0,3}(?:[-*+]|\d{1,3}[.)])\s+/;

interface Block {
  /** The lines before the list, joined. */
  intro: string;
  /** Top-level list items, with their continuation lines. */
  items: string[];
}

function parseBlock(block: string): Block {
  const intro: string[] = [];
  const items: string[] = [];
  for (const line of block.split("\n")) {
    if (ITEM.test(line)) items.push(line.replace(ITEM, "").trim());
    else if (items.length) items[items.length - 1] += " " + line.trim();
    else intro.push(line.trim());
  }
  return { intro: intro.join(" ").trim(), items };
}

/** Cuts a summary that also says how it is built: the lead fits SUMMARY_MAX when it can, the rest is folded. */
export function cutSummary(text: string, max = SUMMARY_MAX): SummaryParts {
  const t = norm(text);
  if (t.length <= max) return { lead: t, details: "" };
  const blocks = t.split(/\n[ \t]*\n/).map((b) => b.trim()).filter(Boolean);
  const first = parseBlock(blocks[0]!);
  const after = blocks.slice(1);

  // "On the review page:" followed by a list: the lead is the intro and what each item is about.
  const listed = first.items.length ? first : first.intro.endsWith(":") && after[0] && parseBlock(after[0]).intro === "" ? parseBlock(after[0]) : null;
  if (listed) {
    const intro = first.intro;
    const list = first.items.length ? [listBody(blocks[0]!), ...after] : after;
    // An intro too long to lead with its list is cut like a paragraph, and the list is folded after it.
    if (intro.length > max) {
      const p = cutParagraph(intro, max);
      return { lead: p.lead, details: [p.rest, ...list].filter(Boolean).join("\n\n") };
    }
    // An intro with no room left for even one item leads alone (2 is the blank line between them).
    const lead = [intro, outline(listed.items, max - intro.length - (intro ? 2 : 0), !intro)].filter(Boolean).join("\n\n");
    // A list that opens the summary is folded whole: the outline only names its items.
    return { lead, details: (intro ? list : blocks).join("\n\n") };
  }

  if (blocks[0]!.length <= max) return { lead: blocks[0]!, details: after.join("\n\n") };
  const p = cutParagraph(blocks[0]!, max);
  return { lead: p.lead, details: [p.rest, ...after].filter(Boolean).join("\n\n") };
}

/** The first sentences of a paragraph, as many as fit, and the rest of it to fold. */
function cutParagraph(text: string, max: number): { lead: string; rest: string } {
  const sentences = splitSentences(text);
  // A first sentence too long on its own loses its asides in the lead, and the paragraph is folded whole.
  if (sentences[0]!.length > max) return { lead: dropAsides(sentences[0]!), rest: text };
  let lead = sentences[0]!;
  let n = 1;
  while (n < sentences.length && lead.length + 1 + sentences[n]!.length <= max) lead += " " + sentences[n++];
  return { lead, rest: sentences.slice(n).join(" ") };
}

// The list of a block that starts with an intro: the lines from its first item on.
function listBody(block: string): string {
  const lines = block.split("\n");
  const i = lines.findIndex((l) => ITEM.test(l));
  return lines.slice(i).join("\n");
}

const LABEL = /^(\*\*|__)(.+?)\1/;

/**
 * Each item by its bold label, or else by its first sentence, as long as they fit in room with the "…" that says
 * some were left out. Empty when no item fits, unless keepOne: a list that opens the summary names at least one.
 */
function outline(items: string[], room: number, keepOne: boolean): string {
  const heads = items.map((it) => {
    const label = LABEL.exec(it)?.[2];
    return (label ?? splitSentences(it)[0] ?? it).trim().replace(/[:.]$/, "");
  });
  const kept: string[] = [];
  let used = 0;
  for (const [i, h] of heads.entries()) {
    const more = i < heads.length - 1 ? 4 : 0;
    if ((kept.length || !keepOne) && used + h.length + 3 + more > room) break;
    kept.push(h);
    used += h.length + 3;
  }
  if (!kept.length) return "";
  if (kept.length < heads.length) kept.push("…");
  return kept.map((h) => `- ${h}`).join("\n");
}

const ABBREV = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|cf|approx|incl|resp|no|fig)$/i;
const CLOSERS = new Set(['"', "'", "”", "’", "*", "_"]);

/**
 * Splits a paragraph into sentences: at ".", "!" or "?" followed by a space and a letter, a digit or an opening
 * mark, never inside a code span, parentheses or brackets, nor after a common abbreviation.
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  const spans = spanEnds(text);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const end = spans.get(i);
    if (end !== undefined) {
      i = end - 1;
      continue;
    }
    if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && depth > 0) depth--;
    if (depth > 0 || (ch !== "." && ch !== "!" && ch !== "?")) continue;
    let j = i + 1;
    while (j < text.length && CLOSERS.has(text[j]!)) j++;
    if (j >= text.length || !/\s/.test(text[j]!)) continue;
    let k = j;
    while (k < text.length && /\s/.test(text[k]!)) k++;
    if (k >= text.length || !/[\p{L}0-9"“'`*_[(]/u.test(text[k]!)) continue;
    if (ch === "." && ABBREV.test(text.slice(start, i))) continue;
    out.push(text.slice(start, j).trim());
    start = k;
    i = k - 1;
  }
  const last = text.slice(start).trim();
  if (last) out.push(last);
  return out;
}

/** The sentence without its parenthesized asides (outside code spans). */
export function dropAsides(sentence: string): string {
  let out = "";
  let depth = 0;
  const spans = spanEnds(sentence);
  for (let i = 0; i < sentence.length; i++) {
    const ch = sentence[i]!;
    const end = spans.get(i);
    if (end !== undefined) {
      // A code span is kept whole, or dropped whole with the aside around it.
      if (depth === 0) out += sentence.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === "(") depth++;
    if (depth === 0) out += ch;
    if (ch === ")" && depth > 0) depth--;
  }
  return out.replace(/[ \t]+([,.;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
}

/** The longest lead cut out of a round's body for the Summary's "Checked by reviewers" (ADR 0025). */
export const ROUND_LEAD_MAX = 200;

export interface RoundLead {
  /** The first sentences of the body, as many as fit; markdown. */
  lead: string;
  /** Whether the body says more than the lead, or the lead is still too long to show whole. */
  more: boolean;
}

/**
 * What a reviewer's round says first: its first paragraph when it is short, or else its first sentences, cut like an
 * older summary (cutSummary). For rounds sent without checks, which tell what was checked in prose.
 */
export function roundLead(body: string, max = ROUND_LEAD_MAX): RoundLead {
  const text = norm(body);
  const { lead, details } = cutSummary(text, max);
  return { lead, more: !!details || lead !== text || lead.length > max };
}

/** The longest title cut out of an attention point's text. */
export const TITLE_MAX = 120;

export interface PointTitle {
  /** Markdown on one line, shown in bold: what the point is about. */
  title: string;
  /** Markdown folded under the title; empty when the title says it all. */
  rest: string;
}

/**
 * The title of an attention point (ADR 0028): its first sentence when it fits, or else that sentence without its
 * parenthesized asides, or else its first clause (cut at ":", ";", a dash or a comma), or else its first words, with
 * "…". A whole first sentence leaves the rest of the text to fold; any shorter title folds the whole text, so that
 * nothing is read out of its sentence. A first paragraph on several lines (an intro and a list) gives its title from
 * its first line, list or heading mark left out, and is folded whole so that it keeps its layout. A link shows its
 * text in the title, and no cut falls inside a code span.
 */
export function pointTitle(text: string, max = TITLE_MAX): PointTitle {
  const t = norm(text);
  if (!t) return { title: "", rest: "" };
  const blocks = t.split(/\n[ \t]*\n/).map((b) => b.trim()).filter(Boolean);
  const lines = blocks[0]!.split("\n");
  const first = lines[0]!.replace(ITEM, "").replace(/^#{1,6}\s+/, "").trim();
  const whole = lines.length === 1 && first === blocks[0];
  const sentences = splitSentences(first);
  const s0 = unlink(sentences[0]!);
  if (s0.length <= max) {
    if (!whole) return { title: endTitle(s0), rest: t };
    return { title: endTitle(s0), rest: [sentences.slice(1).join(" "), ...blocks.slice(1)].filter(Boolean).join("\n\n") };
  }
  const bare = dropAsides(s0);
  if (bare.length <= max) return { title: endTitle(bare), rest: t };
  return { title: `${cutClause(bare, max)}…`, rest: t };
}

/**
 * The code spans of s, as [start, end) ranges: a run of backticks up to the next run of the same length, as in
 * CommonMark. A run never closed is plain text. A scan of the runs, with no regex backtracking.
 */
export function codeSpans(s: string): [number, number][] {
  const runs: [number, number][] = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "`") continue;
    let j = i;
    while (j < s.length && s[j] === "`") j++;
    runs.push([i, j - i]);
    i = j - 1;
  }
  const out: [number, number][] = [];
  for (let r = 0; r < runs.length; r++) {
    const [at, len] = runs[r]!;
    let close = r + 1;
    while (close < runs.length && runs[close]![1] !== len) close++;
    if (close >= runs.length) continue;
    out.push([at, runs[close]![0] + len]);
    r = close;
  }
  return out;
}

/** Each code span's end, by its start. */
const spanEnds = (s: string) => new Map(codeSpans(s));

const LINK = /(!?)\[([^\]\n]+)\]\((?:[^()\s]|\([^()\s]*\))*\)/g;

/** Markdown links and images as their text: "[the store](https://…)" reads "the store". Code spans stay as written. */
export function unlink(s: string): string {
  let out = "";
  let at = 0;
  for (const [a, b] of [...codeSpans(s), [s.length, s.length] as [number, number]]) {
    out += s.slice(at, a).replace(LINK, "$2") + s.slice(a, b);
    at = b;
  }
  return out;
}

// A title is a heading, not a sentence: no final period.
const endTitle = (s: string) => (/[^.]\.$/.test(s) ? s.slice(0, -1) : s);

const CLAUSE = [/\s*[:;]\s/g, /\s+[—–]\s+/g, /,\s/g];

/**
 * The longest start of the sentence that ends at a clause mark and fits, or else at a word; never shorter than a
 * third of max, and never inside a code span (a span too long to keep loses its backticks rather than leave one open).
 */
function cutClause(s: string, max: number): string {
  const min = Math.floor(max / 3);
  const spans = codeSpans(s);
  const inCode = (i: number) => spans.find(([a, b]) => i > a && i < b);
  for (const mark of CLAUSE) {
    let best = -1;
    for (const m of s.matchAll(mark)) if (m.index! >= min && m.index! <= max - 1 && !inCode(m.index!)) best = m.index!;
    if (best >= 0) return s.slice(0, best).trim();
  }
  let space = s.lastIndexOf(" ", max - 1);
  while (space >= min && inCode(space)) space = s.lastIndexOf(" ", space - 1);
  if (space >= min) return s.slice(0, space).replace(/[\s,;:]+$/, "");
  const end = max - 1;
  const open = inCode(end);
  const cut = s.slice(0, end);
  return (open ? cut.slice(0, open[0]) + cut.slice(open[0]).replace(/`/g, "") : cut).replace(/[\s,;:]+$/, "");
}
