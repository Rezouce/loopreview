import type { Hunk } from "./model.ts";

/**
 * Report de numéros de ligne d'une version d'un fichier vers une autre, à partir des hunks
 * d'un diff -U0 entre les deux versions.
 */

const oldFirst = (h: Hunk) => (h.oldCount === 0 ? h.oldStart + 1 : h.oldStart);
const newFirst = (h: Hunk) => (h.newCount === 0 ? h.newStart + 1 : h.newStart);

export interface Mapped {
  line: number;
  changed: boolean;
}

export function mapLine(hunks: Hunk[], line: number): Mapped {
  let delta = 0;
  for (const h of hunks) {
    const os = oldFirst(h);
    if (line < os) break;
    if (h.oldCount > 0 && line <= os + h.oldCount - 1) {
      return { line: newFirst(h) + Math.min(line - os, Math.max(h.newCount - 1, 0)), changed: true };
    }
    delta = newFirst(h) + h.newCount - (os + h.oldCount);
  }
  return { line: line + delta, changed: false };
}

/** Vrai si une ligne de [start, end] a été modifiée ou si du code a été inséré au milieu. */
export function rangeChanged(hunks: Hunk[], start: number, end: number): boolean {
  return hunks.some((h) => {
    const os = oldFirst(h);
    if (h.oldCount > 0) return os <= end && os + h.oldCount - 1 >= start;
    return os > start && os <= end;
  });
}

export function mapRange(hunks: Hunk[], start: number, end: number) {
  const a = mapLine(hunks, start);
  const b = mapLine(hunks, end);
  return { start: a.line, end: Math.max(a.line, b.line), outdated: rangeChanged(hunks, start, end) };
}
