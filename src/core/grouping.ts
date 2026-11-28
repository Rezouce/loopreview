import { componentOf } from "./manifest.ts";
import type { CodeGroup, FileDiff, Manifest, SymbolPosition } from "./model.ts";

export interface CodeGrouping {
  groups: CodeGroup[];
  hiddenTests: string[];
}

interface Range {
  start: number;
  end: number;
}

const STRUCTURE = [
  /^\s*$/,
  /^\s*(import|export)\s.*\bfrom\s+["'][^"']+["'];?\s*$/,
  /^\s*import\s+["'][^"']+["'];?\s*$/,
  /^\s*(const|let|var)\s+[\w${}\s,:]+=\s*require\(["'][^"']+["']\);?\s*$/,
  /^\s*(from\s+[\w.]+\s+)?import\s+[\w.*,\s()]+$/,
  /^\s*use\s+[\w\\:]+(\s+as\s+\w+)?;\s*$/,
  /^\s*(describe|context|suite)(\.\w+)?\(\s*["'`].*["'`],\s*(async\s*)?(\(\)\s*=>|function\s*\(\))\s*\{\s*$/,
  /^\s*[}\])]+[\s;,)]*$/,
];
export const isStructureLine = (text: string) => STRUCTURE.some((re) => re.test(text));

const MULTI_IMPORTS: [RegExp, RegExp][] = [
  [/^\s*(import|export)\s+(type\s+)?\{[^}]*$/, /^\s*\}\s*from\s+["'][^"']+["'];?\s*$/],
  [/^\s*from\s+[\w.]+\s+import\s*\(\s*$/, /^\s*\)\s*$/],
];

export function structureMask(lines: string[]): boolean[] {
  const mask = lines.map(isStructureLine);
  for (let i = 0; i < lines.length; i++) {
    const pair = MULTI_IMPORTS.find(([open]) => open.test(lines[i]!));
    if (!pair) continue;
    const end = lines.findIndex((l, j) => j > i && j <= i + 200 && pair[1].test(l));
    if (end < 0) continue;
    for (let j = i; j <= end; j++) mask[j] = true;
    i = end;
  }
  return mask;
}

export function changesCovered(f: FileDiff, ranges: Range[]): boolean {
  if (f.binary || !f.hunks.length) return false;
  const inRange = (n: number) => ranges.some((r) => n >= r.start && n <= r.end);
  const structAdded = new Set<number>();
  const structRemoved = new Set<number>();
  for (const h of f.hunks) {
    const side = (t: "+" | "-", set: Set<number>) => {
      const seq = h.lines.filter((l) => l.t === " " || l.t === t);
      structureMask(seq.map((l) => l.text)).forEach((s, i) => {
        const l = seq[i]!;
        if (s && l.t === t) set.add(t === "+" ? l.n! : l.o!);
      });
    };
    side("+", structAdded);
    side("-", structRemoved);
  }
  let changes = 0;
  for (const h of f.hunks) {
    let lastNew = h.newCount === 0 ? h.newStart : h.newStart - 1;
    let k = 0;
    while (k < h.lines.length) {
      const l = h.lines[k]!;
      if (l.t === " ") {
        lastNew = l.n ?? lastNew;
        k++;
        continue;
      }
      const block: typeof h.lines = [];
      while (k < h.lines.length && h.lines[k]!.t !== " ") block.push(h.lines[k++]!);
      changes++;
      const plus = block.filter((x) => x.t === "+");
      for (const x of plus) if (!inRange(x.n!) && !structAdded.has(x.n!)) return false;
      const removedCode = block.filter((x) => x.t === "-" && !structRemoved.has(x.o!)).length;
      const replacedInTests = plus.filter((x) => inRange(x.n!)).length;
      if (removedCode > replacedInTests && !ranges.some((r) => lastNew >= r.start && lastNew + 1 <= r.end)) return false;
      if (plus.length) lastNew = plus.at(-1)!.n!;
    }
  }
  return changes > 0;
}

function pillVisible(f: FileDiff | undefined, s: Range): boolean {
  if (!f || f.status === "deleted" || f.binary) return false;
  return f.hunks.some((h) => h.newCount > 0 && h.newStart <= s.end && h.newStart + h.newCount - 1 >= s.start);
}

export function groupFiles(m: Manifest | null | undefined, symbols: SymbolPosition[], files: FileDiff[]): CodeGrouping | null {
  const components = m?.components ?? [];
  if (!components.length) return null;
  const testRanges = new Map<string, Range[]>();
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const s of symbols) {
    if (!pillVisible(byPath.get(s.path), s)) continue;
    for (const t of s.tests) {
      const list = testRanges.get(t.path) ?? [];
      list.push({ start: t.start, end: t.end });
      testRanges.set(t.path, list);
    }
  }
  const symbolFiles = new Set(symbols.map((s) => s.path));

  const byComponent = new Map<string, string[]>();
  const outside: string[] = [];
  const hiddenTests: string[] = [];
  for (const f of files) {
    const ranges = testRanges.get(f.path);
    if (ranges && !symbolFiles.has(f.path)) {
      const hideable = f.status === "added" || f.status === "modified";
      if (hideable && changesCovered(f, ranges)) hiddenTests.push(f.path);
      else outside.push(f.path);
      continue;
    }
    const id = componentOf(components, f.path) ?? (f.oldPath !== f.path ? componentOf(components, f.oldPath) : null);
    if (id === null) outside.push(f.path);
    else byComponent.set(id, [...(byComponent.get(id) ?? []), f.path]);
  }

  // The main components in the manifest's order, then the supporting ones (tests, docs…), as the Summary lists them (ADR 0031).
  const ordered = [...components.filter((c) => !c.supporting), ...components.filter((c) => c.supporting)];
  const groups: CodeGroup[] = ordered.filter((c) => byComponent.has(c.id)).map((c) => ({ id: c.id, files: byComponent.get(c.id)! }));
  if (outside.length) groups.push({ id: null, files: outside });
  return { groups, hiddenTests };
}
