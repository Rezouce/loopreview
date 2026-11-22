import type { CodeGroup, LinePosition, ManifestView, ReviewView, ThreadView } from "../src/core/model.ts";
import { plural } from "./util.ts";

export type CodeMode = "components" | "files";
export const CODE_MODE_KEY = "loopreview.codeMode";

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
  } catch {}
}

export const effectiveMode = (stored: CodeMode | null, groups: CodeGroup[] | null): CodeMode => (groups ? (stored ?? "components") : "files");

export interface CodeSection {
  id: string | null | undefined;
  paths: string[];
}

export function codeSections(view: Pick<ReviewView, "codeGroups">, mode: CodeMode, paths: string[]): CodeSection[] {
  if (mode === "files" || !view.codeGroups) return [{ id: undefined, paths }];
  const keep = new Set(paths);
  return view.codeGroups.map((g) => ({ id: g.id, paths: g.files.filter((p) => keep.has(p)) })).filter((s) => s.paths.length);
}

type Grouping = Pick<ReviewView, "codeGroups" | "hiddenTests">;

export function withFreshTests(view: Grouping, fresh: Set<string> | null): Grouping {
  const back = fresh && view.codeGroups ? view.hiddenTests.filter((p) => fresh.has(p)) : [];
  if (!back.length) return view;
  const groups = view.codeGroups!.map((g) => ({ ...g, files: [...g.files] }));
  let outside = groups.find((g) => g.id === null);
  if (!outside) groups.push((outside = { id: null, files: [] }));
  outside.files.push(...back);
  return { codeGroups: groups, hiddenTests: view.hiddenTests.filter((p) => !back.includes(p)) };
}

export const fileShownIn = (view: Pick<ReviewView, "codeGroups" | "hiddenTests">, mode: CodeMode, path: string) =>
  mode === "files" || !view.codeGroups || !view.hiddenTests.includes(path);

export const groupPaths = (groups: CodeGroup[] | null, id: string) => groups?.find((g) => g.id === id)?.files ?? [];

export const testsLabel = (n: number) => (n ? plural(n, "test") : "no tests");

export async function loadOrTell(load: () => Promise<unknown>, tell: (message: string) => void, what: string): Promise<boolean> {
  try {
    await load();
    return true;
  } catch (err) {
    tell(`${what}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export const placeOf = (p: LinePosition) => `${p.path}:${p.start}${p.end !== p.start ? `-${p.end}` : ""}`;

export function pillLine(p: LinePosition, shown: number[]): number | null {
  for (const n of shown) if (n >= p.start && n <= p.end) return n;
  return null;
}

export const symbolsIn = (mv: ManifestView | null, path: string) =>
  (mv?.symbols ?? []).flatMap((s, k) => (s.path === path ? [k] : []));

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
