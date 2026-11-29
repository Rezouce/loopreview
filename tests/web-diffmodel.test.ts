import { describe, expect, it } from "vitest";
import type { DiffLine, FileView, Hunk, ManifestView, ThreadView } from "../src/core/model.ts";
import { buildRows, coverSym, defaultSugg, fileDiffModel, gapOf, lineAt, pairRows, rowIndexAt, rowOf, sameRows, selToInput, threadsOf, type Row } from "../web/diffmodel.ts";

const ctx = (o: number, n: number, text = `line ${n}`): DiffLine => ({ t: " ", o, n, text });
const del = (o: number, text: string): DiffLine => ({ t: "-", o, n: null, text });
const add = (n: number, text: string): DiffLine => ({ t: "+", o: null, n, text });

const hunk = (oldStart: number, oldCount: number, newStart: number, newCount: number, lines: DiffLine[]): Hunk => ({ oldStart, oldCount, newStart, newCount, header: "", lines });

const file = (o: Partial<FileView> = {}): FileView => ({
  path: "src/a.ts",
  oldPath: "src/a.ts",
  status: "modified",
  binary: false,
  oldBlob: "o",
  newBlob: "n",
  additions: 2,
  deletions: 2,
  hunks: [
    hunk(4, 4, 4, 4, [ctx(4, 4), del(5, "old five"), del(6, "old six"), add(5, "new five"), add(6, "new six"), ctx(7, 7)]),
    hunk(15, 2, 15, 3, [ctx(15, 15), add(16, "added"), ctx(16, 17)]),
  ],
  generated: false,
  lineCount: 20,
  oldLineCount: 19,
  viewed: false,
  fresh: [],
  hasFresh: false,
  ...o,
});

const full = Array.from({ length: 20 }, (_, k) => `full ${k + 1}`);

const thread = (id: number, side: "new" | "old", path: string, start: number, end = start, o: Partial<ThreadView> = {}): ThreadView =>
  ({
    id,
    side,
    path,
    start,
    end,
    status: "open",
    draft: false,
    pos: { side, path, start, end, outdated: false, missing: false },
    ...o,
  }) as unknown as ThreadView;

const manifest = (symbols: { path: string; start: number; end: number; tests: number }[]): ManifestView =>
  ({
    current: { n: 1, data: { symbols: symbols.map((s, k) => ({ name: `s${k}`, tests: Array.from({ length: s.tests }, () => ({ name: "t" })) })) } },
    symbols: symbols.map((s) => ({ path: s.path, start: s.start, end: s.end, outdated: false, tests: [] })),
  }) as unknown as ManifestView;

describe("UI: file diff model", () => {
  it("puts a gap before, between and after the hunks of a modified file", () => {
    const { items } = buildRows(file(), null, new Set());
    const gaps = items.flatMap((it) => ("gap" in it ? [it.gap] : []));
    expect(gaps).toEqual([
      { id: 0, newFrom: 1, newTo: 3, oldFrom: 1 },
      { id: 1, newFrom: 8, newTo: 14, oldFrom: 8 },
      { id: 2, newFrom: 18, newTo: 20, oldFrom: 17 },
    ]);
    expect(items.filter((it) => "row" in it)).toHaveLength(9);
  });

  it("has no gap for an added or deleted file", () => {
    const f = file({ status: "added", hunks: [hunk(0, 0, 1, 2, [add(1, "a"), add(2, "b")])], lineCount: 2 });
    expect(buildRows(f, null, new Set()).items).toEqual([{ row: 0 }, { row: 1 }]);
  });

  it("replaces an expanded gap with the lines of the full file, only once the full file is loaded", () => {
    expect(buildRows(file(), null, new Set([1])).items.some((it) => "gap" in it && it.gap.id === 1)).toBe(true);
    const { rows, items } = buildRows(file({ fresh: [9] }), full, new Set([1]));
    expect(items.some((it) => "gap" in it && it.gap.id === 1)).toBe(false);
    const shown = rows.filter((r) => r.n !== null && r.n >= 8 && r.n <= 14);
    expect(shown.map((r) => [r.o, r.n, r.text])).toEqual([8, 9, 10, 11, 12, 13, 14].map((n) => [n, n, `full ${n}`]));
    expect(shown.filter((r) => r.fresh).map((r) => r.n)).toEqual([9]);
  });

  it("keeps the old numbers of an expanded gap after lines were added above it", () => {
    const { rows } = buildRows(file(), full, new Set([2]));
    expect(rows.slice(-3).map((r) => [r.o, r.n])).toEqual([
      [17, 18],
      [18, 19],
      [19, 20],
    ]);
  });

  it("pairs deleted and added lines in order, and leaves the extra ones alone", () => {
    const rows = [ctx(1, 1), del(2, "a"), del(3, "b"), del(4, "c"), add(2, "A"), add(3, "B"), ctx(5, 4), add(5, "x")].map((l) => ({ ...l, fresh: false }));
    expect([...pairRows(rows)].sort((a, b) => a[0] - b[0])).toEqual([
      [1, 4],
      [2, 5],
      [4, 1],
      [5, 2],
    ]);
  });

  it("compares rows by their kind and text only", () => {
    const a: Row[] = [{ ...ctx(1, 1, "x"), fresh: false }];
    expect(sameRows(a, [{ ...ctx(1, 1, "x"), fresh: true }])).toBe(true);
    expect(sameRows(a, [{ ...add(1, "x"), fresh: false }])).toBe(false);
    expect(sameRows(a, [])).toBe(false);
  });

  it("anchors a thread to its last line, on the side it is on, and keeps the others outside the shown lines", () => {
    const ts = [thread(1, "new", "src/a.ts", 5, 6), thread(2, "old", "src/a.ts", 5), thread(3, "new", "src/a.ts", 10), thread(4, "new", "src/b.ts", 5)];
    const m = fileDiffModel(file(), null, new Set(), ts, null);
    expect([...m.anchors].map(([i, list]) => [m.rows[i]!.t, m.rows[i]!.n ?? m.rows[i]!.o, list.map((t) => t.id)])).toEqual([
      ["+", 6, [1]],
      ["-", 5, [2]],
    ]);
    expect(m.outside.map((t) => t.id)).toEqual([3]);
    expect(gapOf(m, ts[2]!)?.id).toBe(1);
    expect(gapOf(m, ts[0]!)).toBeNull();
  });

  it("finds the gap of an old-side thread by its old line number", () => {
    const m = fileDiffModel(file(), null, new Set(), [], null);
    expect(gapOf(m, thread(1, "old", "src/a.ts", 17))?.id).toBe(2);
    expect(gapOf(m, thread(1, "new", "src/a.ts", 17))).toBeNull();
  });

  it("matches a thread to a renamed file by the path of its relocated position, on the old side by the old path", () => {
    const f = file({ path: "src/new.ts", oldPath: "src/old.ts", status: "renamed" });
    const onOld = thread(1, "old", "src/old.ts", 5);
    const onNew = thread(2, "new", "src/new.ts", 5);
    const moved = thread(3, "new", "src/old.ts", 5, 5, { pos: { side: "new", path: "src/new.ts", start: 5, end: 5, outdated: true, missing: false } });
    const gone = thread(4, "new", "src/new.ts", 5, 5, { pos: { side: "new", path: "src/new.ts", start: 5, end: 5, outdated: false, missing: true } });
    const oldOnNewPath = thread(5, "old", "src/new.ts", 5);
    expect(threadsOf(f, [onOld, onNew, moved, gone, oldOnNewPath]).map((t) => t.id)).toEqual([1, 2, 3]);
  });

  it("reads the side from the relocated position, as it reads the path", () => {
    const f = file({ path: "src/new.ts", oldPath: "src/old.ts", status: "renamed" });
    const t = thread(1, "old", "src/old.ts", 5, 5, { pos: { side: "new", path: "src/new.ts", start: 6, end: 6, outdated: true, missing: false } });
    expect(threadsOf(f, [t])).toEqual([t]);
    const m = fileDiffModel(f, null, new Set(), [t], null);
    expect(m.rows[rowOf(m, t)]).toMatchObject({ t: "+", n: 6 });
  });

  it("shows a symbol's pill on its first shown line, and covers each shown line of it, the smallest symbol first", () => {
    const mv = manifest([
      { path: "src/a.ts", start: 1, end: 20, tests: 0 },
      { path: "src/a.ts", start: 6, end: 7, tests: 0 },
      { path: "src/a.ts", start: 9, end: 12, tests: 1 },
      { path: "src/b.ts", start: 1, end: 20, tests: 1 },
    ]);
    const m = fileDiffModel(file(), null, new Set(), [], mv);
    const line = (i: number) => m.rows[i]!.n;
    expect([...m.syms].map(([i, ks]) => [line(i), ks])).toEqual([
      [4, [0]],
      [6, [1]],
    ]);
    const at6 = m.rows.findIndex((r) => r.n === 6);
    expect(m.cover.get(at6)).toEqual([1, 0]);
    expect(m.cover.has(m.rows.findIndex((r) => r.t === "-"))).toBe(false);
    expect(coverSym(m, at6, mv)).toBe(1);

    const open = fileDiffModel(file(), full, new Set([1]), [], mv);
    const at10 = open.rows.findIndex((r) => r.n === 10);
    expect(open.cover.get(at10)).toEqual([2, 0]);
    expect(coverSym(open, at10, mv)).toBe(2);
    expect(coverSym(open, open.rows.findIndex((r) => r.n === 4), mv)).toBe(0);
  });

  it("prefers a covering symbol with tests over a smaller one without", () => {
    const mv = manifest([
      { path: "src/a.ts", start: 4, end: 7, tests: 2 },
      { path: "src/a.ts", start: 5, end: 6, tests: 0 },
    ]);
    const m = fileDiffModel(file(), null, new Set(), [], mv);
    const at5 = m.rows.findIndex((r) => r.n === 5);
    expect(m.cover.get(at5)).toEqual([1, 0]);
    expect(coverSym(m, at5, mv)).toBe(0);
    expect(coverSym(m, m.rows.findIndex((r) => r.t === "-"), mv)).toBeNull();
  });

  it("places no symbol on a deleted file", () => {
    const mv = manifest([{ path: "src/a.ts", start: 1, end: 3, tests: 0 }]);
    const f = file({ status: "deleted", hunks: [hunk(1, 3, 0, 0, [del(1, "a"), del(2, "b"), del(3, "c")])] });
    const m = fileDiffModel(f, null, new Set(), [], mv);
    expect(m.syms.size + m.cover.size).toBe(0);
  });

  it("turns a selection into a range on the side of its last line", () => {
    const m = fileDiffModel(file(), null, new Set(), [], null);
    expect(selToInput(m, 0, 4)).toEqual({ side: "new", start: 4, end: 6 });
    expect(selToInput(m, 0, 2)).toEqual({ side: "old", start: 4, end: 6 });
    expect(selToInput(m, 3, 4)).toEqual({ side: "new", start: 5, end: 6 });
    expect(selToInput(m, 1, 4)).toEqual({ side: "new", start: 5, end: 6 });
  });

  it("suggests the selected lines without the deleted ones", () => {
    const m = fileDiffModel(file(), null, new Set(), [], null);
    expect(defaultSugg(m, 0, 5)).toBe("line 4\nnew five\nnew six\nline 7");
    expect(defaultSugg(m, 1, 2)).toBe("");
  });
});

describe("rowIndexAt", () => {
  const row = (t: Row["t"], o: number | null, n: number | null): Row => ({ t, o, n, text: "", fresh: false });
  it("finds a line again by its numbers once a gap above it is expanded", () => {
    const before = [row(" ", 1, 1), row("+", null, 2), row(" ", 150, 151), row("-", 151, null)];
    const at = lineAt("src/a.ts", before[2]!);
    expect(at).toEqual({ path: "src/a.ts", o: 150, n: 151 });
    const expanded = [row(" ", 1, 1), row("+", null, 2), ...Array.from({ length: 100 }, (_, k) => row(" ", 50 + k, 51 + k)), ...before.slice(2)];
    expect(rowIndexAt(expanded, at)).toBe(102);
    // A removed line has no new number: only its old one finds it.
    expect(rowIndexAt(expanded, lineAt("src/a.ts", before[3]!))).toBe(103);
  });
  it("falls back to the new number, and says when the line is gone", () => {
    const rows = [row("+", null, 5)];
    expect(rowIndexAt(rows, { o: 4, n: 5 })).toBe(0);
    expect(rowIndexAt(rows, { o: 9, n: null })).toBe(-1);
    expect(rowIndexAt(rows, { o: null, n: 7 })).toBe(-1);
  });
});
