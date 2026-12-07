// The code a remark is about: the locations a reviewer or the owner gives (ranges, never code), read
// back and checked, and the code lr extracts for each with git at the commit of its side.

import { LOCATION_ROLES, SIDES, type DiffLine, type Extract, type FileDiff, type Location, type LocationRole, type Side } from "./model.ts";

/** What lr reads a location's code from: the files at the change's two commits, and its diff for the marks. */
export interface CodeSource {
  commit(side: Side): string;
  /** The file's text at the commit of the side; null when that commit holds no such file. */
  read(path: string, side: Side): string | null;
  diff: FileDiff[];
  /** The reviewer's checkout, where an absolute path it gives starts. */
  checkout?: string;
}

/** The longest note a location may have: one sentence on why the place is shown. */
export const LOCATION_NOTE_MAX = 240;

const toSlashes = (path: string) => path.replace(/\\/g, "/");
const withoutDotSlash = (path: string) => path.replace(/^(\.\/)+/, "");
const withoutLineBreaks = (path: string) => path.replace(/^[\r\n]+|[\r\n]+$/g, "");

/**
 * A file a reviewer names, from the root of the repository (or of its checkout when the path is
 * absolute), by its name at the commit of its side: a renamed file named the other way gets the
 * name of that side. A name git holds is kept as written, a backslash or a line break at its ends
 * included, before dropping the line breaks around it and reading backslashes as slashes.
 */
export function citedPath(file: string, side: Side, src: CodeSource): string {
  const root = toSlashes(src.checkout ?? "").replace(/\/+$/, "");
  const inCheckout = root && toSlashes(file).toLowerCase().startsWith(`${root.toLowerCase()}/`) ? file.slice(root.length + 1) : file;
  const exact = withoutDotSlash(inCheckout);
  const trimmed = withoutLineBreaks(exact);
  const path = withoutDotSlash(toSlashes(trimmed));
  const known = [exact, trimmed, path].find((p) => src.read(p, side) !== null);
  if (known !== undefined) return known;
  const renamed = src.diff.find((f) => f.path !== f.oldPath && (side === "base" ? f.path : f.oldPath) === path);
  return renamed ? (side === "base" ? renamed.oldPath : renamed.path) : path;
}

/** A file's lines, without the line break that ends the last one. */
export const fileLines = (text: string): string[] => {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

/** The head line after a hunk's last line: a hunk of removals only sits after its new start. */
const lineAfter = (h: FileDiff["hunks"][number]) => (h.newCount ? h.newStart + h.newCount : h.newStart + 1);

/** The lines the change removed from a file, by the head line that follows them. */
function removedBefore(f: FileDiff): Map<number, DiffLine[]> {
  const res = new Map<number, DiffLine[]>();
  for (const h of f.hunks) {
    let pending: DiffLine[] = [];
    for (const l of h.lines) {
      if (l.t === "-") pending.push(l);
      else {
        if (pending.length && l.n !== null) res.set(l.n, pending);
        pending = [];
      }
    }
    if (pending.length) res.set(lineAfter(h), pending);
  }
  return res;
}

/** A location's lines, marked by the diff: + for an added line; at the base, − for a removed one; at the head, the removed lines among them. */
function marked(loc: Location, lines: string[], diff: FileDiff[]): DiffLine[] {
  const range = lines.slice(loc.lineStart - 1, loc.lineEnd);
  if (loc.side === "base") {
    const f = diff.find((x) => x.oldPath === loc.path && x.status !== "added");
    const removed = new Set(f?.hunks.flatMap((h) => h.lines.filter((l) => l.t === "-").map((l) => l.o)) ?? []);
    return range.map((text, i) => ({ t: removed.has(loc.lineStart + i) ? "-" : " ", o: loc.lineStart + i, n: null, text }));
  }
  const f = diff.find((x) => x.path === loc.path && x.status !== "deleted");
  const added = new Set(f?.hunks.flatMap((h) => h.lines.filter((l) => l.t === "+").map((l) => l.n)) ?? []);
  const before = f ? removedBefore(f) : new Map<number, DiffLine[]>();
  return range.flatMap((text, i) => {
    const n = loc.lineStart + i;
    const line: DiffLine = { t: added.has(n) ? "+" : " ", o: null, n, text };
    return i > 0 ? [...(before.get(n) ?? []).map((l) => ({ ...l, n: null })), line] : [line];
  });
}

/** A location's code, read with git at the commit of its side, or why it cannot be read. */
export function extract(loc: Location, src: CodeSource): Extract | string {
  const text = src.read(loc.path, loc.side);
  const name = JSON.stringify(loc.path.slice(0, 80));
  if (text === null) return `${name} is no file of the ${loc.side}: give its path from the root of the repository, as the ${loc.side} names it`;
  if (text.includes("\0")) return `${name} is a binary file: point at a text file`;
  const lines = fileLines(text);
  if (loc.lineEnd > lines.length)
    return `lines ${loc.lineStart}-${loc.lineEnd} of ${name} fall outside the file, which has ${lines.length} line${lines.length === 1 ? "" : "s"} in the ${loc.side}`;
  return { ...loc, commit: src.commit(loc.side), lines: marked(loc, lines, src.diff) };
}

const asLineNumber = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);

export interface LocationRules {
  /** The role every location gets, instead of the one given (an owner's response). */
  role?: LocationRole;
  /** The side every location gets (an owner's response: the new head). */
  side?: Side;
}

/**
 * A location given as JSON (`path`, `line_start`, `line_end`, `side`, `role`, `note`), its path as
 * written, or all that is wrong with its fields, at once. Reviewers' and owners' locations are
 * read by these same rules.
 */
export function parseLocation(o: Record<string, unknown>, rules: LocationRules = {}): { location: Location; issues?: undefined } | { issues: string[] } {
  const own: string[] = [];
  const first = asLineNumber(o.line_start);
  const last = asLineNumber(o.line_end);
  for (const k of ["line_start", "line_end"] as const)
    if (asLineNumber(o[k]) === null) own.push(`its ${k} ${JSON.stringify(o[k] ?? null)} is not a line number: give a JSON number, whole and from 1`);
  const side = rules.side ?? SIDES.find((s) => s === o.side);
  if (!side) own.push(`its side ${JSON.stringify(o.side ?? null)} is neither head nor base`);
  const role = rules.role ?? LOCATION_ROLES.find((r) => r === o.role);
  if (!role) own.push(`its role ${JSON.stringify(o.role ?? null)} is none of ${LOCATION_ROLES.join(", ")}`);
  const note = typeof o.note === "string" ? o.note.trim() : "";
  if (!note) own.push("it has no note: say in one sentence why this place is shown");
  if (note.length > LOCATION_NOTE_MAX) own.push(`its note is longer than ${LOCATION_NOTE_MAX} characters`);
  const given = typeof o.path === "string" && o.path.trim() ? o.path : null;
  if (!given) own.push("it has no path");
  if (own.length || !given || first === null || last === null || !side || !role) return { issues: own };
  return { location: { path: given, lineStart: Math.min(first, last), lineEnd: Math.max(first, last), side, role, note } };
}

/** The locations given as JSON, each with its code, or all that keeps lr from reading them, at once. */
export function readLocations(raw: unknown, src: CodeSource): { locations: Extract[]; issues: string[] } {
  if (raw === undefined || raw === null) return { locations: [], issues: [] };
  if (!Array.isArray(raw)) return { locations: [], issues: ["its locations are no list"] };
  const locations: Extract[] = [];
  const issues: string[] = [];
  raw.forEach((x, i) => {
    const at = `location ${i + 1}`;
    if (!x || typeof x !== "object") return void issues.push(`${at} is no object`);
    const parsed = parseLocation(x as Record<string, unknown>);
    if (parsed.issues) return void issues.push(`${at}: ${parsed.issues.join("; ")}`);
    const read = readAt(parsed.location, src);
    if (typeof read === "string") issues.push(`${at}: ${read}`);
    else locations.push(read);
  });
  return { locations, issues };
}

/** A location's code, its path read as the side of its lines names the file: see citedPath. */
export const readAt = (loc: Location, src: CodeSource) => extract({ ...loc, path: citedPath(loc.path, loc.side, src) }, src);

/** Where a location is, as lr show and the prompts write it: path and lines, and "before the change" at the base. */
export const locationText = (l: Pick<Location, "path" | "lineStart" | "lineEnd" | "side">) =>
  `${l.path}:${l.lineStart}${l.lineEnd !== l.lineStart ? `-${l.lineEnd}` : ""}${l.side === "base" ? " before the change" : ""}`;

/** Where a remark is, in a few words: its first problem location, else its first one, else the whole change. */
export function whereText(locations: Location[], acceptance = false): string {
  if (acceptance) return "the request";
  const first = locations.find((l) => l.role === "problem") ?? locations[0];
  if (!first) return "whole change";
  const more = locations.length - 1;
  return `${locationText(first)}${more ? ` and ${more} more place${more === 1 ? "" : "s"}` : ""}`;
}

/** The number of a line of an extract, in the commit it comes from. */
export const lineNumber = (l: DiffLine) => l.n ?? l.o;

/** How many lines of an extract a prompt shows: a reviewer reads the rest with git. */
const PROMPT_LINES = 60;

/** An extract as a prompt shows it: where, at which commit, why, and its code with its marks. */
export function extractText(x: Extract): string {
  const shown = x.lines.slice(0, PROMPT_LINES);
  const width = String(Math.max(...shown.map((l) => lineNumber(l) ?? 0), 1)).length;
  const code = shown.map((l) => `${String(lineNumber(l) ?? "").padStart(width)} ${l.t} ${l.text}`).join("\n");
  const more = x.lines.length - shown.length;
  const fence = x.lines.some((l) => l.text.includes("```")) ? "~~~~" : "```";
  return `${x.role}: ${locationText(x)}, at ${x.commit.slice(0, 10)}. ${x.note}\n${fence}\n${code}\n${fence}${more ? `\n(${more} more lines: read them with git)` : ""}`;
}
