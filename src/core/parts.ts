import type { DiffLine, EvalFile, FileDiff, Part } from "./model.ts";

// Small parts let the colours point at the problem: a part ends where unchanged code separates two
// changes (once it has PART_MIN changed lines), at a blank line past PART_TARGET, and at PART_MAX.
export const PART_MIN = 4;
export const PART_TARGET = 12;
/** Hard limit when no context or blank line comes. */
export const PART_MAX = 40;

export const changed = (l: DiffLine) => l.t !== " ";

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
