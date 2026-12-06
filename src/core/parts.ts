import type { DiffLine, EvalFile, FileDiff, FindingSnapshot, LineVersion, Part, Place } from "./model.ts";

// Small parts let the colours point at the problem: a part ends where unchanged code separates two
// changes (once it has PART_MIN changed lines), at a blank line past PART_TARGET, and at PART_MAX.
export const PART_MIN = 4;
export const PART_TARGET = 12;
/** Hard limit when no context or blank line comes. */
export const PART_MAX = 40;

const changed = (l: DiffLine) => l.t !== " ";

/** Cuts one hunk into parts, each with at least one change. */
export function sliceHunk(lines: DiffLine[]): DiffLine[][] {
  const left = lines.reduce((n, l) => n + (changed(l) ? 1 : 0), 0);
  const out: DiffLine[][] = [];
  let cur: DiffLine[] = [];
  let count = 0;
  let rest = left;
  for (const line of lines) {
    cur.push(line);
    if (changed(line)) {
      count++;
      rest--;
    }
    const blank = !line.text.trim();
    // Leave no tiny tail: cut only when enough changes remain for a part of their own.
    const cut = (count >= PART_MIN && line.t === " ") || (count >= PART_TARGET && blank) || count >= PART_MAX;
    if (rest >= PART_MIN - 1 && cut) {
      out.push(cur);
      cur = [];
      count = 0;
    }
  }
  if (cur.length) {
    if (!cur.some(changed) && out.length) out[out.length - 1]!.push(...cur);
    else out.push(cur);
  }
  return out.filter((p) => p.some(changed));
}

/** The diff cut into parts, numbered P1, P2… in file order; binary and generated files are not cut. */
export function cutParts(files: FileDiff[], isGenerated: (path: string) => boolean): EvalFile[] {
  let n = 0;
  return files.map((f) => {
    // A deleted file has no code left to score, and a rewrite can delete thousands of lines:
    // agents get its name and size, and read it with git when they need to.
    const skipped = f.binary ? "binary" : f.status === "deleted" ? "deleted" : isGenerated(f.path) ? "generated" : null;
    const parts: Part[] = skipped
      ? []
      : f.hunks.flatMap((h) => sliceHunk(h.lines)).map((lines) => ({ id: `P${++n}`, path: f.path, lines }));
    return {
      path: f.path,
      oldPath: f.oldPath,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      skipped,
      parts,
    };
  });
}

/** The line range a part covers, on the new version, or on the old one when it only removes lines. */
export function partRange(part: Part): { side: "new" | "old"; start: number; end: number } {
  const news = part.lines.filter((l) => l.t !== "-" && l.n !== null).map((l) => l.n!);
  const onlyRemoves = !part.lines.some((l) => l.t === "+");
  if (!onlyRemoves && news.length) return { side: "new", start: Math.min(...news), end: Math.max(...news) };
  const olds = part.lines.filter((l) => l.o !== null).map((l) => l.o!);
  return { side: "old", start: Math.min(...olds), end: Math.max(...olds) };
}

/** A line's number in one version of its file: null for a line that version does not have. */
export const lineNumberIn = (line: DiffLine, version: LineVersion): number | null => (version === "base" ? line.o : line.n);

const toSlashes = (path: string) => path.replace(/\\/g, "/");

/**
 * A file a reviewer names, from the root of the repository (or of its checkout when the path is
 * absolute), by its name in the version its lines count in: a renamed file named the other way
 * gets the name of that version. With no version, its name in the head.
 */
export function citedPath(file: string, files: EvalFile[], checkout: string, version: LineVersion | null): string {
  const root = toSlashes(checkout).replace(/\/+$/, "");
  let path = toSlashes(file.trim()).replace(/^(\.\/)+/, "");
  if (root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) path = path.slice(root.length + 1);
  const named = (f: EvalFile) => (version === "base" ? f.oldPath : f.path);
  if (files.some((f) => named(f) === path)) return path;
  const other = files.find((f) => (version === "base" ? f.path : f.oldPath) === path);
  return other ? named(other) : path;
}

/** The file of the diff a place is on, found by its name in the version its lines count in. */
export function fileOf(files: EvalFile[], place: Place): EvalFile | undefined {
  if (!place.path) return undefined;
  if (place.version === "base") return files.find((f) => f.oldPath === place.path);
  return files.find((f) => f.path === place.path) ?? (place.version ? undefined : files.find((f) => f.oldPath === place.path));
}

/** The part a place falls in: the first one that changes a line of its range, else one whose lines cover it. */
export function partAt(files: EvalFile[], place: Place): string | null {
  const file = fileOf(files, place);
  if (!file || place.lineStart === null || !place.version) return null;
  const { lineStart: start, version } = place;
  const end = place.lineEnd ?? start;
  const inRange = (n: number | null) => n !== null && n >= start && n <= end;
  const changing = file.parts.find((p) => p.lines.some((l) => l.t !== " " && inRange(lineNumberIn(l, version))));
  if (changing) return changing.id;
  const covering = file.parts.find((p) => {
    const at = p.lines.map((l) => lineNumberIn(l, version)).filter((n): n is number => n !== null);
    return at.length > 0 && Math.min(...at) <= end && start <= Math.max(...at);
  });
  return covering?.id ?? null;
}

/** Where a place points, as the page, lr show and a later round write it. */
export function placeText(place: Place): string {
  if (!place.path) return "whole change";
  const { lineStart: start, lineEnd: end } = place;
  return `${place.path}${start ? `:${start}${end && end !== start ? `-${end}` : ""}` : ""}`;
}

/** Where a point of an earlier round is, with the commit its lines count in. */
export const whereAt = (p: FindingSnapshot) => (p.commit ? `${p.where} at ${p.commit.slice(0, 10)}` : p.where);
