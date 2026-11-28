import type { Actor, Manifest, Participant, ThreadStatus, ThreadView } from "../src/core/model.ts";
import { waitingFor } from "../src/core/turn.ts";
import { targetShort } from "./targets.ts";
import { avatar, KIND_LABEL, STATUS_CLASS, STATUS_LABEL } from "./ui.ts";
import { esc, plural } from "./util.ts";

/** Most urgent first: a disputed thread waits for a human, an open one for the owner. */
export const STATUS_ORDER: ThreadStatus[] = ["disputed", "open", "fixed", "resolved"];

export type ThreadFilter = "all" | "waiting" | ThreadStatus;
const FILTERS: ThreadFilter[] = ["all", "waiting", ...STATUS_ORDER];

/**
 * The list shows every thread up to this many rows; past it, resolved threads fold under one line,
 * except those that still fit in the remaining rows. Their titles are the summary of the discussion, so a finished review
 * keeps them in sight.
 */
export const ROWS_SHOWN = 8;
const TITLE_MAX = 90;
/** A period after these does not end a sentence. */
const ABBREVIATION = /(^|[\s(])(e\.g|i\.e|etc|vs|cf|approx)$/i;

/** The lines outside fenced code blocks (``` or ~~~, three or more, closed by a fence as long). */
function outsideFences(body: string): string[] {
  const out: string[] = [];
  let fence = "";
  for (const line of body.split(/\r?\n/)) {
    // A backtick fence has no backtick after it on its line: "```ts x``` is wrong" is inline code.
    const m = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (m && m[1]![0] === fence[0] && m[1]!.length >= fence.length && !m[2]!.trim()) fence = "";
    } else if (m) fence = m[1]!;
    else out.push(line);
  }
  return out;
}

/** The threads of the list (drafts are not shown), by status urgency, then by id. */
export function orderThreads<T extends Pick<ThreadView, "id" | "status" | "draft">>(threads: T[]): T[] {
  return threads.filter((t) => !t.draft).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.id - b.id);
}

/** A one-line title from a comment body: its first sentence, without markdown. */
export function threadTitle(body: string, max = TITLE_MAX): string {
  const text = outsideFences(body)
    .map((l) =>
      l
        .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/(\*\*|__)(.+?)\1/g, "$2")
        .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,:;!?]|$)/g, "$1$2")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .find((l) => l !== "");
  if (!text) return "";
  let end = -1;
  for (const m of text.matchAll(/[.!?](?=\s|$)/g)) {
    if (m[0] === "." && ABBREVIATION.test(text.slice(0, m.index))) continue;
    end = m.index;
    break;
  }
  const sentence = end === -1 ? text : text.slice(0, end + 1);
  const clean = sentence.replace(/[.:;]$/, "");
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + "…" : clean;
}

/**
 * Whether a thread waits for the viewer: the owner's turn (ADR 0004) for the owner, a reviewer's
 * answer on the threads they opened, and for a human every disputed thread, which needs their decision.
 */
export function waitsForViewer(review: { participants: Participant[]; threads: ThreadView[] }, me: Actor): (t: ThreadView) => boolean {
  const mine = new Set(waitingFor(review, me).map((t) => t.id));
  return (t) => !t.draft && (mine.has(t.id) || (!me.agent && t.status === "disputed"));
}

export const filterKey = (me: Actor) => `loopreview.threadFilter.${me.pid ?? me.name}`;

export function readThreadFilter(me: Actor, storage: () => Storage | undefined = () => globalThis.localStorage): ThreadFilter {
  try {
    const v = storage()?.getItem(filterKey(me));
    return FILTERS.includes(v as ThreadFilter) ? (v as ThreadFilter) : "all";
  } catch {
    return "all";
  }
}

export function saveThreadFilter(me: Actor, f: ThreadFilter, storage: () => Storage | undefined = () => globalThis.localStorage) {
  try {
    storage()?.setItem(filterKey(me), f);
  } catch {}
}

/**
 * Which threads of a list show as rows and which fold, for the "All" filter (another filter shows its
 * whole list). Up to `ROWS_SHOWN` threads everything shows. Past it, every unresolved thread shows, and
 * the rows left, less one for the fold line, go to resolved threads, blocking ones (`fix`) first, then
 * the most recent (highest id). A single thread never folds alone. Both lists keep the order they had
 * in `list`.
 */
export function visibleThreads<T extends Pick<ThreadView, "id" | "status" | "kind">>(list: T[], max = ROWS_SHOWN): { shown: T[]; folded: T[] } {
  if (list.length <= max) return { shown: list, folded: [] };
  const resolved = list.filter((t) => t.status === "resolved");
  const room = Math.max(0, max - 1 - (list.length - resolved.length));
  // Folding one thread saves no line: its fold line would take the row.
  if (resolved.length - room < 2) return { shown: list, folded: [] };
  const kept = new Set([...resolved].sort((a, b) => Number(b.kind === "fix") - Number(a.kind === "fix") || b.id - a.id).slice(0, room));
  return { shown: list.filter((t) => t.status !== "resolved" || kept.has(t)), folded: resolved.filter((t) => !kept.has(t)) };
}

/** The fold line: "4 resolved threads", or "3 more resolved threads" when some resolved ones show. */
export const foldLabel = (folded: number, shownResolved: number) => `${folded} ${shownResolved ? "more " : ""}resolved thread${folded === 1 ? "" : "s"}`;

export interface ThreadListInput {
  threads: ThreadView[];
  participants: Participant[];
  me: Actor;
  manifest: Manifest | null;
  filter: ThreadFilter;
  /** The resolved threads are unfolded. */
  showResolved: boolean;
}

export const threadPlace = (t: ThreadView, m: Manifest | null) => (t.target ? targetShort(t.target, m) : `${t.pos.path}:${t.pos.start}`);

const FILTER_LABEL: Record<ThreadFilter, string> = { all: "All", waiting: "Waiting for me", ...STATUS_LABEL };

/**
 * The compact thread list: a filter row, then one row per thread. Its buttons carry `data-act`:
 * `jump` (with `data-tid`), `tlist-filter` (with `data-filter`) and `tlist-resolved`.
 */
export function threadListHTML(x: ThreadListInput): string {
  const all = orderThreads(x.threads);
  if (!all.length) return '<div class="tlist-empty mut">No thread yet.</div>';
  const waits = waitsForViewer({ participants: x.participants, threads: x.threads }, x.me);
  const count = (f: ThreadFilter) => (f === "all" ? all.length : f === "waiting" ? all.filter(waits).length : all.filter((t) => t.status === f).length);
  const chips = FILTERS.filter((f) => f === "all" || f === "waiting" || f === x.filter || count(f) > 0)
    .map(
      (f) =>
        `<button class="tchip${x.filter === f ? " on" : ""}" data-act="tlist-filter" data-filter="${f}" aria-pressed="${x.filter === f}">${FILTER_LABEL[f]}<span class="c">${count(f)}</span></button>`,
    )
    .join("");
  const list = x.filter === "all" ? all : x.filter === "waiting" ? all.filter(waits) : all.filter((t) => t.status === x.filter);
  const row = (t: ThreadView) => {
    const first = t.comments[0];
    const replies = t.comments.slice(1).filter((c) => !c.draft).length;
    const place = threadPlace(t, x.manifest);
    const title = threadTitle(first?.body ?? "") || "(no text)";
    return `<button class="trow${t.status === "resolved" ? " isres" : ""}${t.kind === "fix" ? " isfix" : ""}" data-act="jump" data-tid="${t.id}" title="${esc(title)}">
      <span class="tpills"><span class="pill ${STATUS_CLASS[t.status]}">${STATUS_LABEL[t.status]}</span><span class="pill tk k-${t.kind}">${KIND_LABEL[t.kind]}</span></span><b class="tid">T${t.id}</b><span class="tt">${esc(title)}</span>
      <span class="tmeta">${waits(t) ? '<span class="pill k-warn tme">waiting for you</span>' : ""}<span class="tau">${avatar(t.author, true)}<span class="tan">${esc(t.author.name)}</span></span>
      <span class="tpl${t.target ? "" : " mono"}">${esc(place)}</span><span class="trc" title="${plural(replies, "reply", "replies")}">${replies ? `↩ ${replies}` : ""}</span></span></button>`;
  };
  const { shown, folded } = x.filter === "all" ? visibleThreads(list) : { shown: list, folded: [] };
  let rows = shown.map(row).join("");
  if (folded.length) {
    const label = foldLabel(folded.length, shown.filter((t) => t.status === "resolved").length);
    rows += `<button class="tfold" data-act="tlist-resolved" aria-expanded="${x.showResolved}"><span class="pill k-ok">${label}</span><span class="mut">${x.showResolved ? "Hide" : "Show"}</span></button>`;
    if (x.showResolved) rows += folded.map(row).join("");
  }
  const empty = x.filter === "waiting" ? "Nothing waits for you." : `No ${FILTER_LABEL[x.filter].toLowerCase()} thread.`;
  return `<div class="tfilters" role="group" aria-label="Filter threads">${chips}</div><div class="tlist">${rows || `<div class="tlist-empty mut">${empty}</div>`}</div>`;
}
