// Where a reviewer says a problem is: the file it names, in the version its lines count in, and
// the parts of the diff that hold it.

import { ACCEPTANCE, type DiffLine, type EvalFile, type FindingSnapshot, type LineVersion, type Place } from "./model.ts";
import { changed } from "./parts.ts";

export const lineNumberIn = (line: DiffLine, version: LineVersion): number | null => (version === "base" ? line.o : line.n);

const toSlashes = (path: string) => path.replace(/\\/g, "/");

const listedName = (f: EvalFile, version: LineVersion): string => (version === "base" ? f.oldPath : f.path);

const existsIn = (f: EvalFile, version: LineVersion): boolean => (version === "base" ? f.status !== "added" : f.status !== "deleted");

/**
 * A file a reviewer names, from the root of the repository (or of its checkout when the path is
 * absolute), by its name in the version its lines count in: a renamed file named the other way
 * gets the name of that version. With no version, its name in the head.
 */
export function citedPath(file: string, files: EvalFile[], checkout: string, version: LineVersion | null): string {
  const as = version ?? "head";
  const exact = file.replace(/^(\.\/)+/, "");
  if (files.some((f) => listedName(f, as) === exact)) return exact;
  const root = toSlashes(checkout).replace(/\/+$/, "");
  let path = toSlashes(file).replace(/^(\.\/)+/, "");
  if (root && path.toLowerCase().startsWith(`${root.toLowerCase()}/`)) path = path.slice(root.length + 1);
  if (files.some((f) => listedName(f, as) === path)) return path;
  const other = files.find((f) => listedName(f, as === "base" ? "head" : "base") === path);
  return other ? listedName(other, as) : path;
}

/**
 * The file of the diff a place is on, found by its name in the version its lines count in. A path
 * the diff lists twice (a link turned into a file) gives the entry that version has.
 */
export function fileOf(files: EvalFile[], place: Place): EvalFile | undefined {
  if (!place.path) return undefined;
  const version = place.version ?? "head";
  const named = files.filter((f) => listedName(f, version) === place.path);
  return named.find((f) => existsIn(f, version)) ?? named[0];
}

/** Whether a place's lines hold this line of the diff, counted in the version they give. */
export function placeCovers(place: Place, line: DiffLine): boolean {
  if (place.lineStart === null || !place.version) return false;
  const at = lineNumberIn(line, place.version);
  return at !== null && at >= place.lineStart && at <= (place.lineEnd ?? place.lineStart);
}

/** The parts a place lowers: those that change a line of its range, else the one whose lines cover it. */
export function partsAt(files: EvalFile[], place: Place): string[] {
  const file = fileOf(files, place);
  if (!file || place.lineStart === null || !place.version) return [];
  const { lineStart: start, version } = place;
  const end = place.lineEnd ?? start;
  const changingParts = file.parts.filter((p) => p.lines.some((l) => changed(l) && placeCovers(place, l)));
  if (changingParts.length) return changingParts.map((p) => p.id);
  const coveringPart = file.parts.find((p) => {
    const at = p.lines.map((l) => lineNumberIn(l, version)).filter((n): n is number => n !== null);
    return at.length > 0 && Math.min(...at) <= end && start <= Math.max(...at);
  });
  return coveringPart ? [coveringPart.id] : [];
}

/** The part that shows a place's point: the first it lowers. */
export const partAt = (files: EvalFile[], place: Place): string | null => partsAt(files, place)[0] ?? null;

export const versionNote = (version: LineVersion | null) => (version === "base" ? " before the change" : "");

/** Where a place points, as the page, lr show and a later round write it. */
export function placeText(place: Place): string {
  if (!place.path) return "whole change";
  const { lineStart: start, lineEnd: end } = place;
  const lines = start ? `:${start}${end && end !== start ? `-${end}` : ""}${versionNote(place.version)}` : "";
  return `${place.path}${lines}`;
}

/** Where a point of an earlier round was: Acceptance's points are on the request. */
export const pointWhere = (p: FindingSnapshot) => (p.criterion === ACCEPTANCE ? "the request" : placeText(p));

export const placeWithCommit = (p: FindingSnapshot) => (p.commit ? `${pointWhere(p)} at ${p.commit.slice(0, 10)}` : pointWhere(p));

export const pointLine = (p: FindingSnapshot) => `${p.id} [${p.criterion} ${p.score}/10] ${p.title} (${placeWithCommit(p)})`;
