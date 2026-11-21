import { componentOf } from "./manifest.ts";
import type { CodeGroup, FileDiff, Manifest, SymbolPosition } from "./model.ts";

/**
 * Grouping of the diff by component for the Code tab ("By component" mode). Pure module: the UI
 * only displays the result, exposed in `ReviewView`.
 *
 * Rules:
 * - a file goes into the first component with a pattern that covers its path (or, for a rename,
 *   its old path); otherwise into "Outside components" (group `id: null`, last);
 * - a test file (cited by a declared test, with no declared symbol of its own) whose changed lines
 *   are all inside declared tests is hidden: it is read from its symbols;
 * - a test file with a changed line not covered by any declared test goes into "Outside
 *   components", even if a pattern covers it: it is an unattached test.
 */

export interface CodeGrouping {
  /** Components in manifest order (only those with files), then "Outside components". */
  groups: CodeGroup[];
  /** Test files fully covered by declared tests, absent from `groups`. */
  hiddenTests: string[];
}

interface Range {
  start: number;
  end: number;
}

/**
 * Structure lines of a test file, outside any test: imports, opening of a group (`describe(`…),
 * closing punctuation. Without this tolerance, a new test file (its imports are outside the
 * declared tests) would never be hidden. Setup code (`beforeEach`, helpers, fixtures) is not part
 * of it: it stays visible in "Outside components".
 */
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

/** Multi-line imports: `import {` … `} from "x";` (JS/TS) and `from x import (` … `)` (Python). */
const MULTI_IMPORTS: [RegExp, RegExp][] = [
  [/^\s*(import|export)\s+(type\s+)?\{[^}]*$/, /^\s*\}\s*from\s+["'][^"']+["'];?\s*$/],
  [/^\s*from\s+[\w.]+\s+import\s*\(\s*$/, /^\s*\)\s*$/],
];

/**
 * For a run of consecutive lines (in file order), which ones are structure: lines recognized one
 * by one, plus the whole body of a multi-line import.
 */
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

/**
 * Do all the changes of the file fall inside the given ranges (new side)?
 * A block that adds lines is covered if each of its added lines is in a range or is a structure
 * line (`isStructureLine`).
 * A block that only deletes is covered if the lines on either side of the deletion are in the
 * same range. A file with no changed line is not "covered".
 */
export function changesCovered(f: FileDiff, ranges: Range[]): boolean {
  if (f.binary || !f.hunks.length) return false;
  const inRange = (n: number) => ranges.some((r) => n >= r.start && n <= r.end);
  // Structure lines, multi-line imports included, on the added side and the deleted side.
  // The mask is computed hunk by hunk, on the run of lines of one side (context included): an
  // import opened in one hunk does not close on a parenthesis of another hunk, and a name added
  // to an existing import (opening and closing in context) is recognized.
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
    // Last new-side line seen before the current position (0: start of the file).
    let lastNew = h.newCount === 0 ? h.newStart : h.newStart - 1;
    let k = 0;
    while (k < h.lines.length) {
      const l = h.lines[k]!;
      if (l.t === " ") {
        lastNew = l.n ?? lastNew;
        k++;
        continue;
      }
      // Block of consecutive changed lines.
      const block: typeof h.lines = [];
      while (k < h.lines.length && h.lines[k]!.t !== " ") block.push(h.lines[k++]!);
      changes++;
      const plus = block.filter((x) => x.t === "+");
      for (const x of plus) if (!inRange(x.n!) && !structAdded.has(x.n!)) return false;
      // Deleted code (not just structure) must be deleted inside a declared test: an added line of
      // the block inside a test, or a deletion surrounded by the same test. Otherwise, moving a
      // helper while adding an import would hide the helper's deletion.
      // Without a test around the deletion, each deleted code line must be matched by an added
      // line inside a test (replacement): a single renamed test does not cover a `beforeEach`
      // deleted just above it.
      const removedCode = block.filter((x) => x.t === "-" && !structRemoved.has(x.o!)).length;
      const replacedInTests = plus.filter((x) => inRange(x.n!)).length;
      if (removedCode > replacedInTests && !ranges.some((r) => lastNew >= r.start && lastNew + 1 <= r.end)) return false;
      if (plus.length) lastNew = plus.at(-1)!.n!;
    }
  }
  return changes > 0;
}

/** Does the symbol's range overlap a displayed part of the diff (hunks, context included)? */
function pillVisible(f: FileDiff | undefined, s: Range): boolean {
  if (!f || f.status === "deleted" || f.binary) return false;
  return f.hunks.some((h) => h.newCount > 0 && h.newStart <= s.end && h.newStart + h.newCount - 1 >= s.start);
}

/**
 * Groups the diff's files by the manifest's components. `symbols`: current positions of the
 * symbols and their tests (`ManifestView.symbols`). Null without a manifest or without
 * components: the Code tab then only has the by-file view.
 */
export function groupFiles(m: Manifest | null | undefined, symbols: SymbolPosition[], files: FileDiff[]): CodeGrouping | null {
  const components = m?.components ?? [];
  if (!components.length) return null;
  const testRanges = new Map<string, Range[]>();
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const s of symbols) {
    // Only the tests of a symbol whose pill can be displayed count (its range touches a displayed
    // part of the diff): otherwise the test file would be hidden with no way to reach it.
    if (!pillVisible(byPath.get(s.path), s)) continue;
    for (const t of s.tests) {
      const list = testRanges.get(t.path) ?? [];
      list.push({ start: t.start, end: t.end });
      testRanges.set(t.path, list);
    }
  }
  // A file that holds a declared symbol is read as code, even if tests live in it too.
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

  const groups: CodeGroup[] = components.filter((c) => byComponent.has(c.id)).map((c) => ({ id: c.id, files: byComponent.get(c.id)! }));
  if (outside.length) groups.push({ id: null, files: outside });
  return { groups, hiddenTests };
}
