// The Code tab of an evaluation: the diff as in a pull request, each part on a background coloured
// by its score, findings under the lines they point at, folded to their title. The finding the
// reader opened from the Review tab shows its problem and fix, with the way to the next one.
// Nothing is folded unless asked; deleted and generated files are hidden by default unless a point
// lowers their score, and any file can be hidden from the list.

import type { DiffLine, EvalFile, Evaluation, EvaluationView } from "../src/core/model.ts";
import { partRange } from "../src/core/parts.ts";
import { ALL_CRITERIA, MAX_SCORE, codePoints, inLens, lensCriteria, lineScore, partBackground, partScore, reviewPoints, type Lens, type ReviewPoint } from "../src/core/scores.ts";
import { fileOf, findingEndsOn, partAt, placeCovers, shownInCode, versionNote } from "../src/core/places.ts";
import type { PageData } from "../src/core/page.ts";
import { pageHead, scoreFiles, store, type Scored } from "./shell.ts";
import { REFUSED_TAG, badge, block, critName, esc, hl, plural, refusedHTML, scoreVar } from "./util.ts";

const addsNothingToJudge = (f: EvalFile) => f.skipped === "deleted" || f.skipped === "generated" || f.skipped === "binary";

export const showsScore = (f: Scored) => !f.file.skipped || (f.score !== null && f.score < MAX_SCORE);

/** Files hidden until the reader shows them: they add nothing to judge, unless a point lowers their score. */
export const hiddenByDefault = (f: Scored) => addsNothingToJudge(f.file) && !showsScore(f);

export interface CodeOptions {
  lens: Lens;
  fold: boolean;
  foldAt: number;
  weakOnly: boolean;
  weakAt: number;
  /** Files the reader showed or hid by hand, by path. */
  shown: Map<string, boolean>;
}

export function visibleFiles(files: Scored[], o: CodeOptions): Scored[] {
  return files.filter((f) => {
    const byHand = o.shown.get(f.file.path);
    if (byHand !== undefined) return byHand;
    if (hiddenByDefault(f)) return false;
    return !o.weakOnly || (f.score !== null && f.score < o.weakAt);
  });
}

/** The finding the reader opened, and the way to the one before and after it in its list on the Review tab. */
export interface Focus {
  id: string;
  /** "3 of 21 to fix". */
  place: string;
  prev: string | null;
  next: string | null;
}

/** Where a finding sits in the Review tab's lists, counted as the Review tab counts them; Previous and Next skip
 * the points the Code tab cannot show. */
export function focusOf(e: Evaluation, id: string, files: EvalFile[]): Focus | null {
  const { toFix, minor } = reviewPoints(e);
  for (const [list, label] of [[toFix, "to fix"], [minor, "minor"]] as const) {
    const i = list.findIndex((p) => p.id === id);
    if (i < 0) continue;
    const prev = list.slice(0, i).reverse().find((p) => shownInCode(p, files))?.id ?? null;
    const next = list.slice(i + 1).find((p) => shownInCode(p, files))?.id ?? null;
    return { id, place: `${i + 1} of ${list.length} ${label}`, prev, next };
  }
  return null;
}

const findingHead = (f: ReviewPoint) => `${badge(f.score, "s", undefined, f.minimum)}<span class="chip">${esc(critName(f.criterion))}</span><b>${esc(f.title)}</b>${f.notFixed ? REFUSED_TAG : ""}`;

export function findingBox(f: ReviewPoint, focus: Focus | null = null): string {
  const on = focus?.id === f.id;
  const lines = f.lineStart ? `line${f.lineEnd && f.lineEnd !== f.lineStart ? `s ${f.lineStart}–${f.lineEnd}` : ` ${f.lineStart}`}${versionNote(f.version)}` : "";
  const nav = focus && on
    ? `<div class="navf mut"><span>${esc(focus.place)}</span><span class="sp"></span>${focus.prev ? `<a class="btn sm ghost" href="#finding/${esc(focus.prev)}">‹ Previous</a>` : ""}${focus.next ? `<a class="btn sm" href="#finding/${esc(focus.next)}">Next ›</a>` : `<a class="btn sm" href="#review">Back to the review</a>`}</div>`
    : "";
  return `<details class="finding${on ? " focus" : ""}" id="f-${esc(f.id)}" style="${scoreVar(f.score, f.minimum)}"${on ? " open" : ""}>
    <summary class="finding-h">${findingHead(f)}${lines ? `<span class="mut">${lines}</span>` : ""}</summary>
    <div class="finding-d">${f.notFixed ? refusedHTML(f.detail, f.notFixed) : `${block("Problem", f.detail)}${block("Fix", f.fix)}`}${nav}</div></details>`;
}

const linkFromOtherPart = (f: ReviewPoint) =>
  `<a class="finding finding-ref" href="#finding/${esc(f.id)}" style="${scoreVar(f.score, f.minimum)}"><span class="finding-h">${findingHead(f)}<span class="mut">also on these lines, shown with its first part ›</span></span></a>`;

/** The minimum a score is coloured against: that of the worst point that gives it, else the page's default. */
const goodOf = (score: number | null, points: ReviewPoint[]) => points.filter((p) => p.score === score).sort((a, b) => b.minimum - a.minimum)[0]?.minimum;

function line(l: DiffLine, path: string, score: number | null, hit = false, good?: number): string {
  const cls = `${l.t === "+" ? "add" : l.t === "-" ? "del" : "ctx"}${hit ? " hit" : ""}`;
  const tint = l.t === " " ? "" : ` style="${scoreVar(score, good)}"`;
  return `<div class="ln ${cls}${l.t !== " " && score !== null ? " scored" : ""}"${tint}><span class="no">${l.o ?? ""}</span><span class="no">${l.n ?? ""}</span><span class="sg">${l.t === " " ? "" : l.t}</span><span class="tx">${hl(l.text, path, null) || " "}</span></div>`;
}

/** The minimum a file's score is coloured against, in its heading and in the file list alike: that of its worst point under the lens. */
export const fileGood = (f: Scored, lens: Lens) => goodOf(f.score, [...f.fileLevelPoints, ...f.parts.flatMap((p) => p.loweredBy)].filter((x) => inLens(x, lens)));

export function fileHTML(f: Scored, o: CodeOptions, criteria: string[], open: Set<string>, focus: Focus | null = null): string {
  const head = `<div class="file-h"><span class="file-badge">${showsScore(f) ? badge(f.score, "", undefined, fileGood(f, o.lens)) : ""}</span><b class="mono path">${esc(f.file.path)}</b>
    ${f.file.status !== "modified" ? `<span class="tag">${f.file.status}</span>` : ""}<span class="sp"></span><span class="dstat"><span class="plus">+${f.file.additions}</span> <span class="minus">−${f.file.deletions}</span></span>
    <button class="btn sm ghost" data-act="hide-file" data-path="${esc(f.file.path)}" title="Hide this file">Hide</button></div>`;
  const fileFindings = f.fileLevelPoints.length ? `<div class="part-f file-f">${f.fileLevelPoints.map((x) => findingBox(x, focus)).join("")}</div>` : "";
  if (f.file.skipped)
    return `<div class="file" id="file-${f.index}">${head}${fileFindings}<div class="skipped mut">${f.file.skipped === "binary" ? "Binary file" : f.file.skipped === "deleted" ? `Deleted file, ${plural(f.file.deletions, "line")}` : "Generated file"}: ${showsScore(f) ? "scored only by the points on it." : "not scored."}</div></div>`;
  const parts = f.parts
    .map(({ part, score, scores, loweredBy, showing }) => {
      const r = partRange(part);
      const where = `${r.side === "new" ? "lines" : "removed lines"} ${r.start}–${r.end}`;
      const pFindings = loweredBy.filter((x) => inLens(x, o.lens));
      const good = goodOf(score, pFindings);
      // A part with a point that blocks the change stays open, whatever its score.
      if (o.fold && score !== null && score >= o.foldAt && !pFindings.some((x) => x.score < x.minimum) && !open.has(part.id))
        return `<button class="part folded" id="part-${part.id}" data-act="unfold" data-part="${part.id}" style="${scoreVar(score, good)}">${badge(score, "s", undefined, good)}<span class="mono">${esc(where)}</span><span class="mut">${plural(part.lines.length, "line")} · show</span></button>`;
      const chips = criteria
        .map((c) => {
          const s = partScore(scores, c as Lens);
          return `<span class="chip sc-chip" style="${scoreVar(s, goodOf(s, pFindings.filter((x) => x.criterion === c)))}">${esc(critName(c))} <b>${s ?? "–"}</b></span>`;
        })
        .join("");
      const shownHere = showing.filter((x) => inLens(x, o.lens));
      const placed = new Set<ReviewPoint>();
      const background = score === null ? null : partBackground(part, pFindings);
      const rows = part.lines
        .map((l) => {
          const hit = !!focus && pFindings.some((x) => x.id === focus.id && placeCovers(x, l));
          const ls = lineScore(background, l, pFindings);
          const html = line(l, part.path, ls, hit, goodOf(ls, pFindings.filter((x) => placeCovers(x, l))) ?? good);
          const end = shownHere.filter((x) => !placed.has(x) && findingEndsOn(x, l));
          end.forEach((x) => placed.add(x));
          return html + end.map((x) => `<div class="inline-f">${findingBox(x, focus)}</div>`).join("");
        })
        .join("");
      const rest = shownHere.filter((x) => !placed.has(x));
      const shownElsewhere = pFindings.filter((x) => !shownHere.includes(x));
      return `<div class="part" id="part-${part.id}" style="${scoreVar(score, good)}">
        <div class="part-h">${badge(score, "s", undefined, good)}<span class="mono">${esc(where)}</span>${chips}
          ${open.has(part.id) && o.fold ? `<span class="sp"></span><button class="btn sm ghost" data-act="fold" data-part="${part.id}">Fold</button>` : ""}</div>
        <div class="code"><div class="rows">${rows}</div></div>
        ${rest.length || shownElsewhere.length ? `<div class="part-f">${rest.map((x) => findingBox(x, focus)).join("")}${shownElsewhere.map(linkFromOtherPart).join("")}</div>` : ""}
      </div>`;
    })
    .join("");
  return `<div class="file" id="file-${f.index}">${head}${fileFindings}${parts}</div>`;
}

/** The part or file at the top of the screen, and where it is, to put it back there after a redraw. */
function anchor(): { id: string; top: number } | null {
  const bar = document.querySelector(".toolbar")?.getBoundingClientRect().bottom ?? 0;
  // The first part whose top shows under the toolbar: a part above it, or the file holding them,
  // change height with the lens. Else the part that covers the top of the screen.
  const parts = [...document.querySelectorAll<HTMLElement>(".files .part")];
  const el = parts.find((p) => p.getBoundingClientRect().top >= bar - 4) ?? parts.find((p) => p.getBoundingClientRect().bottom > bar);
  return el ? { id: el.id, top: el.getBoundingClientRect().top } : null;
}

export function openFinding(view: EvaluationView, finding: string | null): { opened?: ReviewPoint; focus: Focus | null; revealPath: string | null } {
  const opened = finding ? codePoints(view.evaluation).find((x) => x.id === finding) : undefined;
  const file = opened && fileOf(view.files, opened);
  if (!opened || !file) return { focus: null, revealPath: null };
  const focus = focusOf(view.evaluation, opened.id, view.files) ?? { id: opened.id, place: "", prev: null, next: null };
  return { opened, focus, revealPath: file.path };
}

export function renderCode(app: HTMLElement, data: PageData, target: string | null, finding: string | null = null) {
  const o: CodeOptions = {
    lens: store.get("criterionLens", ALL_CRITERIA) as Lens,
    fold: store.get("fold", "0") === "1",
    foldAt: Number(store.get("foldAt", "9")),
    weakOnly: store.get("weakOnly", "0") === "1",
    weakAt: Number(store.get("weakAt", "8")),
    shown: new Map(),
  };
  const open = new Set<string>();
  const view = data.view;
  const { opened, focus, revealPath } = openFinding(view, finding);
  // The finding the reader opened shows whatever the lens.
  if (opened && o.lens !== ALL_CRITERIA && o.lens !== opened.criterion) o.lens = ALL_CRITERIA;
  if (opened) target = partAt(view.files, opened);
  if (revealPath) o.shown.set(revealPath, true);
  document.title = `#${view.evaluation.id} ${view.evaluation.head} · Code · ${data.project} · LoopReview`;

  const draw = (keep = true) => {
    const at = keep ? anchor() : null;
    const y = window.scrollY;
    const e = view.evaluation;
    const asked = lensCriteria(e, ALL_CRITERIA);
    if (o.lens !== ALL_CRITERIA && !asked.includes(o.lens)) o.lens = ALL_CRITERIA;
    const files = scoreFiles(view, o.lens, codePoints(e));
    const visible = visibleFiles(files, o);
    const shownSet = new Set(visible.map((f) => f.index));
    const hiddenDefault = files.filter((f) => hiddenByDefault(f) && !shownSet.has(f.index)).length;
    const hidden = files.length - visible.length;
    const criteria = lensCriteria(e, o.lens);

    const lensBar = asked.length
      ? `<div class="lens" role="group" aria-label="Colour the code by">
          <button class="seg${o.lens === ALL_CRITERIA ? " on" : ""}" data-act="lens" data-lens="${ALL_CRITERIA}">All criteria</button>
          ${e.criteria.filter((c) => asked.includes(c.id))
            .map((c) => `<button class="seg${o.lens === c.id ? " on" : ""}" data-act="lens" data-lens="${c.id}">${esc(c.name)}</button>`)
            .join("")}
        </div>`
      : `<span class="mut">No agent has scored this evaluation yet.</span>`;
    const num = (act: string, value: number) => `<input type="number" class="num" min="0" max="${MAX_SCORE}" value="${value}" data-act="${act}" aria-label="Score">`;
    const nav = files
      .map(
        (f) => `<label class="nav-f${shownSet.has(f.index) ? "" : " off"}">
          <input type="checkbox" data-act="show-file" data-path="${esc(f.file.path)}"${shownSet.has(f.index) ? " checked" : ""} aria-label="Show ${esc(f.file.path)}">
          ${showsScore(f) ? badge(f.score, "s", undefined, fileGood(f, o.lens)) : `<span class="sc s skip">·</span>`}
          <a href="#" class="nav-p" data-act="goto-file" data-file="${f.index}" title="${esc(f.file.path)}">${esc(f.file.path)}</a></label>`,
      )
      .join("");

    app.innerHTML = `${pageHead(data, "code")}
    <main class="page wide codepage">
      <div class="toolbar">${lensBar}<span class="sp"></span>
        <label class="check"><input type="checkbox" data-act="fold" ${o.fold ? "checked" : ""}> Fold parts scored ≥ ${num("fold-at", o.foldAt)}, except those with a point to fix</label>
        <label class="check"><input type="checkbox" data-act="weak-only" ${o.weakOnly ? "checked" : ""}> Only files below ${num("weak-at", o.weakAt)}</label>
        <span class="legend" aria-hidden="true"><span>0</span><span class="grad"></span><span>${MAX_SCORE}</span></span></div>
      <div class="codegrid">
        <details class="nav" open><summary>${plural(files.length, "file")}${hidden ? ` · ${hidden} hidden` : ""}</summary>
          <div class="nav-acts"><button class="btn sm ghost" data-act="show-all">Show all</button><button class="btn sm ghost" data-act="reset-files">Default</button></div>
          <div class="nav-l">${nav}</div></details>
        <div class="files">
          ${hiddenDefault ? `<div class="hidden-note mut">${plural(hiddenDefault, "deleted or generated file")} hidden. <button class="linkbtn" data-act="show-skipped">Show them</button></div>` : ""}
          ${visible.map((f) => fileHTML(f, o, criteria, open, focus)).join("") || `<div class="empty">No file to show.</div>`}
        </div>
      </div>
    </main>`;
    const el = at && document.getElementById(at.id);
    if (el) window.scrollBy(0, el.getBoundingClientRect().top - at.top);
    else if (keep) window.scrollTo(0, y);
  };

  /** Brings an element under the toolbar; `above` keeps that much of what precedes it in sight (the lines a finding is about). */
  const goto = (el: Element | null, above = 0) => {
    if (!el) return;
    el.scrollIntoView({ block: "start" });
    window.scrollBy(0, -((document.querySelector(".toolbar")?.getBoundingClientRect().bottom ?? 0) + 8 + above));
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1400);
  };

  const reveal = (part: string) => {
    const file = view.files.find((f) => f.parts.some((p) => p.id === part));
    if (file) o.shown.set(file.path, true);
    open.add(part);
  };

  app.onclick = (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "lens") {
      o.lens = b.dataset.lens as Lens;
      store.set("criterionLens", o.lens);
      draw();
    } else if (act === "unfold" || act === "fold") {
      if (b.tagName === "INPUT") return;
      if (act === "unfold") open.add(b.dataset.part!);
      else open.delete(b.dataset.part!);
      draw();
    } else if (act === "goto-file") {
      ev.preventDefault();
      goto(document.getElementById(`file-${b.dataset.file}`));
    } else if (act === "hide-file") {
      o.shown.set(b.dataset.path!, false);
      draw();
    } else if (act === "show-all") {
      for (const f of view.files) o.shown.set(f.path, true);
      draw();
    } else if (act === "reset-files") {
      o.shown.clear();
      draw();
    } else if (act === "show-skipped") {
      for (const f of view.files) if (addsNothingToJudge(f)) o.shown.set(f.path, true);
      draw();
    }
  };
  app.onchange = (ev) => {
    const t = ev.target as HTMLInputElement;
    const act = t.dataset.act;
    if (act === "fold") {
      o.fold = t.checked;
      store.set("fold", o.fold ? "1" : "0");
    } else if (act === "fold-at" || act === "weak-at") {
      const v = Math.max(0, Math.min(MAX_SCORE, Math.round(Number(t.value))));
      if (!t.value.trim() || !Number.isFinite(v)) return;
      if (act === "fold-at") store.set("foldAt", String((o.foldAt = v)));
      else store.set("weakAt", String((o.weakAt = v)));
    } else if (act === "weak-only") {
      o.weakOnly = t.checked;
      store.set("weakOnly", o.weakOnly ? "1" : "0");
    } else if (act === "show-file") o.shown.set(t.dataset.path!, t.checked);
    else return;
    draw();
  };

  if (target) reveal(target);
  draw(false);
  if (focus) goto(document.getElementById(`f-${focus.id}`), 160);
  else if (target) goto(document.getElementById(`part-${target}`));
  else window.scrollTo(0, 0);

}
