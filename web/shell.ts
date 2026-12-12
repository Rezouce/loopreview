// What the tabs of an evaluation's page share: the head with the tabs, the reader's settings. The
// page is a file: everything comes from its data.

import type { PageData } from "../src/core/page.ts";
import { esc, topbar } from "../src/core/html.ts";
import { sortRemarks } from "../src/core/remarks.ts";
import { hasAnalysis } from "../src/core/model.ts";
import { reviewStatus } from "../src/core/scores.ts";
import { ago, plural } from "./util.ts";

export const store = {
  get: (k: string, d: string) => {
    try {
      return localStorage.getItem(`lr.${k}`) ?? d;
    } catch {
      return d;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(`lr.${k}`, v);
    } catch {}
  },
};

/** Where the page finds a file of the manifest: inlined, or next to it, in files/. */
export const fileUrl = (data: PageData) => (name: string) => data.images?.[name] ?? `files/${name.split("/").map(encodeURIComponent).join("/")}`;

export type Tab = "analysis" | "review" | "split";

/**
 * The tab an address without one shows: the Analysis until the detailed review has started, then
 * the Review; the Split of a branch split with neither an analysis nor a review.
 */
export function defaultTab(data: PageData): Tab {
  const e = data.view.evaluation;
  if (reviewStatus(e) !== "draft") return "review";
  return data.split && !hasAnalysis(e) ? "split" : "analysis";
}

/** What the Review tab says next to its name: not run yet, at work, or a dot when remarks are left to fix or to settle. */
function reviewState(data: PageData): string {
  const e = data.view.evaluation;
  const status = reviewStatus(e);
  if (status === "draft") return ` <span class="cnt">not run</span>`;
  if (status === "running") return ` <span class="cnt">at work</span>`;
  const { toFix, toSettle } = sortRemarks(e, data.view.remarks);
  return toFix.length || toSettle.length ? ` <span class="dot" title="Remarks to fix or to settle"></span>` : "";
}

/** The top of every tab: the topbar, the branches and the tabs. */
export function pageHead(data: PageData, tab: Tab): string {
  const view = data.view;
  const e = view.evaluation;
  const adds = view.files.reduce((n, f) => n + f.additions, 0);
  const dels = view.files.reduce((n, f) => n + f.deletions, 0);
  const link = (t: Tab, label: string, extra = "") => `<a href="#${t}"${tab === t ? ' class="on" aria-current="page"' : ""}>${label}${extra}</a>`;
  return `${topbar([esc(data.project), `Evaluation #${e.id}`], "#/")}
    <div class="evhead">
      <div class="hrow wrap"><h1><span class="br">${esc(e.head)}</span> <span class="mut">→</span> <span class="br">${esc(e.base)}</span></h1><span class="sp"></span>
        <span class="mut">${plural(view.commits.length, "commit")} · ${plural(view.files.length, "file")} · <span class="plus">+${adds}</span> <span class="minus">−${dels}</span> · ${esc(e.createdBy)}, updated ${ago(e.updatedAt)}</span></div>
      <nav class="tabs" aria-label="Evaluation tabs">
        ${link("analysis", "Analysis")}${link("review", "Review", reviewState(data))}${data.split ? link("split", "Split", ` <span class="cnt">${data.split.chunks.length}</span>`) : ""}
      </nav>
    </div>`;
}
