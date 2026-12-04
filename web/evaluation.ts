// The Summary page of an evaluation: the task, the owner's proofs and manifest, the agents, the
// scores per criterion and the findings. The page is a file: everything comes from its data.

import { RUNNERS, type Agent, type EvalFile, type EvaluationView, type Part } from "../src/core/model.ts";
import type { PageData } from "../src/core/page.ts";
import {
  GOOD_SCORE,
  MAX_SCORE,
  contextNotes,
  evalStatus,
  findings,
  ALL_CRITERIA,
  lensCriteria,
  overall,
  partNotes,
  partScore,
  type FindingRef,
  type Lens,
  type Note,
} from "../src/core/scores.ts";
import { manifestHTML, verificationHTML, type ManifestView } from "./manifest.ts";
import { responsesHTML } from "./responses.ts";
import { ago, badge, critName, esc, plural, scoreVar, topbar } from "./util.ts";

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
  parts: { part: Part; score: number | null; notes: Note[] }[];
  score: number | null;
}

/** The files with each part's score under the lens, and the file's score (its worst part). */
export function scoreFiles(view: EvaluationView, lens: Lens): Scored[] {
  const notes = partNotes(view.evaluation);
  return view.files.map((file, index) => {
    const parts = file.parts.map((part) => {
      const n = notes.get(part.id) ?? [];
      return { part, notes: n, score: partScore(n, lens) };
    });
    const scores = parts.map((p) => p.score).filter((s): s is number => s !== null);
    return { file, index, parts, score: scores.length ? Math.min(...scores) : null };
  });
}

export function findingBox(f: FindingRef, withPlace = ""): string {
  const lines = f.lineStart ? `line${f.lineEnd && f.lineEnd !== f.lineStart ? `s ${f.lineStart}–${f.lineEnd}` : ` ${f.lineStart}`}` : "";
  const head = `${badge(f.score, "s")}<span class="chip">${esc(critName(f.criterion))}</span><b>${esc(f.title)}</b>${withPlace}${lines && !withPlace ? `<span class="mut">${lines}</span>` : ""}<span class="sp"></span><span class="mono mut fid" title="Its id: the owner's response names it">${esc(f.id)}</span>`;
  if (!f.detail) return `<div class="finding" style="${scoreVar(f.score)}"><div class="finding-h">${head}</div></div>`;
  return `<details class="finding" style="${scoreVar(f.score)}"><summary class="finding-h">${head}</summary><div class="finding-d">${esc(f.detail)}</div></details>`;
}

/** The top of both pages: the topbar, the branches and the Summary / Code tabs. */
export function pageHead(data: PageData, tab: "summary" | "code"): string {
  const view = data.view;
  const e = view.evaluation;
  const adds = view.files.reduce((n, f) => n + f.additions, 0);
  const dels = view.files.reduce((n, f) => n + f.deletions, 0);
  return `${topbar([esc(data.project), `Evaluation #${e.id}`])}
    <div class="evhead">
      <div class="hrow wrap"><h1><span class="br">${esc(e.head)}</span> <span class="mut">→</span> <span class="br">${esc(e.base)}</span></h1>
        ${evalStatus(e) === "draft" ? `<span class="pill k-warn">waiting for its agents</span>` : evalStatus(e) === "running" ? `<span class="pill k-run">agents at work</span>` : ""}<span class="sp"></span>
        <span class="mut">${plural(view.commits.length, "commit")} · ${plural(view.files.length, "file")} · <span class="plus">+${adds}</span> <span class="minus">−${dels}</span> · ${esc(e.createdBy)}, ${ago(e.createdAt)}</span></div>
      <nav class="tabs" aria-label="Evaluation pages">
        <a href="#"${tab === "summary" ? ' class="on" aria-current="page"' : ""}>Summary</a>
        <a href="#code"${tab === "code" ? ' class="on" aria-current="page"' : ""}>Code</a>
      </nav>
    </div>`;
}

function agentRow(a: Agent): string {
  const runner = RUNNERS.find((r) => r.id === a.runner)?.name ?? a.runner;
  const pill = a.status === "done" ? `<span class="pill k-ok">done</span>` : `<span class="pill k-run">reviewing</span>`;
  const how = [a.model, a.effort && `reasoning ${a.effort}`].filter(Boolean).join(" · ");
  return `<div class="agent">
    <div class="agent-main"><b>${esc(runner)}</b>${how ? ` <span class="mut mono">${esc(how)}</span>` : ""} ${pill}
      <div class="agent-crits">${a.criteria.map((c) => `<span class="chip">${esc(critName(c))}</span>`).join("")}</div></div>
  </div>`;
}

export function renderEvaluation(app: HTMLElement, data: PageData) {
  const st = { lens: store.get("criterionLens", ALL_CRITERIA) as Lens, items: new Map<string, boolean>(), minor: false };
  const view = data.view;
  const e = view.evaluation;
  document.title = `#${e.id} ${e.head} · ${data.project} · LoopReview`;

  const draw = () => {
    // Keep the manifest items the reader opened or closed by hand.
    for (const d of app.querySelectorAll<HTMLDetailsElement>("details[data-item]"))
      if (d.open !== d.hasAttribute("data-open")) st.items.set(d.dataset.item!, d.open);
    const status = evalStatus(e);
    const asked = lensCriteria(e, ALL_CRITERIA);
    if (st.lens !== ALL_CRITERIA && !asked.includes(st.lens)) st.lens = ALL_CRITERIA;
    const lens = st.lens;
    const mview: ManifestView = { notes: contextNotes(e), lens, open: st.items, fileUrl: fileUrl(data) };
    const intro = `<section class="card head">
        ${e.intent ? `<div class="intent"><span class="mut">Task</span><div>${esc(e.intent).replace(/\n/g, "<br>")}</div></div>` : ""}
        ${verificationHTML(e.manifest ?? null, mview, status === "draft" || e.criteria.some((c) => asked.includes(c.id) && c.judges.includes("proof")))}
        ${
          view.earlier.length
            ? `<div class="earlier mut">Earlier evaluations of this branch${status === "draft" ? ", which its agents will read" : ", read by these agents"}: ${view.earlier
                .map((x) => `<a href="../${x.id}/index.html">#${x.id}</a> <span class="mono">${esc(x.headSha.slice(0, 7))}</span>`)
                .join(" · ")}</div>`
            : ""
        }
        ${e.agents.length ? `<div class="agents">${e.agents.map(agentRow).join("")}</div>` : ""}
      </section>`;
    const owner = e.manifest ? manifestHTML(e.manifest, mview) : "";
    const answers = responsesHTML(e, status !== "done");

    let body: string;
    if (status === "draft") {
      body = `${intro}
        <section class="banner k-info"><span>No agent yet: the agent that prepared this evaluation asks you which criteria and agents to run, then this page shows their result.</span></section>
        ${answers}
        ${owner}`;
    } else {
      const scores = overall(e);
      const all = findings(e);
      const found = all.filter((f) => lens === ALL_CRITERIA || f.criterion === lens);
      const partFile = new Map(view.files.flatMap((f) => f.parts.map((p) => [p.id, f] as const)));
      const weak = (c: string) => scoreFiles(view, c as Lens).flatMap((f) => f.parts).filter((p) => p.score !== null && p.score < GOOD_SCORE).length;
      const busy = (c: string) => e.agents.some((a) => a.criteria.includes(c as never) && a.status !== "done");
      const tiles = e.criteria.filter((c) => asked.includes(c.id))
        .map((c) => {
          const s = scores[c.id] ?? null;
          const summary = e.agents.flatMap((a) => a.result?.summary.filter((x) => x.criterion === c.id) ?? []);
          const w = weak(c.id);
          return `<button class="tile${lens === c.id ? " on" : ""}" data-act="lens" data-lens="${c.id}" style="${scoreVar(s)}" aria-pressed="${lens === c.id}">
            <div class="tile-h">${badge(s, "lg")}<div><b>${esc(c.name)}</b><div class="mut q">${esc(c.question)}</div></div></div>
            <div class="tile-s">${
              summary.length ? summary.map((x) => esc(x.summary)).join("<br>") : busy(c.id) ? `<span class="mut">Agent at work…</span>` : `<span class="mut">No score.</span>`
            }</div>
            ${s !== null ? `<div class="tile-f mut">${w ? `${plural(w, "part")} below ${GOOD_SCORE}` : "No weak part"}</div>` : ""}
          </button>`;
        })
        .join("");
      const shown = st.minor ? found : found.filter((f) => f.score < GOOD_SCORE);
      const place = (f: FindingRef) => {
        const file = f.part ? partFile.get(f.part) : null;
        if (!file) return `<span class="mut">whole change</span>`;
        return `<a href="#code/${f.part}" class="place mono">${esc(file.path)}${f.lineStart ? `:${f.lineStart}` : ""}</a>`;
      };
      body = `${intro}
        <section class="tiles">${tiles}</section>
        ${answers}
        <section class="card">
          <div class="hrow"><h2>Findings</h2><span class="mut">${lens === ALL_CRITERIA ? "" : esc(critName(lens))}</span><span class="sp"></span>
            ${lens !== ALL_CRITERIA ? `<button class="btn sm ghost" data-act="lens" data-lens="${ALL_CRITERIA}">All criteria</button>` : ""}
            ${found.length > shown.length || st.minor ? `<button class="btn sm" data-act="minor">${st.minor ? "Hide minor ones" : `Show ${plural(found.length - shown.length, "minor one")}`}</button>` : ""}</div>
          ${
            shown.length
              ? `<div class="findings">${shown.map((f) => findingBox(f, place(f))).join("")}</div>`
              : `<p class="mut">${status === "running" && !found.length ? "The agents are still at work." : `Nothing below ${GOOD_SCORE}/${MAX_SCORE}.`}</p>`
          }
        </section>
        ${owner}`;
    }

    const y = window.scrollY;
    app.innerHTML = `${pageHead(data, "summary")}<main class="page wide">${body}</main>`;
    window.scrollTo(0, y);
  };

  app.onclick = (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!b) return;
    if (b.dataset.act === "lens") {
      st.lens = b.dataset.lens as Lens;
      store.set("criterionLens", st.lens);
      draw();
    } else if (b.dataset.act === "minor") {
      st.minor = !st.minor;
      draw();
    }
  };
  draw();
  window.scrollTo(0, 0);
}
