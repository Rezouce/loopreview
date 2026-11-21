import type { ReviewSummary } from "../src/core/model.ts";
import { CLIENT_ID, projectApi, projectsApi, type BranchList, type DirListing, type ProjectInfo, type UpdateStatus } from "./api.ts";
import { mountReview } from "./review.ts";
import { parseReviewHash } from "./route.ts";
import { shownReady } from "./status.ts";
import { toast, who } from "./ui.ts";
import { dismissedVersion, dismissVersion, updateBannerHTML } from "./update.ts";
import { ago, esc, plural } from "./util.ts";

const root = document.getElementById("app")!;
let current: { pid: string; id: number; view: ReturnType<typeof mountReview> } | null = null;
/** Page affichée hors revue : accueil ou projet. Sert à rafraîchir en direct. */
let page: { kind: "home" } | { kind: "project"; pid: string } | null = null;
let cleanup: (() => void) | null = null;
let projects: ProjectInfo[] = [];
/** Dernière vérification des mises à jour de lr serve (bandeau de la liste des projets). */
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
  const r = parseReviewHash(h);
  if (r) {
    const { pid, id, tab } = r;
    if (current?.pid === pid && current.id === id) {
      current.view.setTab(tab);
      return;
    }
    teardown();
    if (!projects.some((p) => p.id === pid)) await loadProjects().catch(() => []);
    const project = projects.find((p) => p.id === pid);
    current = { pid, id, view: mountReview(root, { pid, projectName: project?.name ?? "projet", api: projectApi(pid) }, id, tab, navigate) };
    document.title = `#${id} · ${project?.name ?? ""} · LoopReview`;
    return;
  }
  teardown();
  const p = /^#\/p\/([0-9a-f]+)$/.exec(h);
  if (p) return renderProject(p[1]!);
  // Anciennes adresses (#/r/1) : une seule revue possible si un seul projet.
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

/* ---------- accueil : les projets ---------- */

async function renderHome() {
  page = { kind: "home" };
  document.title = "LoopReview";
  let list: ProjectInfo[];
  try {
    list = await loadProjects();
  } catch (e) {
    if (page?.kind !== "home") return;
    root.innerHTML = `<div class="page"><div class="empty"><h3>Serveur injoignable</h3>${esc((e as Error).message)}</div></div>`;
    return;
  }
  if (page?.kind !== "home") return;
  const sorted = [...list].sort((a, b) => b.needsHuman - a.needsHuman || b.open - a.open || a.name.localeCompare(b.name));
  root.innerHTML = `<div class="page">
    <div class="phead"><span class="logo" aria-hidden="true"></span><h1>Projets</h1><span class="sp"></span>
      <button class="btn pri" data-l="add">Ajouter un projet</button></div>
    ${updateSlot()}
    ${
      sorted.length
        ? `<div class="pgrid">${sorted.map(projectCard).join("")}</div>`
        : `<div class="rlist"><div class="empty"><h3>Aucun projet</h3>Ajoutez un dépôt git pour relire ses branches.<p><button class="btn pri" data-l="add">Ajouter un projet</button></p></div></div>`
    }
    <div class="hint-box">Un dépôt s'ajoute aussi tout seul quand on lance <span class="mono">lr serve</span> ou qu'un agent y crée une revue (<span class="mono">lr publish</span>).
      Retirer un projet ne supprime pas ses revues : elles restent dans son dossier <span class="mono">.git</span>.</div>
  </div>`;
  if (cleanup) cleanup();
  bind(async (b, e) => {
    if (b.dataset.l === "add") return openAddProject();
    if (b.dataset.l === "remove") {
      e.preventDefault();
      e.stopPropagation();
      const p = projects.find((x) => x.id === b.dataset.pid);
      if (!p || !confirm(`Retirer « ${p.name} » de la liste ?\nSes revues restent dans le dépôt.`)) return;
      try {
        await projectsApi.remove(p.id);
        toast(`${p.name} retiré`);
        void renderHome();
      } catch (err) {
        toast((err as Error).message, true);
      }
    }
  });
}

function projectCard(p: ProjectInfo) {
  const stats = p.missing
    ? '<span class="minus">Dossier introuvable</span>'
    : [
        `<span>${plural(p.open, "revue ouverte", "revues ouvertes")}</span>`,
        p.needsHuman ? `<span class="pill k-warn">${plural(p.needsHuman, "arbitrage")}</span>` : "",
        p.ready ? `<span class="pill k-ok">${plural(p.ready, "prête", "prêtes")} pour la PR</span>` : "",
      ].join("");
  return `<a class="pcard${p.missing ? " missing" : ""}" href="${p.missing ? "#/" : `#/p/${p.id}`}">
    <div class="pc1"><span class="pname">${esc(p.name)}</span>${p.branch ? `<span class="br">${esc(p.branch)}</span>` : ""}
      <span class="sp"></span><button class="x" data-l="remove" data-pid="${p.id}" title="Retirer de la liste" aria-label="Retirer ${esc(p.name)}">✕</button></div>
    <div class="ppath mono" title="${esc(p.path)}">${esc(p.path)}</div>
    <div class="pstats">${stats}</div></a>`;
}

/** Fenêtre d'ajout : chemin à taper ou dossier à choisir dans le navigateur. */
async function openAddProject() {
  const layer = document.createElement("div");
  layer.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-label="Ajouter un projet" style="width:min(680px,100%)">
    <div class="mh"><h3>Ajouter un projet</h3><button class="x" data-x aria-label="Fermer">✕</button></div>
    <form id="addf" style="margin-top:12px">
      <label class="field">Dossier du dépôt git
        <div class="pathrow"><input name="path" id="ppath" autocomplete="off" spellcheck="false" placeholder="C:\\chemin\\vers\\mon-projet ou ~/code/projet">
        <button class="btn pri" type="submit" id="padd">Ajouter</button></div></label>
      <div class="pstate" id="pstate"></div>
      <div class="browser" id="browser"><div class="pempty">Chargement…</div></div>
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
        ? '<span class="pill k-info">déjà dans la liste</span>'
        : '<span class="pill k-ok">dépôt git</span> <span class="mut">Prêt à être ajouté.</span>'
      : '<span class="mut">Choisissez un dossier qui contient un dépôt git (marqué <span class="pill k-ok">git</span>).</span>';
    browser.innerHTML = `<div class="broots">${listing.parent ? `<button type="button" class="btn sm" data-go="${esc(listing.parent)}">↑ Dossier parent</button>` : ""}
        ${listing.roots.map((r) => `<button type="button" class="btn sm" data-go="${esc(r)}">${esc(r)}</button>`).join("")}</div>
      <div class="blist">${
        listing.dirs.length
          ? listing.dirs
              .map(
                (d) => `<button type="button" class="bdir${d.repo ? " repo" : ""}" data-go="${esc(d.path)}" title="${esc(d.path)}">
              <span class="bicon">${d.repo ? "◆" : "▸"}</span><span class="bname">${esc(d.name)}</span>${d.repo ? '<span class="pill k-ok">git</span>' : ""}</button>`,
              )
              .join("")
          : '<div class="pempty">Aucun sous-dossier.</div>'
      }${
        listing.hidden
          ? `<div class="pempty">${plural(listing.hidden, "autre dossier non affiché", "autres dossiers non affichés")} (les dépôts git sont listés en premier) : tapez le chemin pour y aller.</div>`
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
      toast(existing ? `${project.name} est déjà dans la liste` : `${project.name} ajouté`);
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

/* ---------- un projet : ses revues ---------- */

let showClosed = false;

async function renderProject(pid: string) {
  page = { kind: "project", pid };
  const A = projectApi(pid);
  let info: { project: ProjectInfo };
  let list: ReviewSummary[];
  try {
    [info, list] = await Promise.all([A.me(), A.list(), loadProjects()]).then(([m, l]) => [m, l] as const);
  } catch (e) {
    // Un chargement en retard ne doit pas écraser la page affichée entre-temps.
    if (page?.kind !== "project" || page.pid !== pid) return;
    root.innerHTML = `<div class="page"><div class="phead"><a class="logo" href="#/" title="Projets" aria-label="Projets"></a><a class="crumb" href="#/">Projets</a></div>
      <div class="rlist"><div class="empty"><h3>Projet indisponible</h3>${esc((e as Error).message)}<p><a href="#/">Retour aux projets</a></p></div></div></div>`;
    return;
  }
  if (page?.kind !== "project" || page.pid !== pid) return;
  const p = info.project;
  document.title = `${p.name} · LoopReview`;
  const shown = list.filter((s) => showClosed || s.state === "open");
  const closed = list.filter((s) => s.state !== "open").length;
  root.innerHTML = `<div class="page">
    <div class="phead"><a class="logo" href="#/" title="Projets" aria-label="Projets"></a><a class="crumb" href="#/">Projets</a><span class="mut">/</span>
      <select class="pswitch" id="pswitch" aria-label="Changer de projet">${projects.map((x) => `<option value="${x.id}"${x.id === pid ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      <span class="sp"></span>${closed ? `<button class="btn" data-l="closed">${showClosed ? "Masquer" : "Afficher"} les fermées (${closed})</button>` : ""}
      <button class="btn" data-l="sync" title="Récupère les revues partagées par git, puis partage les vôtres (lr sync)">Synchroniser</button>
      <button class="btn pri" data-l="new">Nouvelle revue</button></div>
    <div class="ppath mono" style="margin:-8px 0 14px">${esc(p.path)}</div>
    ${updateSlot()}
    ${
      shown.length
        ? `<div class="rlist">${shown.map((s) => itemHTML(pid, s)).join("")}</div>`
        : `<div class="rlist"><div class="empty"><h3>Aucune revue ${showClosed ? "" : "ouverte"}</h3>Comparez deux branches avant d'ouvrir la vraie pull request.<p><button class="btn pri" data-l="new">Nouvelle revue</button></p></div></div>`
    }
    <div class="hint-box">Les agents travaillent depuis le dépôt : <span class="mono">cd ${esc(p.path)}</span> puis l'owner crée la revue avec
      <span class="mono">lr publish</span> et lance ses reviewers (<span class="mono">lr start-reviewing</span>). Mode d'emploi : les skills installés par <span class="mono">lr install-skills</span>.</div>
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

/** Bouton « Synchroniser » : pull puis push de toutes les revues, résultat dans un toast. */
async function syncProject(pid: string, btn: HTMLButtonElement) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = "Synchronisation…";
  try {
    const r = await projectApi(pid).sync();
    const msg = r.remote
      ? `${r.remote} : ${plural(r.imported, "revue importée", "revues importées")}, ${plural(r.updated, "mise à jour", "mises à jour")}, ${plural(r.pushed, "poussée", "poussées")}`
      : `Aucun remote origin : ${plural(r.saved, "snapshot enregistré", "snapshots enregistrés")} localement`;
    toast(r.errors.length ? `${msg} · ${plural(r.errors.length, "erreur")} : ${r.errors[0]!.message}` : msg, r.errors.length > 0);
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
    s.state === "closed" ? '<span class="pill">fermée</span>' : "",
    s.branchMissing
      ? `<span class="pill k-warn" title="${esc(`La branche ${s.head} n'existe plus ici : ouvrez la revue (onglet Activité) pour la rattacher à une branche locale.`)}">branche introuvable</span>`
      : "",
    s.needsHuman ? `<span class="pill k-warn" title="${esc(s.needsHuman)}">arbitrage nécessaire</span>` : "",
    shownReady(s) ? '<span class="pill k-ok">prête pour la PR</span>' : "",
    !shownReady(s) && s.approvedBy.length ? '<span class="pill k-info">approuvée</span>' : "",
  ].join("");
  return `<a class="ritem" href="#/p/${pid}/r/${s.id}">
    <div class="t"><span>${esc(s.title)}</span><span class="mut" style="font-weight:400">#${s.id}</span>${badges}</div>
    <div class="m"><span class="br">${esc(s.base)}</span>←<span class="br">${esc(s.head)}</span>${who(s.author, true)}
      <span>round ${s.round}/${s.maxRounds}</span><span>${plural(todo, "fil à traiter", "fils à traiter")}</span>${s.blocking ? `<span class="minus">${plural(s.blocking, "bloquant")}</span>` : ""}</div>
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
  if (names.length < 2) return toast("Il faut au moins deux branches pour ouvrir une revue.", true);
  const base = b.defaultBase ?? names[0] ?? "";
  const head = b.current && b.current !== base ? b.current : (names.find((n) => n !== base) ?? "");
  const opts = (sel: string) => names.map((n) => `<option${n === sel ? " selected" : ""}>${esc(n)}</option>`).join("");
  const layer = document.createElement("div");
  layer.innerHTML = `<div class="overlay"><div class="modal" role="dialog" aria-label="Nouvelle revue">
    <div class="mh"><h3>Nouvelle revue</h3><button class="x" data-x aria-label="Fermer">✕</button></div>
    <form id="newf">
      <div class="row2"><label class="field">Branche à relire<select name="head">${opts(head)}</select></label>
        <label class="field">Base<select name="base">${opts(base)}</select></label></div>
      <div class="row2"><label class="field">Branche écrite par<select name="who"><option value="agent" selected>Un agent</option><option value="me">Moi</option></select></label>
        <label class="field" data-agent>Nom de l'agent<input name="agent" placeholder="codex, claude…" autocomplete="off"></label></div>
      <p class="fnote" data-agent>Le même nom que son <code>--as</code> : l'agent est l'auteur, vous êtes le relecteur et pouvez approuver.</p>
      <label class="field">Titre<input name="title" placeholder="Par défaut : le premier commit de la branche"></label>
      <label class="field">Description<textarea name="description" placeholder="Contexte, points d'attention…"></textarea></label>
      <label class="field" style="max-width:220px">Rounds maximum entre agents<input name="maxRounds" type="number" min="1" value="5"></label>
      <div class="mf"><span class="sp"></span><button type="button" class="btn" data-x>Annuler</button><button class="btn pri" type="submit">Créer la revue</button></div>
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
    if (fd.get("who") === "agent" && !agent) return toast("Indiquez le nom de l'agent qui a écrit la branche.", true);
    try {
      const r = await A.create({
        head: String(fd.get("head")),
        base: String(fd.get("base")),
        title: String(fd.get("title") ?? ""),
        description: String(fd.get("description") ?? ""),
        maxRounds: Number(fd.get("maxRounds")) || 5,
        ...(fd.get("who") === "agent" ? { author: { name: agent, agent: true } } : {}),
      });
      close();
      if (r.existing) toast(`Une revue est déjà ouverte pour ces branches (#${r.id}).`);
      navigate(`#/p/${pid}/r/${r.id}`);
    } catch (err) {
      toast((err as Error).message, true);
    }
  });
  layer.querySelector<HTMLSelectElement>("select")?.focus();
}

/* ---------- nouvelle version de LoopReview ---------- */

function updateSlot() {
  return `<div id="upd">${updateBannerHTML(update, dismissedVersion())}</div>`;
}

/** Relit l'état des mises à jour ; une erreur laisse le bandeau tel quel. */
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

/* ---------- mises à jour en direct ---------- */

function connect() {
  const es = new EventSource("/api/events");
  es.addEventListener("update", () => void loadUpdate());
  es.addEventListener("change", (ev) => {
    const { project, id, origin } = JSON.parse((ev as MessageEvent).data) as { project: string | null; id: number | null; origin?: string | null };
    // Écriture de cet onglet : il a déjà mis sa vue à jour, recharger toute la revue ne ferait que ralentir.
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
