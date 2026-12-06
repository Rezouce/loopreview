// Where a reviewer says a problem is: the file it names, in the version its lines count in, and
// the part of the diff that holds it.

import type { DiffLine, EvalFile, LineVersion, Place } from "./model.ts";
import { changed } from "./parts.ts";

export const lineNumberIn = (line: DiffLine, version: LineVersion): number | null => (version === "base" ? line.o : line.n);

const toSlashes = (path: string) => path.replace(/\\/g, "/");

/** A file's name in one version, and whether that version has it: a file the change adds has no base, one it deletes no head. */
const nameIn = (f: EvalFile, version: LineVersion): string | null =>
  version === "base" ? (f.status === "added" ? null : f.oldPath) : f.status === "deleted" ? null : f.path;

/**
 * A file a reviewer names, from the root of the repository (or of its checkout when the path is
 * absolute), by its name in the version its lines count in: a renamed file named the other way
 * gets the name of that version. With no version, its name in the head.
 */
export function citedPath(file: string, files: EvalFile[], checkout: string, version: LineVersion | null): string {
  const root = toSlashes(checkout).replace(/\/+$/, "");
  let path = toSlashes(file).replace(/^(\.\/)+/, "");
  if (root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) path = path.slice(root.length + 1);
  const named = (f: EvalFile) => (version === "base" ? f.oldPath : f.path);
  if (files.some((f) => named(f) === path)) return path;
  const other = files.find((f) => (version === "base" ? f.path : f.oldPath) === path);
  return other ? named(other) : path;
}

/**
 * The file of the diff a place is on, found by its name in the version its lines count in. A path
 * the diff lists twice (a link turned into a file) gives the entry that version has.
 */
export function fileOf(files: EvalFile[], place: Place): EvalFile | undefined {
  if (!place.path) return undefined;
  const version = place.version ?? "head";
  const named = files.filter((f) => (version === "base" ? f.oldPath : f.path) === place.path);
  return named.find((f) => nameIn(f, version) !== null) ?? named[0];
}

/** The part a place falls in: the first one that changes a line of its range, else one whose lines cover it. */
export function partAt(files: EvalFile[], place: Place): string | null {
  const file = fileOf(files, place);
  if (!file || place.lineStart === null || !place.version) return null;
  const { lineStart: start, version } = place;
  const end = place.lineEnd ?? start;
  const inRange = (n: number | null) => n !== null && n >= start && n <= end;
  const changing = file.parts.find((p) => p.lines.some((l) => changed(l) && inRange(lineNumberIn(l, version))));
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
  const lines = start ? `:${start}${end && end !== start ? `-${end}` : ""}${place.version === "base" ? " before the change" : ""}` : "";
  return `${place.path}${lines}`;
}
