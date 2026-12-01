// The Summary page of an evaluation: the task, the owner's proofs and manifest, the agents, the
// scores per criterion and the findings. While the evaluation is prepared but not started, it is
// where the human chooses the agents and starts it.

import { CRITERIA, RUNNERS, criterion, type Agent, type EvalFile, type EvaluationView, type Part } from "../src/core/model.ts";
import {
  GOOD_SCORE,
  MAX_SCORE,
  contextNotes,
  evalStatus,
  findings,
  lensCriteria,
  overall,
  partNotes,
  partScore,
  type FindingRef,
  type Lens,
  type Note,
} from "../src/core/scores.ts";
import { api, type ProjectInfo } from "./api.ts";
import { manifestHTML, verificationHTML, type ManifestView } from "./manifest.ts";
import { bindPicker, newPicker, pickerAgents, pickerHTML, problems } from "./picker.ts";
import { ago, badge, duration, esc, plural, scoreVar, toast, topbar } from "./util.ts";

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

export const critName = (id: string) => criterion(id)?.name ?? id;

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
  const head = `${badge(f.score, "s")}<span class="chip">${esc(critName(f.criterion))}</span><b>${esc(f.title)}</b>${withPlace}${lines && !withPlace ? `<span class="mut">${lines}</span>` : ""}`;
  if (!f.detail) return `<div class="finding" style="${scoreVar(f.score)}"><div class="finding-h">${head}</div></div>`;
  return `<details class="finding" style="${scoreVar(f.score)}"><summary class="finding-h">${head}</summary><div class="finding-d">${esc(f.detail)}</div></details>`;
}

/** The top of both pages: the topbar, the branches and the Summary / Code tabs. */
export function pageHead(project: ProjectInfo, view: EvaluationView, tab: "summary" | "code"): string {
  const e = view.evaluation;
  const adds = view.files.reduce((n, f) => n + f.additions, 0);
  const dels = view.files.reduce((n, f) => n + f.deletions, 0);
  const base = `#/p/${project.id}/e/${e.id}`;
  return `${topbar([`<a href="#/p/${project.id}">${esc(project.name)}</a>`, `Evaluation #${e.id}`])}
    <div class="evhead">
      <div class="hrow wrap"><h1><span class="br">${esc(e.head)}</span> <span class="mut">→</span> <span class="br">${esc(e.base)}</span></h1>
        ${evalStatus(e) === "draft" ? `<span class="pill k-warn">waiting for its agents</span>` : ""}<span class="sp"></span>
        <span class="mut">${plural(view.commits.length, "commit")} · ${plural(view.files.length, "file")} · <span class="plus">+${adds}</span> <span class="minus">−${dels}</span> · ${esc(e.createdBy)}, ${ago(e.createdAt)}</span></div>
      <nav class="tabs" aria-label="Evaluation pages">
        <a href="${base}"${tab === "summary" ? ' class="on" aria-current="page"' : ""}>Summary</a>
        <a href="${base}/code"${tab === "code" ? ' class="on" aria-current="page"' : ""}>Code</a>
      </nav>
    </div>`;
}

function agentRow(a: Agent): string {
  const runner = RUNNERS.find((r) => r.id === a.runner)?.name ?? a.runner;
  const live = a.status === "running" || a.status === "queued";
  const pill =
    a.status === "done"
      ? `<span class="pill k-ok">done</span>`
      : live
        ? `<span class="pill k-run"><span class="spin"></span>${a.status === "queued" ? "starting" : "scoring"}</span>`
        : a.status === "cancelled"
          ? `<span class="pill">cancelled</span>`
          : `<span class="pill k-bad">failed</span>`;
  const meta = [duration(a.startedAt, a.endedAt), a.costUsd !== null ? `$${a.costUsd.toFixed(2)}` : ""].filter(Boolean).join(" · ");
  const how = [a.model, a.effort && `reasoning ${a.effort}`].filter(Boolean).join(" · ");
  return `<div class="agent">
    <div class="agent-main"><b>${esc(runner)}</b>${how ? ` <span class="mut mono">${esc(how)}</span>` : ""} ${pill} <span class="mut">${meta}</span>
      <div class="agent-crits">${a.criteria.map((c) => `<span class="chip">${esc(critName(c))}</span>`).join("")}</div>
      ${a.error ? `<div class="agent-err">${esc(a.error)}</div>` : ""}</div>
    <div class="agent-acts">
      <button class="btn sm" data-act="log" data-agent="${a.id}">Log</button>
      ${live ? `<button class="btn sm" data-act="cancel" data-agent="${a.id}">Cancel</button>` : `<button class="btn sm" data-act="rerun" data-agent="${a.id}">Run again</button>`}
    </div>
  </div>`;
}

let openItems: Map<string, boolean> | null = null;
let toggleWatched = false;

export async function renderEvaluation(app: HTMLElement, pid: string, id: number): Promise<() => void> {
  const st = { lens: store.get("lens", "all") as Lens, items: new Map<string, boolean>(), minor: false };
  const picker = newPicker();
  let [project, view] = await Promise.all([api.project(pid), api.evaluation(pid, id)]);
  document.title = `#${id} ${view.evaluation.head} · LoopReview`;

  const draw = () => {
    const e = view.evaluation;
    const draft = evalStatus(e) === "draft";
    const asked = lensCriteria(e, "all");
    if (st.lens !== "all" && !asked.includes(st.lens)) st.lens = "all";
    const lens = st.lens;
    const mview: ManifestView = { notes: contextNotes(e), lens, open: st.items, fileUrl: (name: string) => `/api/projects/${pid}/evals/${id}/files/${encodeURIComponent(name)}` };
    const intro = `<section class="card head">
        ${e.intent ? `<div class="intent"><span class="mut">Task</span><div>${esc(e.intent).replace(/\n/g, "<br>")}</div></div>` : ""}
        ${verificationHTML(e.manifest ?? null, mview, draft || asked.includes("intent"))}
        ${
          view.earlier.length
            ? `<div class="earlier mut">Earlier evaluations of this branch${draft ? ", which its agents will read" : ", read by these agents"}: ${view.earlier
                .map((x) => `<a href="#/p/${pid}/e/${x.id}">#${x.id}</a> <span class="mono">${esc(x.headSha.slice(0, 7))}</span>`)
                .join(" · ")}</div>`
            : ""
        }
        ${e.agents.length ? `<div class="agents">${e.agents.map(agentRow).join("")}</div>` : ""}
      </section>`;
    const owner = e.manifest ? manifestHTML(e.manifest, mview) : "";

    let body: string;
    if (draft) {
      body = `${intro}${owner}
        <section class="card stack choose" data-slot="picker">
          <h2>Choose the agents</h2>
          ${pickerHTML(picker)}
          <div class="hrow"><span class="sp"></span><button class="btn pri" data-act="start"${problems(picker).length ? " disabled" : ""}>Start the evaluation</button></div>
        </section>`;
    } else {
      const scores = overall(e);
      const all = findings(e);
      const found = all.filter((f) => lens === "all" || f.criterion === lens);
      const partFile = new Map(view.files.flatMap((f) => f.parts.map((p) => [p.id, f] as const)));
      const weak = (c: string) => scoreFiles(view, c as Lens).flatMap((f) => f.parts).filter((p) => p.score !== null && p.score < GOOD_SCORE).length;
      const busy = (c: string) => e.agents.some((a) => a.criteria.includes(c as never) && (a.status === "running" || a.status === "queued"));
      const tiles = CRITERIA.filter((c) => asked.includes(c.id))
        .map((c) => {
          const s = scores[c.id] ?? null;
          const summary = e.agents.flatMap((a) => a.result?.summary.filter((x) => x.criterion === c.id) ?? []);
          const w = weak(c.id);
          return `<button class="tile${lens === c.id ? " on" : ""}" data-act="lens" data-lens="${c.id}" style="${scoreVar(s)}" aria-pressed="${lens === c.id}">
            <div class="tile-h">${badge(s, "lg")}<div><b>${esc(c.name)}</b><div class="mut q">${esc(c.question)}</div></div></div>
            <div class="tile-s">${
              summary.length ? summary.map((x) => esc(x.summary)).join("<br>") : busy(c.id) ? `<span class="mut"><span class="spin"></span> Agent at work…</span>` : `<span class="mut">No score.</span>`
            }</div>
            ${s !== null ? `<div class="tile-f mut">${w ? `${plural(w, "part")} below ${GOOD_SCORE}` : "No weak part"}</div>` : ""}
          </button>`;
        })
        .join("");
      const shown = st.minor ? found : found.filter((f) => f.score < GOOD_SCORE);
      const place = (f: FindingRef) => {
        const file = f.part ? partFile.get(f.part) : null;
        if (!file) return `<span class="mut">whole change</span>`;
        return `<a href="#/p/${pid}/e/${id}/code/${f.part}" class="place mono">${esc(file.path)}${f.lineStart ? `:${f.lineStart}` : ""}</a>`;
      };
      body = `${intro}
        <section class="tiles">${tiles}</section>
        <section class="card">
          <div class="hrow"><h2>Findings</h2><span class="mut">${lens === "all" ? "" : esc(critName(lens))}</span><span class="sp"></span>
            ${lens !== "all" ? `<button class="btn sm ghost" data-act="lens" data-lens="all">All criteria</button>` : ""}
            ${found.length > shown.length || st.minor ? `<button class="btn sm" data-act="minor">${st.minor ? "Hide minor ones" : `Show ${plural(found.length - shown.length, "minor one")}`}</button>` : ""}</div>
          ${
            shown.length
              ? `<div class="findings">${shown.map((f) => findingBox(f, place(f))).join("")}</div>`
              : `<p class="mut">${evalStatus(e) === "running" && !found.length ? "The agents are still at work." : `Nothing below ${GOOD_SCORE}/${MAX_SCORE}.`}</p>`
          }
        </section>
        ${owner}`;
    }

    const y = window.scrollY;
    app.innerHTML = `${pageHead(project, view, "summary")}
    <main class="page wide">${body}</main>
    <dialog class="logdlg"><div class="hrow"><b data-slot="log-title"></b><span class="sp"></span><button class="btn sm" data-act="close-log">Close</button></div><pre data-slot="log"></pre></dialog>`;
    window.scrollTo(0, y);
    const slot = app.querySelector<HTMLElement>("[data-slot='picker']");
    if (slot) bindPicker(slot, picker, () => (slot.querySelector<HTMLButtonElement>("[data-act='start']")!.disabled = problems(picker).length > 0));
  };

  const reload = async () => {
    try {
      view = await api.evaluation(pid, id);
      // Do not throw away the agents being chosen, nor an open log.
      if (document.querySelector("dialog.logdlg[open]") || (evalStatus(view.evaluation) === "draft" && app.querySelector("[data-slot='picker']"))) return;
      draw();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  app.onclick = async (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    const agent = b.dataset.agent ?? "";
    if (act === "lens") {
      st.lens = b.dataset.lens as Lens;
      store.set("lens", st.lens);
      draw();
    } else if (act === "minor") {
      st.minor = !st.minor;
      draw();
    } else if (act === "start") {
      if (problems(picker).length) return;
      (b as HTMLButtonElement).disabled = true;
      try {
        await api.start(pid, id, pickerAgents(picker));
        view = await api.evaluation(pid, id);
        draw();
        window.scrollTo(0, 0);
      } catch (e) {
        toast((e as Error).message, true);
        (b as HTMLButtonElement).disabled = false;
      }
    } else if (act === "rerun" || act === "cancel") {
      try {
        await (act === "rerun" ? api.rerun(pid, id, agent) : api.cancel(pid, id, agent));
        await reload();
      } catch (e) {
        toast((e as Error).message, true);
      }
    } else if (act === "log") {
      const dlg = app.querySelector<HTMLDialogElement>("dialog.logdlg")!;
      app.querySelector("[data-slot='log-title']")!.textContent = `Log of agent ${agent}`;
      const pre = app.querySelector("[data-slot='log']")!;
      pre.textContent = (await api.log(pid, id, agent).catch((e) => e.message)) || "(empty)";
      dlg.showModal();
      pre.scrollTop = pre.scrollHeight;
    } else if (act === "close-log") {
      app.querySelector<HTMLDialogElement>("dialog.logdlg")?.close();
      draw();
    }
  };
  openItems = st.items;
  if (!toggleWatched) {
    toggleWatched = true;
    // Remember the manifest items opened or closed by hand, so a redraw keeps them.
    app.addEventListener(
      "toggle",
      (ev) => {
        const d = ev.target as HTMLElement;
        if (d instanceof HTMLDetailsElement && d.dataset.item) openItems?.set(d.dataset.item, d.open);
      },
      true,
    );
  }

  draw();
  window.scrollTo(0, 0);
  return () => void reload();
}
