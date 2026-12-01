import { CRITERIA, RUNNERS, criterion, type Agent, type DiffLine, type EvalFile, type EvaluationView, type Part } from "../src/core/model.ts";
import { partRange } from "../src/core/parts.ts";
import {
  GOOD_SCORE,
  MAX_SCORE,
  evalStatus,
  findingCovers,
  findings,
  lensCriteria,
  lineScore,
  overall,
  contextNotes,
  partNotes,
  partScore,
  type FindingRef,
  type Lens,
  type Note,
} from "../src/core/scores.ts";
import { api } from "./api.ts";
import { manifestHTML, verificationHTML } from "./manifest.ts";
import { ago, badge, duration, esc, hl, plural, scoreVar, toast, topbar } from "./util.ts";

/** At or above it, a part is folded when "Fold good parts" is on. */
export const FOLD_SCORE = 9;

const store = {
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

const critName = (id: string) => criterion(id)?.name ?? id;

interface Scored {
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
  return `<div class="agent">
    <div class="agent-main"><b>${esc(runner)}</b>${a.model ? ` <span class="mut mono">${esc(a.model)}</span>` : ""} ${pill} <span class="mut">${meta}</span>
      <div class="agent-crits">${a.criteria.map((c) => `<span class="chip">${esc(critName(c))}</span>`).join("")}</div>
      ${a.error ? `<div class="agent-err">${esc(a.error)}</div>` : ""}</div>
    <div class="agent-acts">
      <button class="btn sm" data-act="log" data-agent="${a.id}">Log</button>
      ${live ? `<button class="btn sm" data-act="cancel" data-agent="${a.id}">Cancel</button>` : `<button class="btn sm" data-act="rerun" data-agent="${a.id}">Run again</button>`}
    </div>
  </div>`;
}

function line(l: DiffLine, path: string, score: number | null): string {
  const cls = l.t === "+" ? "add" : l.t === "-" ? "del" : "ctx";
  const tint = l.t === " " ? "" : ` style="${scoreVar(score)}"`;
  return `<div class="ln ${cls}${l.t !== " " && score !== null ? " scored" : ""}"${tint}><span class="no">${l.o ?? ""}</span><span class="no">${l.n ?? ""}</span><span class="sg">${l.t === " " ? "" : l.t}</span><span class="tx">${hl(l.text, path, null) || " "}</span></div>`;
}

function findingBox(f: FindingRef, withPlace = "", open = false): string {
  const lines = f.lineStart ? `line${f.lineEnd && f.lineEnd !== f.lineStart ? `s ${f.lineStart}–${f.lineEnd}` : ` ${f.lineStart}`}` : "";
  const head = `${badge(f.score, "s")}<span class="chip">${esc(critName(f.criterion))}</span><b>${esc(f.title)}</b>${withPlace}${lines && !withPlace ? `<span class="mut">${lines}</span>` : ""}`;
  if (!f.detail) return `<div class="finding" style="${scoreVar(f.score)}"><div class="finding-h">${head}</div></div>`;
  return `<details class="finding" style="${scoreVar(f.score)}"${open ? " open" : ""}><summary class="finding-h">${head}</summary><div class="finding-d">${esc(f.detail)}</div></details>`;
}

let openItems: Map<string, boolean> | null = null;
let toggleWatched = false;

export async function renderEvaluation(app: HTMLElement, pid: string, id: number): Promise<() => void> {
  const st = {
    lens: store.get("lens", "all") as Lens,
    fold: store.get("fold", "1") === "1",
    open: new Set<string>(),
    items: new Map<string, boolean>(),
    minor: false,
  };
  let [project, view] = await Promise.all([api.project(pid), api.evaluation(pid, id)]);
  document.title = `#${id} ${view.evaluation.head} · LoopReview`;

  const draw = () => {
    const e = view.evaluation;
    const asked = lensCriteria(e, "all");
    if (st.lens !== "all" && !asked.includes(st.lens)) st.lens = "all";
    const lens = st.lens;
    const scores = overall(e);
    const all = findings(e);
    const found = all.filter((f) => lens === "all" || f.criterion === lens);
    const files = scoreFiles(view, lens);
    const partFile = new Map(view.files.flatMap((f, i) => f.parts.map((p) => [p.id, { file: f, index: i, part: p }] as const)));
    const status = evalStatus(e);
    const adds = view.files.reduce((n, f) => n + f.additions, 0);
    const dels = view.files.reduce((n, f) => n + f.deletions, 0);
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
      const where = f.part ? partFile.get(f.part) : null;
      if (!where) return `<span class="mut">whole change</span>`;
      const ln = f.lineStart ? `:${f.lineStart}` : "";
      return `<a href="#" class="place mono" data-act="goto" data-part="${f.part}">${esc(where.file.path)}${ln}</a>`;
    };
    const findingsCard = `<section class="card">
      <div class="hrow"><h2>Findings</h2><span class="mut">${lens === "all" ? "" : esc(critName(lens))}</span><span class="sp"></span>
        ${found.length > shown.length || st.minor ? `<button class="btn sm" data-act="minor">${st.minor ? "Hide minor ones" : `Show ${plural(found.length - shown.length, "minor one")}`}</button>` : ""}</div>
      ${
        shown.length
          ? `<div class="findings">${shown.map((f) => findingBox(f, place(f))).join("")}</div>`
          : `<p class="mut">${status === "running" && !found.length ? "The agents are still at work." : `Nothing below ${GOOD_SCORE}/${MAX_SCORE}.`}</p>`
      }
    </section>`;

    const lensBar = `<div class="lens" role="group" aria-label="Color the code by">
      <button class="seg${lens === "all" ? " on" : ""}" data-act="lens" data-lens="all">All criteria</button>
      ${CRITERIA.filter((c) => asked.includes(c.id))
        .map((c) => `<button class="seg${lens === c.id ? " on" : ""}" data-act="lens" data-lens="${c.id}">${esc(c.name)}</button>`)
        .join("")}
    </div>`;

    const nav = files
      .map(
        (f) => `<a href="#" class="nav-f" data-act="goto-file" data-file="${f.index}">${f.file.skipped ? `<span class="sc s skip">·</span>` : badge(f.score, "s")}<span class="nav-p" title="${esc(f.file.path)}">${esc(f.file.path)}</span></a>`,
      )
      .join("");

    const fileCards = files
      .map((f) => {
        const head = `<div class="file-h"><span class="file-badge">${f.file.skipped ? "" : badge(f.score)}</span><b class="mono path">${esc(f.file.path)}</b>
          ${f.file.status !== "modified" ? `<span class="tag">${f.file.status}</span>` : ""}<span class="sp"></span><span class="dstat"><span class="plus">+${f.file.additions}</span> <span class="minus">−${f.file.deletions}</span></span></div>`;
        if (f.file.skipped) return `<div class="file" id="file-${f.index}">${head}<div class="skipped mut">${f.file.skipped === "binary" ? "Binary file" : f.file.skipped === "deleted" ? `Deleted file, ${f.file.deletions} lines` : "Generated file"}: not scored.</div></div>`;
        const parts = f.parts
          .map(({ part, score, notes }) => {
            const r = partRange(part);
            const where = `${r.side === "new" ? "lines" : "removed lines"} ${r.start}–${r.end}`;
            const pFindings = all.filter((x) => x.part === part.id && (lens === "all" || x.criterion === lens));
            if (st.fold && score !== null && score >= FOLD_SCORE && !st.open.has(part.id) && !pFindings.some((x) => x.score < FOLD_SCORE))
              return `<button class="part folded" id="part-${part.id}" data-act="unfold" data-part="${part.id}" style="${scoreVar(score)}">${badge(score, "s")}<span class="mono">${esc(where)}</span><span class="mut">${plural(part.lines.length, "line")} · show</span></button>`;
            const lensNotes = notes.filter((n) => lens === "all" || n.criterion === lens);
            const chips = lensCriteria(e, lens)
              .map((c) => {
                const s = partScore(notes, c);
                return `<span class="chip sc-chip" style="${scoreVar(s)}">${esc(critName(c))} <b>${s ?? "–"}</b></span>`;
              })
              .join("");
            const placed = new Set<FindingRef>();
            const rows = part.lines
              .map((l) => {
                const html = line(l, part.path, lineScore(score, part, l, all, lens));
                const end = pFindings.filter((x) => !placed.has(x) && x.lineStart !== null && findingCovers({ ...x, lineStart: x.lineEnd ?? x.lineStart }, part, l));
                end.forEach((x) => placed.add(x));
                return html + end.map((x) => `<div class="inline-f">${findingBox(x)}</div>`).join("");
              })
              .join("");
            const rest = pFindings.filter((x) => !placed.has(x));
            const noteList = lensNotes.filter((n) => n.note && n.score < MAX_SCORE).sort((a, b) => a.score - b.score);
            return `<div class="part" id="part-${part.id}" style="${scoreVar(score)}">
              <div class="part-h">${badge(score, "s")}<span class="mono">${esc(where)}</span>${chips}
                ${st.open.has(part.id) ? `<span class="sp"></span><button class="btn sm ghost" data-act="fold" data-part="${part.id}">Fold</button>` : ""}</div>
              <div class="code"><div class="rows">${rows}</div></div>
              ${rest.length ? `<div class="part-f">${rest.map((x) => findingBox(x)).join("")}</div>` : ""}
              ${noteList.length ? `<div class="notes">${noteList.map((n) => `<div class="note">${badge(n.score, "s")}<span class="chip">${esc(critName(n.criterion))}</span>${esc(n.note)}</div>`).join("")}</div>` : ""}
            </div>`;
          })
          .join("");
        return `<div class="file" id="file-${f.index}">${head}${parts}</div>`;
      })
      .join("");

    const mview = { notes: contextNotes(e), lens, open: st.items, fileUrl: (name: string) => `/api/projects/${pid}/evals/${id}/files/${encodeURIComponent(name)}` };
    const y = window.scrollY;
    app.innerHTML = `${topbar([`<a href="#/p/${pid}">${esc(project.name)}</a>`, `Evaluation #${id}`])}
    <main class="page wide">
      <section class="card head">
        <div class="hrow wrap"><h1><span class="br">${esc(e.head)}</span> <span class="mut">→</span> <span class="br">${esc(e.base)}</span></h1><span class="sp"></span>
          <span class="mut">${plural(view.commits.length, "commit")} · ${plural(view.files.length, "file")} · <span class="plus">+${adds}</span> <span class="minus">−${dels}</span> · ${esc(e.createdBy)}, ${ago(e.createdAt)}</span>
          <button class="btn sm ghost" data-act="delete" ${status === "running" ? "disabled" : ""}>Delete</button></div>
        ${e.intent ? `<div class="intent"><span class="mut">Task</span><div>${esc(e.intent).replace(/\n/g, "<br>")}</div></div>` : ""}
        ${verificationHTML(e.manifest ?? null, mview, asked.includes("intent"))}
        ${
          view.earlier.length
            ? `<div class="earlier mut">Earlier evaluations of this branch, read by these agents: ${view.earlier
                .map((x) => `<a href="#/p/${pid}/e/${x.id}">#${x.id}</a> <span class="mono">${esc(x.headSha.slice(0, 7))}</span>`)
                .join(" · ")}</div>`
            : ""
        }
        <div class="agents">${e.agents.map(agentRow).join("")}</div>
      </section>
      <section class="tiles">${tiles}</section>
      ${findingsCard}
      ${e.manifest ? manifestHTML(e.manifest, mview) : ""}
      <section class="codesec">
        <div class="toolbar">${lensBar}<span class="sp"></span>
          <label class="check"><input type="checkbox" data-act="fold-good" ${st.fold ? "checked" : ""}> Fold parts scored ${FOLD_SCORE}+</label>
          <span class="legend" aria-hidden="true"><span>0</span><span class="grad"></span><span>${MAX_SCORE}</span></span></div>
        <div class="codegrid">
          <details class="nav" open><summary>${plural(view.files.length, "file")}</summary><div class="nav-l">${nav}</div></details>
          <div class="files">${fileCards || `<div class="empty">No change.</div>`}</div>
        </div>
      </section>
    </main>
    <dialog class="logdlg"><div class="hrow"><b data-slot="log-title"></b><span class="sp"></span><button class="btn sm" data-act="close-log">Close</button></div><pre data-slot="log"></pre></dialog>`;
    window.scrollTo(0, y);
  };

  const reload = async () => {
    try {
      view = await api.evaluation(pid, id);
      if (!document.querySelector("dialog.logdlg[open]")) draw();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const goto = (el: Element | null) => {
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1400);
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
    } else if (act === "unfold" || act === "fold") {
      if (act === "unfold") st.open.add(b.dataset.part!);
      else st.open.delete(b.dataset.part!);
      draw();
    } else if (act === "goto") {
      ev.preventDefault();
      st.open.add(b.dataset.part!);
      draw();
      goto(document.getElementById(`part-${b.dataset.part}`));
    } else if (act === "goto-file") {
      ev.preventDefault();
      goto(document.getElementById(`file-${b.dataset.file}`));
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
    } else if (act === "delete") {
      if (!confirm(`Delete evaluation #${id}?`)) return;
      await api.remove(pid, id).catch((e) => toast(e.message, true));
      location.hash = `#/p/${pid}`;
    }
  };
  openItems = st.items;
  if (!toggleWatched) {
    toggleWatched = true;
    // Remember the manifest items opened or closed by hand, so a redraw keeps them.
    app.addEventListener("toggle", (ev) => {
      const d = ev.target as HTMLElement;
      if (d instanceof HTMLDetailsElement && d.dataset.item) openItems?.set(d.dataset.item, d.open);
    }, true);
  }
  app.onchange = (ev) => {
    const t = ev.target as HTMLInputElement;
    if (t.dataset.act === "fold-good") {
      st.fold = t.checked;
      store.set("fold", st.fold ? "1" : "0");
      draw();
    }
  };

  draw();
  window.scrollTo(0, 0);
  return () => void reload();
}
