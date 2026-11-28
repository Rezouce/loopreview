// The table that replaces a lockfile's diff: one row per package whose version changed, riskiest
// first, with patch updates folded under one line. Pure: it returns HTML strings.

import { CHANGE_ORDER, type ChangeKind, type LockChange, type LockSummary } from "../src/core/lockfile.ts";
import { esc, plural } from "./util.ts";

const KIND: Record<ChangeKind, { label: string; cls: string; count: (n: number) => string }> = {
  major: { label: "major", cls: "k-fix", count: (n) => plural(n, "major update") },
  other: { label: "other", cls: "k-warn", count: (n) => plural(n, "other change") },
  added: { label: "added", cls: "k-info", count: (n) => `${n} added` },
  removed: { label: "removed", cls: "k-nit", count: (n) => `${n} removed` },
  minor: { label: "minor", cls: "k-warn", count: (n) => plural(n, "minor update") },
  patch: { label: "patch", cls: "k-nit", count: (n) => plural(n, "patch update") },
};

/** The count shown in the file header, e.g. "59 packages · 2 minor updates". */
export function lockCountLabel(s: LockSummary): string {
  const n = s.changes.length;
  if (!n) return "no version change";
  const notable = CHANGE_ORDER.filter((k) => k !== "patch" && s.counts[k]).map((k) => KIND[k].count(s.counts[k]));
  return [plural(n, "package"), ...(notable.length ? notable : ["patch updates only"])].join(" · ");
}

const versions = (list: string[]) => (list.length ? list.map(esc).join("<br>") : '<span class="mut">—</span>');

function rowHTML(c: LockChange) {
  const k = KIND[c.kind];
  const pill = `<span class="pill ${k.cls}"${c.down ? ' title="Downgrade: the new version is older"' : ""}>${k.label}${c.down ? " ↓" : ""}</span>`;
  return `<tr><td class="lkname">${esc(c.name)}</td><td>${versions(c.before)}</td><td>${versions(c.after)}</td><td>${pill}</td></tr>`;
}

/** The summary body of file `f`; `patchesOpen` lists the patch updates instead of folding them. */
export function lockTableHTML(s: LockSummary, f: number, patchesOpen: boolean): string {
  const bar = `<div class="lkbar"><span class="lkcap">Version changes read from both sides of the lockfile.</span><span class="lknarrow">${esc(lockCountLabel(s))}</span><span class="sp"></span><button class="btn sm" data-act="lock-raw" data-f="${f}">Show the diff</button></div>`;
  if (!s.changes.length) return `${bar}<div class="fnote">No package changed version: only the lockfile's metadata changed.</div>`;
  const main = s.changes.filter((c) => c.kind !== "patch");
  const patches = s.changes.filter((c) => c.kind === "patch");
  let rows = main.map(rowHTML).join("");
  if (patches.length) {
    const what = `${patchesOpen ? "" : "+ "}${plural(patches.length, "patch update")}`;
    rows += `<tr class="lkmore"><td colspan="4"><button class="lnk" data-act="lock-patches" data-f="${f}" aria-expanded="${patchesOpen}">${what} · ${patchesOpen ? "hide" : "show"}</button></td></tr>`;
    if (patchesOpen) rows += patches.map(rowHTML).join("");
  }
  return `${bar}<div class="lkwrap"><table class="lktable"><thead><tr><th>Package</th><th>Before</th><th>After</th><th>Change</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

/** The bar above a lockfile's raw diff, to go back to the summary; a thread on the file pins the raw diff, so no button then. */
export const lockRawBarHTML = (f: number, pinned = false) =>
  pinned
    ? `<div class="lkbar"><span>Raw diff of the lockfile: a thread is on its lines.</span></div>`
    : `<div class="lkbar"><span>Raw diff of the lockfile.</span><span class="sp"></span><button class="btn sm" data-act="lock-raw" data-f="${f}">Show the summary</button></div>`;
