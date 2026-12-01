import { CRITERIA } from "../src/core/model.ts";
import { api, type ProjectInfo } from "./api.ts";
import { renderCode } from "./code.ts";
import { renderEvaluation } from "./evaluation.ts";
import { renderNewForm } from "./form.ts";
import { ago, badge, esc, plural, toast, topbar } from "./util.ts";

const app = document.getElementById("app")!;

export type Route =
  | { page: "home" }
  | { page: "project"; pid: string }
  | { page: "new"; pid: string }
  | { page: "eval"; pid: string; id: number }
  | { page: "code"; pid: string; id: number; part: string | null };

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (parts[0] === "p" && parts[1]) {
    if (parts[2] === "new") return { page: "new", pid: parts[1] };
    if (parts[2] === "e" && /^\d+$/.test(parts[3] ?? "")) {
      if (parts[4] === "code") return { page: "code", pid: parts[1], id: Number(parts[3]), part: parts[5] ?? null };
      return { page: "eval", pid: parts[1], id: Number(parts[3]) };
    }
    return { page: "project", pid: parts[1] };
  }
  return { page: "home" };
}

let refresh: (() => void) | null = null;
let projectOfPage: string | null = null;

async function home() {
  projectOfPage = null;
  const projects = await api.projects();
  app.innerHTML = `${topbar([])}
  <main class="page">
    <div class="phead"><h1>Projects</h1></div>
    ${
      projects.length
        ? `<div class="list">${projects.map(projectRow).join("")}</div>`
        : `<div class="empty"><h3>No project yet</h3>Add a git repository, or run <code>lr serve</code> in one.</div>`
    }
    <form class="card addp" data-form="add-project">
      <label class="field"><span>Add a project</span><input name="path" placeholder="Path of a git repository, e.g. ~/code/my-app" autocomplete="off"></label>
      <button class="btn pri">Add</button>
    </form>
  </main>`;
  refresh = home;
}

const projectRow = (p: ProjectInfo) => `<a class="row" href="#/p/${p.id}">
  <div class="row-main"><b>${esc(p.name)}</b>${p.worktree ? ` <span class="tag" title="${esc(p.worktree)}">worktree</span>` : ""}<div class="mut path">${esc(p.path)}</div></div>
  <div class="row-side mut">${p.missing ? `<span class="pill k-bad">folder missing</span>` : `${plural(p.evaluations, "evaluation")}${p.running ? ` · <span class="pill k-run">${p.running} running</span>` : ""}`}</div>
</a>`;

async function project(pid: string) {
  projectOfPage = pid;
  const [p, list] = await Promise.all([api.project(pid), api.evaluations(pid)]);
  document.title = `${p.name} · LoopReview`;
  app.innerHTML = `${topbar([`<a href="#/p/${pid}">${esc(p.name)}</a>`])}
  <main class="page">
    <div class="phead"><h1>${esc(p.name)}</h1><span class="sp"></span><a class="btn pri" href="#/p/${pid}/new">New evaluation</a></div>
    ${
      list.length
        ? `<div class="list">${list
            .map(
              (e) => `<a class="row" href="#/p/${pid}/e/${e.id}">
          <div class="row-main"><b>#${e.id}</b> <span class="br">${esc(e.head)}</span> <span class="mut">→</span> <span class="br">${esc(e.base)}</span>
            ${e.intent ? `<div class="mut clamp1">${esc(e.intent)}</div>` : ""}</div>
          <div class="row-side">${
            e.status === "running"
              ? `<span class="pill k-run">running</span>`
              : e.status === "failed"
                ? `<span class="pill k-bad">failed</span>`
                : e.status === "draft"
                  ? `<span class="pill k-warn">waiting for its agents</span>`
                  : ""
          }<span class="minis">${CRITERIA.filter((c) => e.scores[c.id] !== undefined)
            .map((c) => `<span class="mini" title="${esc(c.name)}">${esc(c.name)} ${badge(e.scores[c.id]!, "s")}</span>`)
            .join("")}</span><span class="mut">${ago(e.createdAt)}</span>
            <button class="btn sm ghost" data-act="delete-eval" data-id="${e.id}" ${e.status === "running" ? "disabled" : ""} title="Delete evaluation #${e.id}" aria-label="Delete evaluation #${e.id}">✕</button></div>
        </a>`,
            )
            .join("")}</div>`
        : `<div class="empty"><h3>No evaluation yet</h3>Choose a branch and what to check: agents score each part of its code.<br><br><a class="btn pri" href="#/p/${pid}/new">New evaluation</a></div>`
    }
    <div class="foot"><span class="mut path">${esc(p.path)}</span><span class="sp"></span><button class="btn sm" data-act="remove-project">Remove from the list</button></div>
  </main>`;
  refresh = () => project(pid);
}

async function route() {
  refresh = null;
  app.onclick = app.onchange = null;
  const r = parseRoute(location.hash);
  document.title = "LoopReview";
  try {
    if (r.page === "home") await home();
    else if (r.page === "project") await project(r.pid);
    else if (r.page === "new") {
      projectOfPage = null;
      await renderNewForm(app, r.pid);
    } else if (r.page === "code") {
      projectOfPage = r.pid;
      refresh = await renderCode(app, r.pid, r.id, r.part);
    } else {
      projectOfPage = r.pid;
      refresh = await renderEvaluation(app, r.pid, r.id);
    }
    if (r.page !== "eval" && r.page !== "code") window.scrollTo(0, 0);
  } catch (e) {
    app.innerHTML = `${topbar([])}<main class="page"><div class="empty"><h3>Could not load this page</h3>${esc((e as Error).message)}<br><br><a class="btn" href="#/">Back to the projects</a></div></main>`;
  }
}

app.addEventListener("submit", async (ev) => {
  const form = ev.target as HTMLFormElement;
  if (form.dataset.form !== "add-project") return;
  ev.preventDefault();
  const path = (form.elements.namedItem("path") as HTMLInputElement).value;
  try {
    const { project } = await api.addProject(path);
    location.hash = `#/p/${project.id}`;
  } catch (e) {
    toast((e as Error).message, true);
  }
});

app.addEventListener("click", async (ev) => {
  const del = (ev.target as HTMLElement).closest<HTMLElement>("[data-act='delete-eval']");
  if (del) {
    // The button sits in the row's link: it must not open the evaluation.
    ev.preventDefault();
    ev.stopPropagation();
    const r = parseRoute(location.hash);
    if (r.page !== "project" || !confirm(`Delete evaluation #${del.dataset.id}? Its results and logs are removed.`)) return;
    await api.remove(r.pid, Number(del.dataset.id)).catch((e) => toast(e.message, true));
    void project(r.pid);
    return;
  }
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-act='remove-project']");
  if (!el) return;
  const r = parseRoute(location.hash);
  if (r.page !== "project" || !confirm("Remove this project from the list? Its evaluations stay in its git folder.")) return;
  await api.removeProject(r.pid).catch((e) => toast(e.message, true));
  location.hash = "#/";
});

window.addEventListener("hashchange", route);
void route();

let pendingRefresh = false;
const events = new EventSource("/api/events");
events.addEventListener("change", (ev) => {
  const { project: pid } = JSON.parse((ev as MessageEvent).data) as { project: string };
  const r = parseRoute(location.hash);
  if (!refresh || (r.page !== "home" && pid !== projectOfPage)) return;
  if (pendingRefresh) return;
  pendingRefresh = true;
  setTimeout(() => {
    pendingRefresh = false;
    refresh?.();
  }, 300);
});
