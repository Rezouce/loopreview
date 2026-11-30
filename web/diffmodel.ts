import type { DiffLine, FileView, ManifestView, Side, ThreadView } from "../src/core/model.ts";
import { pillLine, symbolsIn } from "./code.ts";

export type Row = DiffLine & { fresh: boolean };
export interface Gap {
  id: number;
  newFrom: number;
  newTo: number;
  oldFrom: number;
}
export type Item = { row: number } | { gap: Gap };

export interface FileDiffModel {
  rows: Row[];
  items: Item[];
  pair: Map<number, number>;
  anchors: Map<number, ThreadView[]>;
  outside: ThreadView[];
  syms: Map<number, number[]>;
  cover: Map<number, number[]>;
}

type Placed = Pick<ThreadView, "pos">;
type WithRows = { rows: readonly Row[] };

export function fileDiffModel(
  f: FileView,
  full: string[] | null,
  expanded: ReadonlySet<number>,
  threads: readonly ThreadView[],
  mv: ManifestView | null,
): FileDiffModel {
  const { rows, items } = buildRows(f, full, expanded);
  return { rows, items, pair: pairRows(rows), ...placeThreads(f, rows, threads), ...placeSymbols(f, rows, mv) };
}

export function buildRows(f: FileView, full: string[] | null, expanded: ReadonlySet<number>): { rows: Row[]; items: Item[] } {
  const rows: Row[] = [];
  const items: Item[] = [];
  const fresh = new Set(f.fresh);
  const push = (r: Row) => {
    items.push({ row: rows.length });
    rows.push(r);
  };
  const withGaps = f.status === "modified" || f.status === "renamed";
  let pn = 0;
  let po = 0;
  const gap = (gid: number, newFrom: number, newTo: number, oldFrom: number) => {
    if (!withGaps || newTo < newFrom) return;
    if (expanded.has(gid) && full) {
      for (let k = 0; k <= newTo - newFrom; k++) {
        push({ t: " ", o: oldFrom + k, n: newFrom + k, text: full[newFrom + k - 1] ?? "", fresh: fresh.has(newFrom + k) });
      }
    } else items.push({ gap: { id: gid, newFrom, newTo, oldFrom } });
  };
  f.hunks.forEach((h, hi) => {
    const firstNew = h.newCount === 0 ? h.newStart + 1 : h.newStart;
    gap(hi, pn + 1, firstNew - 1, po + 1);
    for (const l of h.lines) push({ ...l, fresh: l.n !== null && fresh.has(l.n) });
    pn = h.newCount === 0 ? h.newStart : h.newStart + h.newCount - 1;
    po = h.oldCount === 0 ? h.oldStart : h.oldStart + h.oldCount - 1;
  });
  if (f.hunks.length) gap(f.hunks.length, pn + 1, f.lineCount, po + 1);
  return { rows, items };
}

export function pairRows(rows: readonly Row[]): Map<number, number> {
  const pair = new Map<number, number>();
  for (let k = 0; k < rows.length; ) {
    if (rows[k]!.t === "-") {
      let d = k;
      while (d < rows.length && rows[d]!.t === "-") d++;
      let a = d;
      while (a < rows.length && rows[a]!.t === "+") a++;
      for (let m = 0; m < Math.min(d - k, a - d); m++) {
        pair.set(k + m, d + m);
        pair.set(d + m, k + m);
      }
      k = Math.max(a, k + 1);
    } else k++;
  }
  return pair;
}

export const sameRows = (a: readonly Row[], b: readonly Row[]) => a.length === b.length && a.every((r, k) => r.t === b[k]!.t && r.text === b[k]!.text);

function placeSymbols(f: Pick<FileView, "path" | "status">, rows: readonly Row[], mv: ManifestView | null): Pick<FileDiffModel, "syms" | "cover"> {
  const syms = new Map<number, number[]>();
  const cover = new Map<number, number[]>();
  if (!mv || f.status === "deleted") return { syms, cover };
  const rowOfLine = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.t !== "-" && r.n !== null && !rowOfLine.has(r.n)) rowOfLine.set(r.n, i);
  });
  const shown = [...rowOfLine.keys()];
  for (const k of symbolsIn(mv, f.path)) {
    const line = pillLine(mv.symbols[k]!, shown);
    if (line === null) continue;
    const i = rowOfLine.get(line)!;
    syms.set(i, [...(syms.get(i) ?? []), k]);
    const p = mv.symbols[k]!;
    for (const n of shown) {
      if (n < p.start || n > p.end) continue;
      const r = rowOfLine.get(n)!;
      cover.set(r, [...(cover.get(r) ?? []), k]);
    }
  }
  const size = (k: number) => mv.symbols[k]!.end - mv.symbols[k]!.start;
  for (const ks of cover.values()) ks.sort((a, b) => size(a) - size(b));
  return { syms, cover };
}

export function coverSym(m: Pick<FileDiffModel, "cover">, i: number, mv: ManifestView): number | null {
  const ks = m.cover.get(i);
  if (!ks?.length) return null;
  const syms = mv.current.data.symbols!;
  return ks.find((k) => syms[k]!.tests.length) ?? ks[0]!;
}

export const isOnFile = (f: Pick<FileView, "path" | "oldPath">, t: Placed) => t.pos.path === (t.pos.side === "new" ? f.path : f.oldPath);

export const threadsOf = <T extends Placed>(f: Pick<FileView, "path" | "oldPath">, threads: readonly T[]): T[] =>
  threads.filter((t) => !t.pos.missing && isOnFile(f, t));

export function rowOf(m: WithRows, t: Placed): number {
  const line = t.pos.end;
  return t.pos.side === "new" ? m.rows.findIndex((r) => r.n === line && r.t !== "-") : m.rows.findIndex((r) => r.o === line && r.t !== "+");
}

function placeThreads(f: Pick<FileView, "path" | "oldPath">, rows: readonly Row[], threads: readonly ThreadView[]): Pick<FileDiffModel, "anchors" | "outside"> {
  const anchors = new Map<number, ThreadView[]>();
  const outside: ThreadView[] = [];
  for (const t of threadsOf(f, threads)) {
    const i = rowOf({ rows }, t);
    if (i >= 0) {
      const list = anchors.get(i) ?? [];
      list.push(t);
      anchors.set(i, list);
    } else outside.push(t);
  }
  return { anchors, outside };
}

export function gapOf(m: Pick<FileDiffModel, "items">, t: Placed): Gap | null {
  for (const it of m.items) {
    if (!("gap" in it)) continue;
    const g = it.gap;
    const from = t.pos.side === "new" ? g.newFrom : g.oldFrom;
    if (t.pos.end >= from && t.pos.end <= from + (g.newTo - g.newFrom)) return g;
  }
  return null;
}

export function selToInput(m: WithRows, a: number, b: number): { side: Side; start: number; end: number } {
  const end = m.rows[b]!;
  const sd: Side = end.t === "-" ? "old" : "new";
  const e = (sd === "old" ? end.o : end.n)!;
  let start = e;
  for (let i = a; i <= b; i++) {
    const r = m.rows[i]!;
    const v = sd === "old" ? (r.t !== "+" ? r.o : null) : r.t !== "-" ? r.n : null;
    if (v !== null) {
      start = v;
      break;
    }
  }
  return { side: sd, start, end: e };
}

export function defaultSugg(m: WithRows, a: number, b: number): string {
  const out: string[] = [];
  for (let i = a; i <= b; i++) if (m.rows[i]!.t !== "-") out.push(m.rows[i]!.text);
  return out.join("\n");
}

/** A line of a file's diff by its numbers, which hold when gaps are expanded or the rows rebuilt (a row's index does not). */
export type LineAt = { path: string; o: number | null; n: number | null };

export const lineAt = (path: string, r: Pick<Row, "o" | "n">): LineAt => ({ path, o: r.o, n: r.n });

/** The index of the row at `at` in `rows`: the same old and new numbers, else the same new number; -1 when gone. */
export function rowIndexAt(rows: readonly Pick<Row, "o" | "n">[], at: Pick<LineAt, "o" | "n">): number {
  const i = rows.findIndex((r) => r.o === at.o && r.n === at.n);
  return i >= 0 || at.n === null ? i : rows.findIndex((r) => r.n === at.n);
}
