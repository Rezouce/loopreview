import type { CodeGroup, LinePosition, ManifestView, ReviewView, ThreadView } from "../src/core/model.ts";
import { plural } from "./util.ts";

/**
 * Code tab: display by component or by file, pills of declared symbols and tests.
 * Pure functions; rendering and state are in review.ts.
 */

export type CodeMode = "components" | "files";
export const CODE_MODE_KEY = "loopreview.codeMode";

/** Choice saved in the browser (null if there is none or if storage is not accessible). */
export function readCodeMode(storage: () => Storage | undefined = () => globalThis.localStorage): CodeMode | null {
  try {
    const v = storage()?.getItem(CODE_MODE_KEY);
    return v === "components" || v === "files" ? v : null;
  } catch {
    return null;
  }
}

export function saveCodeMode(mode: CodeMode, storage: () => Storage | undefined = () => globalThis.localStorage) {
  try {
    storage()?.setItem(CODE_MODE_KEY, mode);
  } catch {
    /* private browsing or blocked storage: the choice lasts for the page */
  }
}

/** Displayed mode: by component by default when the manifest has components, otherwise by file. */
export const effectiveMode = (stored: CodeMode | null, groups: CodeGroup[] | null): CodeMode => (groups ? (stored ?? "components") : "files");

/** A section of the Code tab: `id` undefined for the by-file display (no header). */
export interface CodeSection {
  id: string | null | undefined;
  paths: string[];
}

/**
 * Displayed sections, in order. `paths`: paths kept by the filters (text, "Since my last
 * round"), in diff order. By component, hidden tests do not appear and groups left empty by
 * filtering disappear.
 */
export function codeSections(view: Pick<ReviewView, "codeGroups">, mode: CodeMode, paths: string[]): CodeSection[] {
  if (mode === "files" || !view.codeGroups) return [{ id: undefined, paths }];
  const keep = new Set(paths);
  return view.codeGroups.map((g) => ({ id: g.id, paths: g.files.filter((p) => keep.has(p)) })).filter((s) => s.paths.length);
}

type Grouping = Pick<ReviewView, "codeGroups" | "hiddenTests">;

/**
 * In "Since my last round", a hidden test changed since that round becomes visible again, in
 * "Outside components": otherwise its fix would go unnoticed when its symbol's file did not
 * change (the filter then removes the symbol and its pill). `fresh`: null outside this mode.
 */
export function withFreshTests(view: Grouping, fresh: Set<string> | null): Grouping {
  const back = fresh && view.codeGroups ? view.hiddenTests.filter((p) => fresh.has(p)) : [];
  if (!back.length) return view;
  const groups = view.codeGroups!.map((g) => ({ ...g, files: [...g.files] }));
  let outside = groups.find((g) => g.id === null);
  if (!outside) groups.push((outside = { id: null, files: [] }));
  outside.files.push(...back);
  return { codeGroups: groups, hiddenTests: view.hiddenTests.filter((p) => !back.includes(p)) };
}

/** Is the file shown in this mode (filters aside)? */
export const fileShownIn = (view: Pick<ReviewView, "codeGroups" | "hiddenTests">, mode: CodeMode, path: string) =>
  mode === "files" || !view.codeGroups || !view.hiddenTests.includes(path);

/** Files sorted into a component: those of its group. */
export const groupPaths = (groups: CodeGroup[] | null, id: string) => groups?.find((g) => g.id === id)?.files ?? [];

export const testsLabel = (n: number) => (n ? plural(n, "test") : "no tests");

/** Location of a test or a symbol: `path:start-end`. */
export const placeOf = (p: LinePosition) => `${p.path}:${p.start}${p.end !== p.start ? `-${p.end}` : ""}`;

/**
 * Line (new side) that carries a symbol's pill: its first line if shown, otherwise the first
 * shown line of its range, otherwise null. `shown`: new-side numbers of the shown lines, in
 * order.
 */
export function pillLine(p: LinePosition, shown: number[]): number | null {
  for (const n of shown) if (n >= p.start && n <= p.end) return n;
  return null;
}

/** Symbols declared in a file: indexes in `manifest.symbols`. */
export const symbolsIn = (mv: ManifestView | null, path: string) =>
  (mv?.symbols ?? []).flatMap((s, k) => (s.path === path ? [k] : []));

/** Declared test that contains a line thread (new side, current positions), or null. */
export function testOfThread(mv: ManifestView | null, t: Pick<ThreadView, "target" | "pos">): { sym: number; test: number } | null {
  if (!mv || t.target || t.pos.side !== "new") return null;
  for (let k = 0; k < mv.symbols.length; k++) {
    const tests = mv.symbols[k]!.tests;
    for (let j = 0; j < tests.length; j++) {
      const r = tests[j]!;
      if (r.path === t.pos.path && t.pos.start >= r.start && t.pos.end <= r.end) return { sym: k, test: j };
    }
  }
  return null;
}
