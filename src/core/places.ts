// Where a reviewer says a problem is: the file it names, in the version its lines count in, and
// the parts of the diff that hold it.

import { ACCEPTANCE, type DiffLine, type EvalFile, type FindingSnapshot, type LineVersion, type Part, type Place } from "./model.ts";
import { changed } from "./parts.ts";

export const lineNumberIn = (line: DiffLine, version: LineVersion): number | null => (version === "base" ? line.o : line.n);

const toSlashes = (path: string) => path.replace(/\\/g, "/");

const withoutDotSlash = (path: string) => path.replace(/^(\.\/)+/, "");

const withoutLineBreaks = (path: string) => path.replace(/^[\r\n]+|[\r\n]+$/g, "");

const listedName = (f: EvalFile, version: LineVersion): string => (version === "base" ? f.oldPath : f.path);

const existsIn = (f: EvalFile, version: LineVersion): boolean => (version === "base" ? f.status !== "added" : f.status !== "deleted");

/** Whether git holds a path, from the root of the repository, in a version of the change. */
export type HeldPath = (path: string, version: LineVersion) => boolean;

/**
 * A file a reviewer names, from the root of the repository (or of its checkout when the path is
 * absolute), by its name in the version its lines count in: a renamed file named the other way
 * gets the name of that version. With no version, its name in the head. A name the diff lists or
 * git holds is kept as written, a backslash or a line break at its ends included, before dropping
 * the line breaks around it and reading backslashes as slashes.
 */
export function citedPath(file: string, files: EvalFile[], checkout: string, version: LineVersion | null, held: HeldPath = () => false): string {
  const as = version ?? "head";
  const root = toSlashes(checkout).replace(/\/+$/, "");
  const inCheckout = root && toSlashes(file).toLowerCase().startsWith(`${root.toLowerCase()}/`) ? file.slice(root.length + 1) : file;
  const exact = withoutDotSlash(inCheckout);
  const trimmed = withoutLineBreaks(exact);
  const path = withoutDotSlash(toSlashes(trimmed));
  const known = [exact, trimmed, path].find((p) => files.some((f) => listedName(f, as) === p) || held(p, as));
  if (known !== undefined) return known;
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

export function placeCovers(place: Place, line: DiffLine): boolean {
  if (place.lineStart === null || !place.version) return false;
  const at = lineNumberIn(line, place.version);
  return at !== null && at >= place.lineStart && at <= (place.lineEnd ?? place.lineStart);
}

export const changesLineOf = (part: Part, place: Place): boolean => part.lines.some((l) => changed(l) && placeCovers(place, l));

/** The parts a place lowers: those that change a line of its range, else the one whose lines cover it. */
export const partsAt = (files: EvalFile[], place: Place): string[] => {
  const file = fileOf(files, place);
  return file ? partsIn(file, place) : [];
};

function partsIn(file: EvalFile, place: Place): string[] {
  const changingParts = file.parts.filter((p) => changesLineOf(p, place));
  if (changingParts.length) return changingParts.map((p) => p.id);
  const coveringPart = file.parts.find((p) => p.lines.some((l) => placeCovers(place, l)));
  return coveringPart ? [coveringPart.id] : [];
}

/** Whether this line is the last one a place points at: the Code page shows its point under it. */
export const findingEndsOn = (place: Place, line: DiffLine): boolean =>
  !!place.version && place.lineStart !== null && lineNumberIn(line, place.version) === (place.lineEnd ?? place.lineStart);

/** Whether the Code tab can show a point: its file is in the diff. */
export const shownInCode = (place: Place, files: EvalFile[]) => !!fileOf(files, place);

/** The part that shows a place's point: the first it lowers. */
const shownPart = (lowered: string[]): string | null => lowered[0] ?? null;

export const partAt = (files: EvalFile[], place: Place): string | null => shownPart(partsAt(files, place));

/**
 * Where the Code tab puts each point: the parts it lowers (a point whose lines span several parts
 * lowers each of them), the part that shows it, or the top of its file when it falls in no part.
 */
export interface PlacedPoints<P> {
  lowering: Map<string, P[]>;
  shownIn: Map<string, P[]>;
  onFile: Map<EvalFile, P[]>;
}

export function placePoints<P extends Place>(files: EvalFile[], points: P[]): PlacedPoints<P> {
  const res: PlacedPoints<P> = { lowering: new Map(), shownIn: new Map(), onFile: new Map() };
  const add = <K>(m: Map<K, P[]>, k: K, p: P) => m.set(k, [...(m.get(k) ?? []), p]);
  for (const p of points) {
    const file = fileOf(files, p);
    if (!file) continue;
    const lowered = partsIn(file, p);
    for (const id of lowered) add(res.lowering, id, p);
    const shown = shownPart(lowered);
    if (shown) add(res.shownIn, shown, p);
    else add(res.onFile, file, p);
  }
  return res;
}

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
