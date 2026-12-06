// What the tabs of an evaluation's page share: the head with the tabs, the reader's settings, the
// files with their scores. The page is a file: everything comes from its data.

import type { EvalFile, EvaluationView, Part } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import { placePoints } from "../src/core/places.ts";
import { inLens, partScore, partScores, reviewPoints, reviewStatus, type CriterionScore, type Lens, type ReviewPoint } from "../src/core/scores.ts";
import { ago, esc, plural, topbar } from "./util.ts";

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
export const fileUrl = (data: PageData) => (name: string) => data.images?.[name] ?? `files/${encodeURIComponent(name)}`;

export interface Scored {
  file: EvalFile;
  index: number;
  parts: { part: Part; score: number | null; scores: CriterionScore[]; loweredBy: ReviewPoint[]; showing: ReviewPoint[] }[];
  fileLevelPoints: ReviewPoint[];
  score: number | null;
}

/** The files with each part's score under the lens, and the file's score: its worst part, or a point on the file outside its parts. */
export function scoreFiles(view: EvaluationView, lens: Lens, all: ReviewPoint[]): Scored[] {
  const placed = placePoints(view.files, all);
  const scored = partScores(view.evaluation, placed.lowering, view.files.flatMap((f) => f.parts.map((p) => p.id)));
  return view.files.map((file, index) => {
    const parts = file.parts.map((part) => {
      const scores = scored.get(part.id) ?? [];
      return { part, scores, score: partScore(scores, lens), loweredBy: placed.lowering.get(part.id) ?? [], showing: placed.shownIn.get(part.id) ?? [] };
    });
    const fileLevelPoints = (placed.onFile.get(file) ?? []).filter((p) => inLens(p, lens));
    const scores = [...parts.map((p) => p.score), ...fileLevelPoints.map((p) => p.score)].filter((s): s is number => s !== null);
    return { file, index, parts, fileLevelPoints, score: scores.length ? Math.min(...scores) : null };
  });
}

export type Tab = "request" | "review" | "code" | "split";

/** The tab an address without one shows: the Request until the detailed review has started, then the Review. */
export const defaultTab = (data: PageData): Tab => (reviewStatus(data.view.evaluation) === "draft" ? "request" : "review");

/** What the Review tab says next to its name: not run yet, at work, or a dot when points are left to fix. */
function reviewState(data: PageData): string {
  const e = data.view.evaluation;
  const status = reviewStatus(e);
  if (status === "draft") return ` <span class="cnt">not run</span>`;
  if (status === "running") return ` <span class="cnt">at work</span>`;
  return reviewPoints(e).toFix.length ? ` <span class="dot" title="Points to fix"></span>` : "";
}

/** The top of every tab: the topbar, the branches and the tabs. */
export function pageHead(data: PageData, tab: Tab): string {
  const view = data.view;
  const e = view.evaluation;
  const adds = view.files.reduce((n, f) => n + f.additions, 0);
  const dels = view.files.reduce((n, f) => n + f.deletions, 0);
  const link = (t: Tab, label: string, extra = "") => `<a href="#${t}"${tab === t ? ' class="on" aria-current="page"' : ""}>${label}${extra}</a>`;
  return `${topbar([esc(data.project), `Evaluation #${e.id}`])}
    <div class="evhead">
      <div class="hrow wrap"><h1><span class="br">${esc(e.head)}</span> <span class="mut">→</span> <span class="br">${esc(e.base)}</span></h1><span class="sp"></span>
        <span class="mut">${plural(view.commits.length, "commit")} · ${plural(view.files.length, "file")} · <span class="plus">+${adds}</span> <span class="minus">−${dels}</span> · ${esc(e.createdBy)}, ${ago(e.createdAt)}</span></div>
      <nav class="tabs" aria-label="Evaluation tabs">
        ${link("request", "Request")}${link("review", "Review", reviewState(data))}${link("code", "Code")}${data.split ? link("split", "Split", ` <span class="cnt">${data.split.chunks.length}</span>`) : ""}
      </nav>
    </div>`;
}
