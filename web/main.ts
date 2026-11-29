import type { ReviewSummary } from "../src/core/model.ts";
import { CLIENT_ID, projectApi, projectsApi, type BranchList, type DirListing, type ProjectInfo, type UpdateStatus } from "./api.ts";
import { mountReview } from "./review.ts";
import { canonicalHash, parseReviewHash } from "./route.ts";
import { DEFAULT_MAX_ROUNDS, roundsUsed, shownReady, toVerifyText } from "../src/core/approval.ts";
import { toast, who } from "./ui.ts";
import { dismissedVersion, dismissVersion, updateBannerHTML } from "./update.ts";
import { ago, esc, plural, projectLabel, worktreeTag } from "./util.ts";

const root = document.getElementById("app")!;
let current: { pid: string; id: number; view: ReturnType<typeof mountReview> } | null = null;
let page: { kind: "home" } | { kind: "project"; pid: string } | null = null;
let cleanup: (() => void) | null = null;
let projects: ProjectInfo[] = [];
let update: UpdateStatus | null = null;

function navigate(hash: string) {
  if (location.hash !== hash) location.hash = hash;
}

async function loadProjects() {
  projects = await projectsApi.list();
  return projects;
}

async function route() {
  const h = location.hash || "#/";
  const renamed = canonicalHash(h);
  if (renamed) return location.replace(renamed);
  const r = parseReviewHash(h);
  if (r) {
    const { pid, id, tab } = r;
    if (current?.pid === pid && current.id === id) {
      current.view.setRoute(tab, r);
      return;
    }
    teardown();
    if (!projects.some((p) => p.id === pid)) await loadProjects().catch(() => []);
    const project = projects.find((p) => p.id === pid);
    current = { pid, id, view: mountReview(root, { pid, projectName: project ? projectLabel(project, projects) : "project", worktree: project?.worktree ?? null, api: projectApi(pid) }, id, tab, navigate, r) };
    document.title = `#${id} · ${project ? projectLabel(project, projects) : ""} · LoopReview`;
    return;
  }
  teardown();
  const p = /^#\/p\/([0-9a-f]+)$/.exec(h);
  if (p) return renderProject(p[1]!);
  const legacy = /^#\/r\/(\d+)/.exec(h);
  if (legacy) {
    const list = await loadProjects().catch(() => []);
    if (list.length === 1) return navigate(`#/p/${list[0]!.id}/r/${legacy[1]}`);
  }
  return renderHome();
}

function teardown() {
  current?.view.destroy();
  current = null;
  cleanup?.();
  cleanup = null;
  page = null;
}

function bind(handler: (b: HTMLElement, e: MouseEvent) => void) {
  const onClick = (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-l]");
    if (b && root.contains(b)) handler(b, e);
  };
  root.addEventListener("click", onClick);
  cleanup = () => root.removeEventListener("click", onClick);
}

async function renderHome() {
  page = { kind: "home" };
  document.title = "LoopReview";
  let list: ProjectInfo[];
  try {
    list = await loadProjects();
  } catch (e) {
    if (page?.kind !== "home") return;
    root.innerHTML = `<div class="page"><div class="empty"><h3>Server unreachable</h3>${esc((e as Error).message)}</div></div>`;
    return;
  }
  if (page?.kind !== "home") return;
  const sorted = [...list].sort((a, b) => b.needsHuman - a.needsHuman || b.open - a.open || a.name.localeCompare(b.name));
  root.innerHTML = `<div class="page">
    <div class="phead"><span class="logo" aria-hidden="true"></span><h1>Projects</h1><span class="sp"></span>
      <button class="btn pri" data-l="add">Add a project</button></div>
    ${updateSlot()}
    ${
      sorted.length
        ? `<div class="pgrid">${sorted.map(projectCard).join("")}</div>`
        : `<div class="rlist"><div class="empty"><h3>No projects</h3>Add a git repository to review its branches.<p><button class="btn pri" data-l="add">Add a project</button></p></div></div>`
    }
    <div class="hint-box">A repository is also added on its own when you run <span class="mono">lr serve</span> in it or an agent creates a review there (<span class="mono">lr publish</span>).
      Removing a project does not delete its reviews: they stay in its <span class="mono">.git</span> folder.</div>
  </div>`;
  if (cleanup) cleanup();
  bind(async (b, e) => {
    if (b.dataset.l === "add") return openAddProject();
    if (b.dataset.l === "remove") {
      e.preventDefault();
      e.stopPropagation();
      const p = projects.find((x) => x.id === b.dataset.pid);
      if (!p || !confirm(`Remove "${projectLabel(p, projects)}" from the list?\nIts reviews stay in the repository.`)) return;
      try {
        await projectsApi.remove(p.id);
        toast(`${projectLabel(p, projects)} removed`);
        void renderHome();
      } catch (err) {
        toast((err as Error).message, true);
      }
    }
  });
}

function projectCard(p: ProjectInfo) {
  const stats = p.missing
    ? '<span class="minus">Folder not found</span>'
    : [
        `<span>${plural(p.open, "open review")}</span>`,
        p.needsHuman ? `<span class="pill k-warn">${plural(p.needsHuman, "decision needed", "decisions needed")}</span>` : "",
        p.ready ? `<span class="pill k-ok">${p.ready} ready for PR</span>` : "",
      ].join("");
  return `<a class="pcard${p.missing ? " missing" : ""}" href="${p.missing ? "#/" : `#/p/${p.id}`}">
    <div class="pc1"><span class="pname">${esc(p.name)}</span>${worktreeTag(p.worktree)}${p.branch ? `<span class="br">${esc(p.branch)}</span>` : ""}
      <span class="sp"></span><button class="x" data-l="remove" data-pid="${p.id}" title="Remove from the list" aria-label="Remove ${esc(projectLabel(p, projects))}">✕</button></div>
    <div class="ppath mono" title="${esc(p.path)}">${esc(p.path)}</div>
    <div class="pstats">${stats}</div></a>`;
}

async function openAddProject() {
  const layer = document.createElement("div");
  layer.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-label="Add a project" style="width:min(56.6667rem,100%)">
    <div class="mh"><h3>Add a project</h3><button class="x" data-x aria-label="Close">✕</button></div>
    <form id="addf" style="margin-top:1rem">
      <label class="field">Git repository folder
        <div class="pathrow"><input name="path" id="ppath" autocomplete="off" spellcheck="false" placeholder="C:\\path\\to\\my-project or ~/code/project">
        <button class="btn pri" type="submit" id="padd">Add</button></div></label>
      <div class="pstate" id="pstate"></div>
      <div class="browser" id="browser"><div class="pempty">Loading…</div></div>
    </form></div></div>`;
  document.body.appendChild(layer);
  const input = layer.querySelector<HTMLInputElement>("#ppath")!;
  const browser = layer.querySelector<HTMLElement>("#browser")!;
  const state = layer.querySelector<HTMLElement>("#pstate")!;
  let listing: DirListing | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    layer.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  document.addEventListener("keydown", onKey);

  const show = async (path?: string, fill = true) => {
    try {
      listing = await projectsApi.browse(path);
    } catch (e) {
      state.innerHTML = `<span class="minus">${esc((e as Error).message)}</span>`;
      return;
    }
    if (fill) input.value = listing.path;
    const known = new Set(projects.map((p) => p.path.toLowerCase()));
    state.innerHTML = listing.repo
      ? known.has(listing.path.toLowerCase())
        ? '<span class="pill k-info">already in the list</span>'
        : '<span class="pill k-ok">git repository</span> <span class="mut">Ready to add.</span>'
      : '<span class="mut">Pick a folder that contains a git repository (marked <span class="pill k-ok">git</span>).</span>';
    browser.innerHTML = `<div class="broots">${listing.parent ? `<button type="button" class="btn sm" data-go="${esc(listing.parent)}">↑ Parent folder</button>` : ""}
        ${listing.roots.map((r) => `<button type="button" class="btn sm" data-go="${esc(r)}">${esc(r)}</button>`).join("")}</div>
      <div class="blist">${
        listing.dirs.length
          ? listing.dirs
              .map(
                (d) => `<button type="button" class="bdir${d.repo ? " repo" : ""}" data-go="${esc(d.path)}" title="${esc(d.path)}">
              <span class="bicon">${d.repo ? "◆" : "▸"}</span><span class="bname">${esc(d.name)}</span>${d.repo ? '<span class="pill k-ok">git</span>' : ""}</button>`,
              )
              .join("")
          : '<div class="pempty">No subfolders.</div>'
      }${
        listing.hidden
          ? `<div class="pempty">${plural(listing.hidden, "other folder not shown", "other folders not shown")} (git repositories are listed first): type the path to go there.</div>`
          : ""
      }</div>`;
  };

  layer.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-x]") || t.classList.contains("overlay")) return close();
    const go = t.closest<HTMLElement>("[data-go]");
    if (go) void show(go.dataset.go);
  });
  layer.addEventListener("dblclick", (e) => {
    const go = (e.target as HTMLElement).closest<HTMLElement>(".bdir.repo");
    if (go) void add(go.dataset.go!);
  });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (input.value.trim()) void show(input.value, false);
    }, 300);
  });
  const add = async (path: string) => {
    try {
      const { project, existing } = await projectsApi.add(path);
      close();
      await loadProjects();
      toast(existing ? `${project.name} is already in the list` : `${project.name} added`);
      navigate(`#/p/${project.id}`);
    } catch (err) {
      state.innerHTML = `<span class="minus">${esc((err as Error).message)}</span>`;
    }
  };
  layer.querySelector<HTMLFormElement>("#addf")!.addEventListener("submit", (e) => {
    e.preventDefault();
    void add(input.value);
  });
  input.focus();
  await show();
}

let showClosed = false;

async function renderProject(pid: string) {
  page = { kind: "project", pid };
  const A = projectApi(pid);
  let info: { project: ProjectInfo };
  let list: ReviewSummary[];
  try {
    [info, list] = await Promise.all([A.me(), A.list(), loadProjects()]).then(([m, l]) => [m, l] as const);
  } catch (e) {
    if (page?.kind !== "project" || page.pid !== pid) return;
    root.innerHTML = `<div class="page"><div class="phead"><a class="logo" href="#/" title="Projects" aria-label="Projects"></a><a class="crumb" href="#/">Projects</a></div>
      <div class="rlist"><div class="empty"><h3>Project unavailable</h3>${esc((e as Error).message)}<p><a href="#/">Back to projects</a></p></div></div></div>`;
    return;
  }
  if (page?.kind !== "project" || page.pid !== pid) return;
  const p = info.project;
  document.title = `${projectLabel(p, projects)} · LoopReview`;
  const shown = list.filter((s) => showClosed || s.state === "open");
  const closed = list.filter((s) => s.state !== "open").length;
  root.innerHTML = `<div class="page">
    <div class="phead"><a class="logo" href="#/" title="Projects" aria-label="Projects"></a><a class="crumb" href="#/">Projects</a><span class="mut">/</span>
      <select class="pswitch" id="pswitch" aria-label="Switch project">${projects.map((x) => `<option value="${x.id}"${x.id === pid ? " selected" : ""}>${esc(projectLabel(x, projects))}</option>`).join("")}</select>${worktreeTag(p.worktree)}
      <span class="sp"></span>${closed ? `<button class="btn" data-l="closed">${showClosed ? "Hide" : "Show"} closed (${closed})</button>` : ""}
      <button class="btn" data-l="sync" title="Fetches the reviews shared through git, then shares yours (lr sync)">Sync</button>
      <button class="btn pri" data-l="new">New review</button></div>
    <div class="ppath mono" style="margin:-0.6667rem 0 1.1667rem">${esc(p.path)}</div>
    ${updateSlot()}
    ${
      shown.length
        ? `<div class="rlist">${shown.map((s) => itemHTML(pid, s)).join("")}</div>`
        : `<div class="rlist"><div class="empty"><h3>No ${showClosed ? "" : "open "}reviews</h3>Compare two branches before opening the real pull request.<p><button class="btn pri" data-l="new">New review</button></p></div></div>`
    }
    <div class="hint-box">Agents work from the repository: <span class="mono">cd ${esc(p.path)}</span>, then the owner creates the review with
      <span class="mono">lr publish</span> and launches its reviewers (<span class="mono">lr start-reviewing</span>). How-to: the skills installed by <span class="mono">lr install-skills</span>.</div>
  </div>`;
  root.querySelector<HTMLSelectElement>("#pswitch")!.addEventListener("change", (e) => navigate(`#/p/${(e.target as HTMLSelectElement).value}`));
  bind((b) => {
    if (b.dataset.l === "new") void openNew(pid);
    if (b.dataset.l === "sync") void syncProject(pid, b as HTMLButtonElement);
    if (b.dataset.l === "closed") {
      showClosed = !showClosed;
      void renderProject(pid);
    }
  });
}

async function syncProject(pid: string, btn: HTMLButtonElement) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = "Syncing…";
  try {
    const r = await projectApi(pid).sync();
    const msg = r.remote
      ? `${r.remote}: ${plural(r.imported, "review imported", "reviews imported")}, ${r.updated} updated, ${r.pushed} pushed`
      : `No origin remote: ${plural(r.saved, "snapshot saved", "snapshots saved")} locally`;
    toast(r.errors.length ? `${msg} · ${plural(r.errors.length, "error")}: ${r.errors[0]!.message}` : msg, r.errors.length > 0);
    if (page?.kind === "project" && page.pid === pid) void renderProject(pid);
  } catch (e) {
    toast((e as Error).message, true);
    btn.disabled = false;
    btn.textContent = label;
  }
}

function itemHTML(pid: string, s: ReviewSummary) {
  const todo = s.counts.open + s.counts.fixed + s.counts.disputed;
  const badges = [
    s.state === "closed" ? '<span class="pill">closed</span>' : "",
    s.branchMissing
      ? `<span class="pill k-warn" title="${esc(`Branch ${s.head} no longer exists here: open the review (History tab) to attach it to a local branch.`)}">branch not found</span>`
      : "",
    s.needsHuman ? `<span class="pill k-warn" title="${esc(s.needsHuman)}">human decision needed</span>` : "",
    s.state === "open" && !shownReady(s) && s.toVerify > 0 ? `<span class="pill k-warn" title="Fixed threads nobody verified yet: the review is not ready">${toVerifyText(s.toVerify)}</span>` : "",
    s.pr ? `<span class="pill k-ok" title="${esc(s.pr.url)}">PR created</span>` : shownReady(s) ? '<span class="pill k-ok">ready for PR</span>' : "",
    !shownReady(s) && s.approvedBy.length ? '<span class="pill k-info">approved</span>' : "",
  ].join("");
  return `<a class="ritem" href="#/p/${pid}/r/${s.id}">
    <div class="t"><span>${esc(s.title)}</span><span class="mut" style="font-weight:400">#${s.id}</span>${badges}</div>
    <div class="m"><span class="br">${esc(s.base)}</span>←<span class="br">${esc(s.head)}</span>${who(s.author, true)}
      <span title="Rounds used by the reviewer closest to the limit">rounds ${roundsUsed(s.reviewers)}/${s.maxRounds}</span><span>${plural(todo, "thread to handle", "threads to handle")}</span>${s.blocking ? `<span class="minus">${s.blocking} blocking</span>` : ""}</div>
    <div class="r"><span>${ago(s.updatedAt)}</span>${s.lastActivity ? `<span>${esc(s.lastActivity)}</span>` : ""}</div></a>`;
}

async function openNew(pid: string) {
  const A = projectApi(pid);
  let b: BranchList;
  try {
    b = await A.branches();
  } catch (e) {
    return toast((e as Error).message, true);
  }
  const names = b.branches.map((x) => x.name);
  if (names.length < 2) return toast("You need at least two branches to open a review.", true);
  const base = b.defaultBase ?? names[0] ?? "";
  const head = b.current && b.current !== base ? b.current : (names.find((n) => n !== base) ?? "");
  const opts = (sel: string) => names.map((n) => `<option${n === sel ? " selected" : ""}>${esc(n)}</option>`).join("");
  const layer = document.createElement("div");
  layer.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-label="New review">
    <div class="mh"><h3>New review</h3><button class="x" data-x aria-label="Close">✕</button></div>
    <form id="newf">
      <div class="row2"><label class="field">Branch to review<select name="head">${opts(head)}</select></label>
        <label class="field">Base<select name="base">${opts(base)}</select></label></div>
      <div class="row2"><label class="field">Branch written by<select name="who"><option value="agent" selected>An agent</option><option value="me">Me</option></select></label>
        <label class="field" data-agent>Agent name<input name="agent" placeholder="codex, claude…" autocomplete="off"></label></div>
      <p class="fnote" data-agent>The same name as its <code>--as</code>: the agent is the owner, you are the reviewer and can approve.</p>
      <label class="field">Title<input name="title" placeholder="Default: the first commit of the branch"></label>
      <label class="field">Description<textarea name="description" placeholder="Context, attention points…"></textarea></label>
      <label class="field" style="max-width:18.3333rem">Maximum rounds per reviewer<input name="maxRounds" type="number" min="1" value="${DEFAULT_MAX_ROUNDS}"></label>
      <div class="mf"><span class="sp"></span><button type="button" class="btn" data-x>Cancel</button><button class="btn pri" type="submit">Create review</button></div>
    </form></div></div>`;
  document.body.appendChild(layer);
  const close = () => {
    layer.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  document.addEventListener("keydown", onKey);
  layer.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-x]") || t.classList.contains("overlay")) close();
  });
  const form = layer.querySelector<HTMLFormElement>("#newf")!;
  const whoSel = form.querySelector<HTMLSelectElement>('select[name="who"]')!;
  const syncWho = () => form.querySelectorAll<HTMLElement>("[data-agent]").forEach((el) => (el.hidden = whoSel.value !== "agent"));
  whoSel.addEventListener("change", syncWho);
  syncWho();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const agent = String(fd.get("agent") ?? "").trim();
    if (fd.get("who") === "agent" && !agent) return toast("Enter the name of the agent that wrote the branch.", true);
    try {
      const r = await A.create({
        head: String(fd.get("head")),
        base: String(fd.get("base")),
        title: String(fd.get("title") ?? ""),
        description: String(fd.get("description") ?? ""),
        maxRounds: Number(fd.get("maxRounds")) || DEFAULT_MAX_ROUNDS,
        ...(fd.get("who") === "agent" ? { author: { name: agent, agent: true } } : {}),
      });
      close();
      if (r.existing) toast(`A review is already open for these branches (#${r.id}).`);
      navigate(`#/p/${pid}/r/${r.id}`);
    } catch (err) {
      toast((err as Error).message, true);
    }
  });
  layer.querySelector<HTMLSelectElement>("select")?.focus();
}

function updateSlot() {
  return `<div id="upd">${updateBannerHTML(update, dismissedVersion())}</div>`;
}

async function loadUpdate() {
  try {
    update = await projectsApi.update();
  } catch {
    return;
  }
  const slot = document.getElementById("upd");
  if (slot) slot.innerHTML = updateBannerHTML(update, dismissedVersion());
}

document.addEventListener("click", (e) => {
  const x = (e.target as HTMLElement).closest<HTMLElement>("[data-upd-x]");
  if (!x) return;
  dismissVersion(x.dataset.updX!);
  document.getElementById("upd")?.replaceChildren();
});

function connect() {
  const es = new EventSource("/api/events");
  es.addEventListener("update", () => void loadUpdate());
  es.addEventListener("change", (ev) => {
    const { project, id, origin } = JSON.parse((ev as MessageEvent).data) as { project: string | null; id: number | null; origin?: string | null };
    if (origin === CLIENT_ID) return;
    if (document.querySelector("body > div > .overlay")) return;
    if (current) {
      if (project === current.pid && (id === null || id === current.id)) current.view.onRemoteChange();
    } else if (page?.kind === "home") void renderHome();
    else if (page?.kind === "project" && (project === null || project === page.pid)) void renderProject(page.pid);
  });
}

window.addEventListener("hashchange", () => void route());
void route();
void loadUpdate();
connect();
