import type { CommentAction, DiffLine, FileView, Kind, ReviewView, Round, ThreadView, Verdict } from "../src/core/model.ts";
import type { ProjectApi } from "./api.ts";
import {
  ACTION_TEXT, avatar, ICON_C, KIND_LABEL, KIND_ORDER, STATUS_CLASS, STATUS_LABEL, toast, VERDICT_CLASS, VERDICT_LABEL, who,
} from "./ui.ts";
import { ago, esc, hl, md, plural, wdiff } from "./util.ts";

type Row = DiffLine & { fresh: boolean };
interface Gap {
  id: number;
  newFrom: number;
  newTo: number;
  oldFrom: number;
}
type Item = { row: number } | { gap: Gap };

interface FileState {
  idx: number;
  f: FileView;
  rows: Row[];
  items: Item[];
  pair: Map<number, number>;
  wcache: Map<number, [number, number] | null>;
  full: string[] | null;
  expanded: Set<number>;
  anchors: Map<number, ThreadView[]>;
  outside: ThreadView[];
}

interface Composer {
  f: number;
  a: number;
  b: number;
  kind: Kind;
  text: string;
  sugg: string | null;
  quote: string;
  editId?: number;
  /** Position du fil modifié (la sélection ne sert qu'à la création). */
  pos?: { side: "new" | "old"; start: number; end: number };
  error?: string;
}

export type Tab = "files" | "activity";

const LARGE = 800;
const fullCache = new Map<string, string[]>();

export function mountReview(
  root: HTMLElement,
  ctx: { pid: string; projectName: string; api: ProjectApi },
  id: number,
  initialTab: Tab,
  navigate: (hash: string) => void,
) {
  const api = ctx.api;
  const base = `#/p/${ctx.pid}`;
  const S = {
    tab: initialTab,
    data: null as ReviewView | null,
    files: [] as FileState[],
    view: "unified" as "unified" | "split",
    wrap: true,
    since: false,
    filter: "",
    collapsed: new Set<string>(),
    known: new Set<string>(),
    sel: null as { f: number; a: number; b: number } | null,
    anchor: null as { f: number; i: number } | null,
    cur: null as { f: number; i: number } | null,
    drag: null as { f: number; a: number } | null,
    composer: null as Composer | null,
    reply: null as { tid: number; action?: CommentAction; text: string; error?: string } | null,
    pending: null as { f: number; a: number; b: number; quote: string } | null,
    lastKind: "fix" as Kind,
    panel: false,
    panelTab: "all" as "all" | "mine" | "todo",
    modal: null as null | "send" | "help" | "edit",
    verdict: "comment" as Verdict,
    general: "",
    curFile: 0,
    wide: false,
    stale: false,
    busy: false,
    feedback: new Map<number, string>(),
    openRounds: new Set<number>(),
    shown: new Set<number>(),
  };

  root.innerHTML = `<div class="app" id="rv">
    <div class="top" id="top"></div>
    <div id="body" style="flex:1;min-height:0;display:flex;flex-direction:column"></div>
    <div class="status" id="status"></div>
    <div id="layer"></div>
    <div class="fbar" id="fbar" hidden>
      <button data-act="fb" data-kind="fix">${ICON_C} Commenter <kbd>c</kbd></button>
      <button data-act="fb" data-kind="suggest" data-sugg="1">± Proposer du code <kbd>s</kbd></button>
      <button data-act="fb" data-kind="question">? Question</button>
    </div>
    <div id="refresh"></div>
  </div>`;
  const app = root.querySelector<HTMLElement>("#rv")!;
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.querySelector<T>(sel);
  const fbar = $("#fbar")!;
  let diffEl: HTMLElement | null = null;

  /* ---------- données ---------- */

  const me = () => S.data!.me;
  const isAuthor = () => !!S.data && S.data.review.author.name === S.data.me.name;
  const threads = () => S.data?.threads ?? [];
  const isMineDraft = (t: ThreadView) => t.draft && t.author.name === me().name;
  const hasMyDraft = (t: ThreadView) => isMineDraft(t) || t.comments.some((c) => c.draft && c.author.name === me().name);
  const openCount = () => threads().filter((t) => !t.draft && t.status !== "resolved").length;

  async function load(first = false) {
    const keepScroll = diffEl?.scrollTop ?? 0;
    try {
      S.data = await api.view(id);
    } catch (e) {
      $("#body")!.innerHTML = `<div class="empty"><h3>Revue introuvable</h3>${esc((e as Error).message)}<p><a href="${base}">Retour à la liste</a></p></div>`;
      $("#top")!.innerHTML = "";
      return;
    }
    S.stale = false;
    const prev = new Map(S.files.map((fs) => [fs.f.path, fs]));
    S.files = S.data.files.map((f, idx) => {
      const old = prev.get(f.path);
      const same = old && old.f.newBlob === f.newBlob && old.f.oldBlob === f.oldBlob;
      if (!S.known.has(f.path)) {
        S.known.add(f.path);
        if (f.viewed || f.generated || f.additions + f.deletions > LARGE) S.collapsed.add(f.path);
      }
      const fs: FileState = {
        idx,
        f,
        rows: [],
        items: [],
        pair: new Map(),
        wcache: new Map(),
        full: same ? old!.full : (fullCache.get(`${f.path}@${f.newBlob}`) ?? null),
        expanded: same ? old!.expanded : new Set(),
        anchors: new Map(),
        outside: [],
      };
      build(fs);
      return fs;
    });
    if (S.since && !S.data.since) S.since = false;
    if (first) {
      layout();
      S.panel = S.wide;
      S.view = app.clientWidth >= 1300 ? "split" : "unified";
      const first = S.files.find((fs) => !S.collapsed.has(fs.f.path));
      const i = first?.rows.findIndex((r) => r.t !== " ") ?? -1;
      if (first && i >= 0) S.cur = S.anchor = { f: first.idx, i };
    } else if (S.cur && !S.files[S.cur.f]?.rows[S.cur.i]) {
      S.cur = S.anchor = null;
      S.sel = null;
    }
    render();
    if (diffEl) diffEl.scrollTop = keepScroll;
    autoExpand();
  }

  function build(fs: FileState) {
    const f = fs.f;
    const rows: Row[] = [];
    const items: Item[] = [];
    const fresh = new Set(f.fresh);
    const push = (r: Row) => {
      items.push({ row: rows.length });
      rows.push(r);
    };
    const withGaps = f.status === "modified" || f.status === "renamed";
    let pn = 0;
    let po = 0;
    const gap = (gid: number, newFrom: number, newTo: number, oldFrom: number) => {
      if (!withGaps || newTo < newFrom) return;
      if (fs.expanded.has(gid) && fs.full) {
        for (let k = 0; k <= newTo - newFrom; k++) {
          push({ t: " ", o: oldFrom + k, n: newFrom + k, text: fs.full[newFrom + k - 1] ?? "", fresh: fresh.has(newFrom + k) });
        }
      } else items.push({ gap: { id: gid, newFrom, newTo, oldFrom } });
    };
    f.hunks.forEach((h, hi) => {
      const firstNew = h.newCount === 0 ? h.newStart + 1 : h.newStart;
      gap(hi, pn + 1, firstNew - 1, po + 1);
      for (const l of h.lines) push({ ...l, fresh: l.n !== null && fresh.has(l.n) });
      pn = h.newCount === 0 ? h.newStart : h.newStart + h.newCount - 1;
      po = h.oldCount === 0 ? h.oldStart : h.oldStart + h.oldCount - 1;
    });
    if (f.hunks.length) gap(f.hunks.length, pn + 1, f.lineCount, po + 1);
    const pair = new Map<number, number>();
    for (let k = 0; k < rows.length; ) {
      if (rows[k]!.t === "-") {
        let d = k;
        while (d < rows.length && rows[d]!.t === "-") d++;
        let a = d;
        while (a < rows.length && rows[a]!.t === "+") a++;
        for (let m = 0; m < Math.min(d - k, a - d); m++) {
          pair.set(k + m, d + m);
          pair.set(d + m, k + m);
        }
        k = Math.max(a, k + 1);
      } else k++;
    }
    fs.rows = rows;
    fs.items = items;
    fs.pair = pair;
    fs.wcache = new Map();
    placeThreads(fs);
  }

  function rowOf(fs: FileState, t: ThreadView): number {
    const line = t.pos.end;
    return t.pos.side === "new"
      ? fs.rows.findIndex((r) => r.n === line && r.t !== "-")
      : fs.rows.findIndex((r) => r.o === line && r.t !== "+");
  }

  function threadsOf(fs: FileState) {
    return threads().filter((t) => !t.pos.missing && t.pos.path === (t.side === "new" ? fs.f.path : fs.f.oldPath));
  }

  function placeThreads(fs: FileState) {
    fs.anchors = new Map();
    fs.outside = [];
    for (const t of threadsOf(fs)) {
      const i = rowOf(fs, t);
      if (i >= 0) {
        const list = fs.anchors.get(i) ?? [];
        list.push(t);
        fs.anchors.set(i, list);
      } else fs.outside.push(t);
    }
  }

  function gapOf(fs: FileState, t: ThreadView): Gap | null {
    for (const it of fs.items) {
      if (!("gap" in it)) continue;
      const g = it.gap;
      const from = t.pos.side === "new" ? g.newFrom : g.oldFrom;
      if (t.pos.end >= from && t.pos.end <= from + (g.newTo - g.newFrom)) return g;
    }
    return null;
  }

  /** Révision affichée à l'écran (la page ne se recharge pas pendant une saisie). */
  function shownRevision() {
    return S.data!.review.revisions.at(-1)!.n;
  }

  async function loadFull(fs: FileState) {
    if (fs.full) return;
    const key = `${fs.f.path}@${fs.f.newBlob}`;
    const cached = fullCache.get(key);
    fs.full = cached ?? (await api.file(id, fs.f.path, "new", shownRevision())).lines;
    fullCache.set(key, fs.full);
  }

  /** Déplie les zones de contexte qui contiennent un fil. */
  async function autoExpand() {
    let changed = false;
    for (const fs of S.files) {
      const gaps = fs.outside.map((t) => gapOf(fs, t)).filter((g): g is Gap => !!g);
      if (!gaps.length) continue;
      try {
        await loadFull(fs);
      } catch {
        continue;
      }
      for (const g of gaps) fs.expanded.add(g.id);
      build(fs);
      changed = true;
    }
    if (changed && S.tab === "files") {
      const top = diffEl?.scrollTop ?? 0;
      renderDiff();
      if (diffEl) diffEl.scrollTop = top;
    }
  }

  /* ---------- rendu ---------- */

  function layout() {
    const w = app.clientWidth;
    S.wide = w >= 1180;
    app.classList.toggle("narrow", w < 700);
  }

  function visibleFiles() {
    const q = S.filter.toLowerCase();
    return S.files.filter((fs) => (!S.since || fs.f.hasFresh) && (!q || fs.f.path.toLowerCase().includes(q)));
  }

  function render() {
    if (!S.data) return;
    renderTop();
    const body = $("#body")!;
    if (S.tab === "activity") {
      diffEl = null;
      body.innerHTML = `<div class="activity" id="activity"></div>`;
      renderActivity();
      $("#status")!.hidden = true;
    } else {
      body.innerHTML = `<div class="main" id="main">
        <aside class="tree"><input class="tfil" id="tfil" placeholder="Filtrer les fichiers…" value="${esc(S.filter)}"><div id="tree"></div>
          <div class="legend"><div><span class="nd"></span>modifié depuis votre revue</div><div><span class="mono" style="color:var(--brand-fg)">▏</span>ligne nouvelle depuis votre revue</div></div></aside>
        <div class="diff${S.wrap ? " wrap" : ""}" id="diff"></div>
        <aside class="panel" id="panel" hidden></aside></div>`;
      diffEl = $("#diff")!;
      diffEl.addEventListener("scroll", onScroll, { passive: true });
      $("#status")!.hidden = false;
      renderTree();
      renderDiff();
      renderPanel();
      renderStatus();
    }
    renderLayer();
    renderRefresh();
  }

  function renderTop() {
    const d = S.data!;
    const s = d.summary;
    const nv = d.files.filter((f) => f.viewed).length;
    const tot = d.files.length;
    const pills = [
      d.review.state === "closed" ? '<span class="pill">fermée</span>' : "",
      s.needsHuman ? `<span class="pill k-warn" title="${esc(s.needsHuman)}">arbitrage nécessaire</span>` : "",
      s.readyForPr ? '<span class="pill k-ok">prête pour la PR</span>' : "",
    ].join("");
    $("#top")!.innerHTML = `<div class="t1"><a class="logo" href="#/" title="Projets">L</a><a class="crumb" href="${base}" title="Revues du projet">${esc(ctx.projectName)}</a><span class="mut crumb-sep">/</span>
      <span class="ttl" title="${esc(d.review.title)}">${esc(d.review.title)} <span class="mut">#${d.review.id}</span></span>
      <span class="br">${esc(d.review.base)}</span><span class="mut arrow">←</span><span class="br">${esc(d.review.head)}</span>${pills}
      <span class="sp"></span>
      <button class="btn pri" data-act="open-send" ${d.review.state === "closed" ? "disabled" : ""}>${isAuthor() ? "Envoyer la réponse" : "Envoyer la revue"}${d.drafts ? ` <span class="cnt">${d.drafts}</span>` : ""}</button></div>
    <div class="t2">
      <div class="tabs"><button class="tab${S.tab === "files" ? " on" : ""}" data-act="tab" data-tab="files">Fichiers <span class="mut">${tot}</span></button>
        <button class="tab${S.tab === "activity" ? " on" : ""}" data-act="tab" data-tab="activity">Activité <span class="mut">round ${s.round}/${s.maxRounds}</span></button></div>
      ${
        S.tab === "files"
          ? `<button class="sw${S.since ? " on" : ""}" data-act="since" ${d.since ? "" : "disabled"} title="${d.since ? "N'afficher que ce qui a changé depuis votre dernière revue" : "Disponible après votre première revue, quand de nouveaux commits arrivent"}"><i></i>Depuis ma revue${d.since ? ` <span class="mut">· ${plural(d.since.commits, "commit")}</span>` : ""}</button>
      <span class="sp"></span>
      <div class="seg"><button data-act="view" data-v="unified" class="${S.view === "unified" ? "on" : ""}">Unifié</button><button data-act="view" data-v="split" class="${S.view === "split" ? "on" : ""}">Côte à côte</button></div>
      <button class="ib${S.wrap ? " on" : ""}" data-act="wrap" title="Retour à la ligne (w)">↵</button>
      <span class="prog">${nv}/${tot} vus<span class="bar"><i style="width:${tot ? (nv / tot) * 100 : 0}%"></i></span></span>
      <button class="ib${S.panel ? " on" : ""}" data-act="panel" title="Liste des commentaires">${ICON_C} ${openCount()}</button>
      <button class="ib" data-act="help" title="Raccourcis clavier (?)">?</button>`
          : `<span class="sp"></span><span class="mut" style="font-size:11.5px">révision ${s.revision} · ${plural(d.commits.length, "commit")}</span>`
      }
    </div>`;
  }

  function renderTree() {
    const tree = $("#tree");
    if (!tree) return;
    let h = "";
    let last: string | null = null;
    for (const fs of visibleFiles()) {
      const f = fs.f;
      const parts = f.path.split("/");
      const name = parts.pop()!;
      const dir = parts.join("/");
      if (dir !== last) {
        h += `<div class="tdir" title="${esc(dir || "racine")}">${esc(dir || "racine")}</div>`;
        last = dir;
      }
      const c = threadsOf(fs).filter((t) => t.status !== "resolved").length;
      const stCls = f.status === "added" ? " st-a" : f.status === "deleted" ? " st-d" : "";
      h += `<button class="tf${f.viewed ? " viewed" : ""}${S.curFile === fs.idx ? " on" : ""}" data-act="goto" data-f="${fs.idx}" title="${esc(f.path)}">
        <span class="ck">${f.viewed ? "✓" : ""}</span><span class="tn${stCls}">${esc(name)}</span>
        <span class="tm">${f.hasFresh ? '<span class="nd" title="Modifié depuis votre revue"></span>' : ""}${c ? `<span>${ICON_C}${c}</span>` : ""}</span></button>`;
    }
    tree.innerHTML = h || '<div class="pempty">Aucun fichier</div>';
  }

  function renderDiff() {
    if (!diffEl) return;
    diffEl.classList.toggle("wrap", S.wrap);
    let h = "";
    for (const fs of visibleFiles()) h += fileHTML(fs);
    if (!S.files.length) h = '<div class="empty"><h3>Aucune différence</h3>La branche relue ne change aucun fichier par rapport à la base.</div>';
    else if (!h) h = '<div class="empty">Aucun fichier ne correspond.</div>';
    const missing = threads().filter((t) => t.pos.missing);
    if (missing.length) {
      h += `<div class="outside"><div class="olabel">Fils sur des fichiers qui ne font plus partie du diff</div>${missing.map((t) => threadHTML(t)).join("")}</div>`;
    }
    diffEl.innerHTML = h;
  }

  function fileHTML(fs: FileState) {
    const f = fs.f;
    const col = S.collapsed.has(f.path);
    const c = threadsOf(fs).filter((t) => t.status !== "resolved").length;
    const parts = f.path.split("/");
    const name = parts.pop()!;
    const dir = parts.length ? parts.join("/") + "/" : "";
    const tags = [
      f.status === "added" ? '<span class="tagx">nouveau</span>' : "",
      f.status === "deleted" ? '<span class="tagx">supprimé</span>' : "",
      f.status === "renamed" ? `<span class="tagx" title="${esc(f.oldPath)}">renommé</span>` : "",
      f.generated ? '<span class="tagx">généré</span>' : "",
      f.hasFresh && f.status !== "added" ? '<span class="tagx fr" title="Modifié depuis votre dernière revue">màj</span>' : "",
    ].join("");
    let body = "";
    if (!col) {
      if (f.binary) body = '<div class="fnote">Fichier binaire.</div>';
      else if (!f.hunks.length) body = `<div class="fnote">${f.status === "renamed" ? `Renommé depuis ${esc(f.oldPath)}, sans modification.` : "Aucune ligne modifiée (changement de mode)."}</div>`;
      else {
        const outside = fs.outside.length
          ? `<div class="outside"><div class="olabel">Fils hors des lignes affichées</div>${fs.outside.map((t) => threadHTML(t)).join("")}</div>`
          : "";
        body = outside + (S.view === "split" ? splitBody(fs) : unifiedBody(fs));
      }
    }
    return `<section class="file${col ? " collapsed" : ""}${f.viewed ? " viewed" : ""}" id="file-${fs.idx}" data-file="${fs.idx}">
      <div class="fhead"><button class="chev" data-act="collapse" data-f="${fs.idx}" title="Replier (x)">${col ? "▸" : "▾"}</button>
        <span class="path" title="${esc(f.path)}"><span class="dir">${esc(dir)}</span>${esc(name)}</span>${tags}
        <span class="st"><span class="plus">+${f.additions}</span> <span class="minus">−${f.deletions}</span></span>
        ${c ? `<span class="cc">${ICON_C}${c}</span>` : ""}
        <button class="vw" data-act="viewed" data-f="${fs.idx}" title="Marquer comme vu (v)"><span class="box">${f.viewed ? "✓" : ""}</span>Vu</button></div>
      <div class="fbody">${body}</div></section>`;
  }

  const inSel = (f: number, i: number) => !!S.sel && S.sel.f === f && i >= S.sel.a && i <= S.sel.b;
  function rcls(fs: FileState, i: number) {
    const r = fs.rows[i]!;
    let s = "";
    if (inSel(fs.idx, i)) s += " sel";
    if (S.cur && S.cur.f === fs.idx && S.cur.i === i) s += " cur";
    if (r.fresh) s += " fresh";
    if (S.since && r.t !== " " && !r.fresh) s += " dim";
    return s;
  }
  const tk = (r: Row) => (r.t === "+" ? "add" : r.t === "-" ? "del" : "ctx");
  function wr(fs: FileState, i: number) {
    if (fs.wcache.has(i)) return fs.wcache.get(i)!;
    const p = fs.pair.get(i);
    let res: [number, number] | null = null;
    if (p !== undefined) {
      const r = fs.rows[i]!;
      const q = fs.rows[p]!;
      const d = r.t === "-" ? wdiff(r.text, q.text) : wdiff(q.text, r.text);
      if (d) res = r.t === "-" ? d[0] : d[1];
    }
    fs.wcache.set(i, res);
    return res;
  }
  function rowU(fs: FileState, i: number) {
    const r = fs.rows[i]!;
    return `<div class="row ${tk(r)}${rcls(fs, i)}" data-f="${fs.idx}" data-i="${i}"><div class="g">${r.o ?? ""}</div><div class="g">${r.n ?? ""}</div><div class="sg">${r.t === "+" ? "+" : r.t === "-" ? "−" : ""}</div><div class="code"><span class="addc" title="Commenter · glisser pour une plage">+</span>${hl(r.text, fs.f.path, wr(fs, i))}</div></div>`;
  }
  function side(fs: FileState, i: number | undefined, sd: "L" | "R") {
    if (i === undefined) return `<div class="side ${sd} blank"></div>`;
    const r = fs.rows[i]!;
    const num = sd === "L" ? r.o : r.n;
    return `<div class="side ${sd} ${tk(r)}${rcls(fs, i)}" data-f="${fs.idx}" data-i="${i}"><div class="g">${num ?? ""}</div><div class="code"><span class="addc">+</span>${hl(r.text, fs.f.path, wr(fs, i))}</div></div>`;
  }
  function gapHTML(fs: FileState, g: Gap) {
    const n = g.newTo - g.newFrom + 1;
    return `<div class="gap" data-act="expand" data-f="${fs.idx}" data-gap="${g.id}"><span>⇕</span>Afficher ${plural(n, "ligne")} ${n > 1 ? "inchangées" : "inchangée"}<span class="mut">· L${g.newFrom}–${g.newTo}</span></div>`;
  }
  function unifiedBody(fs: FileState) {
    let h = "";
    for (const it of fs.items) h += "gap" in it ? gapHTML(fs, it.gap) : rowU(fs, it.row) + after(fs, [it.row]);
    return h;
  }
  function splitBody(fs: FileState) {
    const its = fs.items;
    let h = "";
    for (let k = 0; k < its.length; ) {
      const it = its[k]!;
      if ("gap" in it) {
        h += gapHTML(fs, it.gap);
        k++;
        continue;
      }
      const r = fs.rows[it.row]!;
      if (r.t === "-") {
        const D: number[] = [];
        const A: number[] = [];
        const rowAt = (x: number) => {
          const y = its[x];
          return y && "row" in y ? y.row : -1;
        };
        while (k < its.length && rowAt(k) >= 0 && fs.rows[rowAt(k)]!.t === "-") D.push(rowAt(k++));
        while (k < its.length && rowAt(k) >= 0 && fs.rows[rowAt(k)]!.t === "+") A.push(rowAt(k++));
        for (let m = 0; m < Math.max(D.length, A.length); m++) {
          const L = D[m];
          const R = A[m];
          h += `<div class="srow">${side(fs, L, "L")}${side(fs, R, "R")}</div>` + after(fs, [L, R].filter((x): x is number => x !== undefined));
        }
      } else if (r.t === "+") {
        h += `<div class="srow">${side(fs, undefined, "L")}${side(fs, it.row, "R")}</div>` + after(fs, [it.row]);
        k++;
      } else {
        h += `<div class="srow">${side(fs, it.row, "L")}${side(fs, it.row, "R")}</div>` + after(fs, [it.row]);
        k++;
      }
    }
    return h;
  }
  function after(fs: FileState, idxs: number[]) {
    let h = "";
    const c = S.composer;
    for (const i of idxs) {
      for (const t of fs.anchors.get(i) ?? []) h += threadHTML(t);
      if (c && c.editId === undefined && c.f === fs.idx && c.b === i) h += composerHTML();
    }
    return h;
  }

  function lineLabel(t: { start: number; end: number; side: string }) {
    return (t.start === t.end ? `L${t.start}` : `L${t.start}–${t.end}`) + (t.side === "old" ? " (avant)" : "");
  }

  function suggHTML(t: ThreadView, code: string) {
    const old = t.snippet.map((s) => `<div class="l d">- ${esc(s.text)}</div>`).join("");
    const neu = code.split("\n").map((l) => `<div class="l a">+ ${esc(l)}</div>`).join("");
    return `<div class="sugg"><div class="sh">Modification proposée</div>${old}${neu}</div>`;
  }

  function threadHTML(t: ThreadView): string {
    if (S.composer?.editId === t.id) return composerHTML();
    const first = t.comments[0];
    const mine = isMineDraft(t);
    if (t.status === "resolved" && !hasMyDraft(t) && !S.shown.has(t.id)) {
      return `<div class="thread" id="t${t.id}" data-tid="${t.id}"><div class="rline"><span style="color:var(--success)">✓</span><span>T${t.id} résolu</span>
        <span class="ex1">${esc(t.author.name)} : ${esc((first?.body ?? "").split("\n")[0])}</span><button class="lk" data-act="expand-thread" data-tid="${t.id}">Voir</button></div></div>`;
    }
    const flags = [
      `<span class="pill ${"k-" + t.kind}">${KIND_LABEL[t.kind]}</span>`,
      t.draft ? '<span class="pill k-warn">brouillon</span>' : t.status !== "open" ? `<span class="pill ${STATUS_CLASS[t.status]}">${STATUS_LABEL[t.status]}</span>` : "",
      t.pos.outdated ? '<span class="pill" title="Le code a changé depuis ce commentaire">code modifié depuis</span>' : "",
    ].join("");
    let h = `<div class="thread${t.draft ? " draft" : ""}${t.status === "disputed" ? " disputed" : ""}" id="t${t.id}" data-tid="${t.id}">
      <div class="msg"><div class="who">${who(t.author)}${flags}<span class="when">T${t.id} · ${t.draft ? "" : ago(first?.at ?? t.createdAt) + " · "}${lineLabel(t.pos)}</span>
        ${mine ? `<span class="tools"><button class="lk" data-act="edit" data-tid="${t.id}">Modifier</button><button class="lk" data-act="del" data-tid="${t.id}">Supprimer</button></span>` : ""}</div>
        ${t.quote ? `<div class="quote" style="margin:4px 0 6px">« ${esc(t.quote)} »</div>` : ""}
        ${t.pos.outdated && t.snippet.length ? `<div class="sugg" style="margin:4px 0 6px"><div class="sh">Code commenté (révision ${t.revision})</div>${t.snippet.map((s) => `<div class="l c">${esc(s.text)}</div>`).join("")}</div>` : ""}
        <div class="body">${md(first?.body ?? "")}</div>${first?.suggestion !== undefined ? suggHTML(t, first.suggestion) : ""}</div>`;
    t.comments.slice(1).forEach((c) => {
      const mineC = c.draft && c.author.name === me().name;
      const act = c.action ? `<span class="act">${ACTION_TEXT[c.action]}${c.fixedIn ? ` dans <span class="mono">${esc(c.fixedIn.slice(0, 8))}</span>` : ""}</span>` : "";
      h += `<div class="msg${c.draft ? " rdraft" : ""}"><div class="who">${who(c.author)}${act}${c.draft ? '<span class="pill k-warn">brouillon</span>' : `<span class="when">${ago(c.at)}</span>`}
        ${mineC ? `<span class="tools"><button class="lk" data-act="del-comment" data-tid="${t.id}" data-cid="${c.id}">Supprimer</button></span>` : ""}</div>
        ${c.body ? `<div class="body">${md(c.body)}</div>` : ""}${c.suggestion !== undefined ? suggHTML(t, c.suggestion) : ""}</div>`;
    });
    if (S.reply?.tid === t.id) {
      const a = S.reply.action;
      const label = a === "dispute" ? "Contester" : a === "fixed" ? "Marquer corrigé" : a === "resolve" ? "Résoudre" : a === "reopen" ? "Rouvrir" : "Répondre";
      h += `<div class="reply"><textarea class="ta" placeholder="${a === "dispute" ? "Pourquoi n'êtes-vous pas d'accord ?" : "Votre réponse…"}">${esc(S.reply.text)}</textarea>
        ${S.reply.error ? `<div class="err">${esc(S.reply.error)}</div>` : ""}
        <div class="cbar"><span class="hint"><kbd>Ctrl</kbd>+<kbd>↵</kbd></span><button class="btn" data-act="reply-cancel">Annuler</button><button class="btn pri" data-act="reply-save" data-tid="${t.id}">${label}</button></div></div>`;
    } else if (!t.draft && S.data!.review.state === "open") {
      const btns: string[] = [`<button class="replyph" data-act="reply" data-tid="${t.id}">Répondre…</button>`];
      if (t.status === "disputed") {
        const disputer = [...t.comments].reverse().find((c) => c.action === "dispute")?.author.name ?? "l'auteur";
        btns.push(`<button class="btn sm" data-act="arbitrate" data-side="reviewer" data-tid="${t.id}" title="Il faut corriger : rouvre le fil">Donner raison à ${esc(t.author.name)}</button>`);
        btns.push(`<button class="btn sm" data-act="arbitrate" data-side="author" data-tid="${t.id}" title="On garde tel quel : résout le fil">Donner raison à ${esc(disputer)}</button>`);
      } else if (t.status === "resolved") btns.push(`<button class="btn sm" data-act="action" data-action="reopen" data-tid="${t.id}">Rouvrir</button>`);
      else {
        if (isAuthor() && t.status === "open") {
          btns.push(`<button class="btn sm" data-act="action" data-action="fixed" data-tid="${t.id}">Corrigé</button>`);
          btns.push(`<button class="btn sm" data-act="reply" data-action="dispute" data-tid="${t.id}">Contester</button>`);
        }
        btns.push(`<button class="btn sm" data-act="action" data-action="resolve" data-tid="${t.id}">Résoudre</button>`);
      }
      h += `<div class="acts">${btns.join("")}</div>`;
    }
    return h + "</div>";
  }

  function composerHTML() {
    const c = S.composer!;
    const fs = S.files[c.f]!;
    const pos = c.pos ?? selToInput(fs, c.a, c.b);
    return `<div class="thread composer" data-composer>
      <div class="chead">${avatar(me(), true)}<b>${c.editId ? "Modifier le commentaire" : "Nouveau commentaire"}</b><span class="mut">${esc(fs.f.path.split("/").pop()!)} · ${lineLabel(pos)}</span></div>
      ${c.quote ? `<div class="quote">« ${esc(c.quote)} »</div>` : ""}
      <div class="kinds">${KIND_ORDER.map((k, n) => `<button class="kchip k-${k}${c.kind === k ? " on" : ""}" data-act="kind" data-kind="${k}" title="Alt+${n + 1}">${KIND_LABEL[k]}</button>`).join("")}</div>
      <textarea class="ta main-ta" placeholder="Votre commentaire… (\`code\` et **gras** acceptés)">${esc(c.text)}</textarea>
      ${c.sugg !== null ? `<div class="sedit"><div class="sh">Code proposé (remplace ${lineLabel(pos)})<button class="lk" data-act="sugg-off">Retirer</button></div><textarea class="ta code-ta" spellcheck="false">${esc(c.sugg)}</textarea></div>` : ""}
      ${c.error ? `<div class="err" style="padding-top:6px">${esc(c.error)}</div>` : ""}
      <div class="cbar">${c.sugg === null ? '<button class="btn" data-act="sugg-on">± Proposer du code</button>' : ""}
        <span class="hint"><kbd>Ctrl</kbd>+<kbd>↵</kbd> · <kbd>Esc</kbd></span>
        <button class="btn" data-act="c-cancel">Annuler</button><button class="btn pri" data-act="c-save">${c.editId ? "Enregistrer" : "Ajouter à la revue"}</button></div></div>`;
  }

  function renderPanel() {
    const p = $("#panel");
    if (!p) return;
    if (!S.panel) {
      p.hidden = true;
      return;
    }
    p.hidden = false;
    p.classList.toggle("float", !S.wide);
    const all = threads();
    const tabs: [typeof S.panelTab, string, ThreadView[]][] = [
      ["all", "Tous", all],
      ["mine", "Ma revue", all.filter(hasMyDraft)],
      ["todo", "À traiter", all.filter((t) => !t.draft && t.status !== "resolved")],
    ];
    const list = tabs.find((x) => x[0] === S.panelTab)![2];
    let h = "";
    const paths = [...new Set(list.map((t) => t.pos.path))].sort();
    for (const path of paths) {
      h += `<div class="pgroup">${esc(path)}</div>`;
      for (const t of list.filter((x) => x.pos.path === path).sort((a, b) => a.pos.start - b.pos.start)) {
        const first = t.comments[0];
        h += `<button class="pitem${t.status === "resolved" ? " isres" : ""}" data-act="jump" data-tid="${t.id}"><div class="r1">${avatar(t.author, true)}<b>${esc(t.author.name)}</b>
          <span class="pill k-${t.kind}">${KIND_LABEL[t.kind]}</span><span class="mut mono">${lineLabel(t.pos)}</span>
          ${t.draft ? '<span class="pill k-warn">brouillon</span>' : t.status !== "open" ? `<span class="pill ${STATUS_CLASS[t.status]}">${STATUS_LABEL[t.status]}</span>` : ""}</div>
          <div class="ex">${md(first?.body ?? "")}</div>${t.comments.length > 1 ? `<div class="mut" style="font-size:11px;margin-top:2px">${plural(t.comments.length - 1, "réponse")}</div>` : ""}</button>`;
      }
    }
    const d = S.data!;
    p.innerHTML = `<div class="ph"><b>Commentaires</b><span class="sp"></span>${S.wide ? "" : '<button class="x" data-act="panel" aria-label="Fermer">✕</button>'}</div>
      <div class="ptabs">${tabs.map(([k, l, a]) => `<button class="ptab${S.panelTab === k ? " on" : ""}" data-act="ptab" data-k="${k}">${l} ${a.length}</button>`).join("")}</div>
      <div class="plist">${h || '<div class="pempty">Rien ici.<br>Cliquez un numéro de ligne pour commenter.</div>'}</div>
      <div class="pfoot"><button class="btn pri full" data-act="open-send" ${d.review.state === "closed" ? "disabled" : ""}>${isAuthor() ? "Envoyer la réponse" : "Envoyer la revue"}${d.drafts ? ` · ${d.drafts}` : ""}</button></div>`;
  }

  function renderStatus() {
    const st = $("#status");
    if (!st || S.tab !== "files") return;
    let pos = "";
    const P = S.sel ?? (S.cur ? { f: S.cur.f, a: S.cur.i, b: S.cur.i } : null);
    if (P && S.files[P.f]?.rows[P.a]) {
      const fs = S.files[P.f]!;
      pos = `${fs.f.path.split("/").pop()} · ${lineLabel(selToInput(fs, P.a, P.b))}`;
    }
    st.innerHTML = `<span><kbd>j</kbd><kbd>k</kbd> ligne</span><span><kbd>⇧</kbd>+<kbd>j</kbd> plage</span><span><kbd>n</kbd><kbd>p</kbd> bloc</span><span><kbd>]</kbd><kbd>[</kbd> fichier</span><span><kbd>c</kbd> commenter</span><span><kbd>v</kbd> vu</span><span><kbd>?</kbd> aide</span><span class="sp"></span><span class="mono">${esc(pos)}</span>`;
  }

  function renderRefresh() {
    const el = $("#refresh")!;
    el.innerHTML = S.stale
      ? `<div class="refresh"><span>La revue a changé (nouveau commit ou nouvelle réponse).</span><button class="btn sm pri" data-act="reload">Actualiser</button></div>`
      : "";
  }

  function paint() {
    diffEl?.querySelectorAll<HTMLElement>("[data-i]").forEach((el) => {
      const f = Number(el.dataset.f);
      const i = Number(el.dataset.i);
      el.classList.toggle("sel", inSel(f, i));
      el.classList.toggle("cur", !!S.cur && S.cur.f === f && S.cur.i === i);
    });
    renderStatus();
  }

  /* ---------- activité ---------- */

  function renderActivity() {
    const el = $("#activity");
    if (!el) return;
    const d = S.data!;
    const s = d.summary;
    const r = d.review;
    const banners: string[] = [];
    if (s.needsHuman) banners.push(`<div class="banner" style="--kc:var(--warning)"><b>Arbitrage humain nécessaire</b><span>${esc(s.needsHuman)}. Les agents s'arrêtent ici.</span></div>`);
    if (s.readyForPr) banners.push(`<div class="banner" style="--kc:var(--success)"><b>Prête pour la PR</b><span>Approuvée par ${esc(s.approvedBy.join(", "))}. Créez-la avec <code class="mono">lr pr ${r.id}</code>.</span></div>`);
    else if (s.approvedBy.length) banners.push(`<div class="banner" style="--kc:var(--info)"><b>Approuvée</b><span>par ${esc(s.approvedBy.join(", "))}, mais il reste ${plural(s.blocking, "fil bloquant")}${s.counts.disputed ? ` et ${plural(s.counts.disputed, "fil contesté")}` : ""}.</span></div>`);

    const events: { at: string; html: string }[] = [
      {
        at: r.createdAt,
        html: `<div class="ev"><span class="dot">○</span><div><div class="line1">${who(r.author, true)}<span class="mut">a ouvert la revue · ${ago(r.createdAt)}</span></div></div></div>`,
      },
    ];
    for (const v of r.revisions.slice(1)) {
      events.push({
        at: v.at,
        html: `<div class="ev"><span class="dot">⟳</span><div><div class="line1"><b>Révision ${v.n}</b><span class="mono mut">${esc(v.head.slice(0, 8))}</span><span class="mut">nouveaux commits · ${ago(v.at)}</span></div></div></div>`,
      });
    }
    for (const x of r.rounds) events.push({ at: x.at, html: roundHTML(x) });
    events.sort((a, b) => b.at.localeCompare(a.at));

    const cols: [string, string, ThreadView[]][] = [
      ["Contestés", "var(--warning)", threads().filter((t) => !t.draft && t.status === "disputed")],
      ["Ouverts", "var(--info)", threads().filter((t) => !t.draft && t.status === "open")],
      ["Corrigés, à vérifier", "var(--brand)", threads().filter((t) => !t.draft && t.status === "fixed")],
      ["Résolus", "var(--success)", threads().filter((t) => !t.draft && t.status === "resolved")],
    ];
    el.innerHTML = `<div class="inner">
      ${banners.join("")}
      <div class="card"><div style="display:flex;gap:8px;align-items:center"><h2 style="margin:0">Description</h2><span class="sp"></span><button class="btn sm" data-act="edit-review">Modifier</button>
        <button class="btn sm" data-act="toggle-state">${r.state === "open" ? "Fermer la revue" : "Rouvrir la revue"}</button></div>
        <div class="desc" style="margin-top:10px">${r.description ? md(r.description) : '<span class="mut">Pas de description.</span>'}</div>
        <div class="facts"><span>Auteur : ${esc(r.author.name)}${r.author.agent ? " (agent)" : ""}</span><span>${esc(r.head)} → ${esc(r.base)}</span>
          <span>Révision ${s.revision}</span><span>Round ${s.round}/${s.maxRounds}</span><span>${plural(s.blocking, "fil bloquant", "fils bloquants")}</span></div></div>
      <div class="card"><h2>Fils de discussion</h2><div class="board">${cols
        .map(
          ([label, color, list]) => `<div class="col" style="--kc:${color}"><h3><span class="dot"></span>${label}<span class="c">${list.length}</span></h3>
        ${list
          .map(
            (t) => `<button class="bcard" data-act="jump" data-tid="${t.id}"><div class="r1">${avatar(t.author, true)}<span class="pill k-${t.kind}">${KIND_LABEL[t.kind]}</span><span class="mut">T${t.id}</span></div>
          <div class="ex">${md(t.comments[0]?.body ?? "")}</div><div class="fl">${esc(t.pos.path)}:${t.pos.start}</div></button>`,
          )
          .join("")}</div>`,
        )
        .join("")}</div></div>
      <div class="card"><h2>Historique</h2><div class="timeline">${events.map((e) => e.html).join("")}</div></div>
      <div class="card"><h2>Commits de la révision ${s.revision}</h2><div class="commits">${d.commits
        .map((c) => `<div><span class="mono mut">${esc(c.sha.slice(0, 8))}</span><span>${esc(c.subject)}</span><span class="sp"></span><span class="mut">${esc(c.author)} · ${ago(c.at)}</span></div>`)
        .join("")}</div></div>
    </div>`;
  }

  function roundHTML(x: Round) {
    const what = x.role === "author" ? '<span class="pill k-brand">réponse de l\'auteur</span>' : `<span class="pill ${VERDICT_CLASS[x.verdict]}">${VERDICT_LABEL[x.verdict]}</span>`;
    const open = S.openRounds.has(x.id);
    const fb = S.feedback.get(x.id);
    return `<div class="ev"><span class="dot">✉</span><div><div class="line1">${who(x.author, true)}${what}
      <span class="mut">${plural(x.threadIds.length, "commentaire")} · ${plural(x.commentRefs.length, "réponse")} · révision ${x.revision} · ${ago(x.at)}</span>
      <button class="lk" data-act="round" data-rid="${x.id}">${open ? "Masquer" : "Voir le message envoyé"}</button></div>
      ${x.body ? `<div class="desc" style="margin-top:4px">${md(x.body)}</div>` : ""}
      ${open ? `<pre class="prompt" style="margin-top:8px">${fb ? esc(fb) : "Chargement…"}</pre>` : ""}</div></div>`;
  }

  /* ---------- couches : envoi, aide, édition ---------- */

  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  async function refreshPreview() {
    const pre = $("#prompt");
    if (!pre) return;
    try {
      const { markdown } = await api.preview(id, isAuthor() ? undefined : S.verdict, S.general);
      pre.textContent = markdown;
    } catch (e) {
      pre.textContent = (e as Error).message;
    }
  }

  function renderLayer() {
    const el = $("#layer")!;
    if (!S.modal || !S.data) {
      el.innerHTML = "";
      return;
    }
    const d = S.data;
    if (S.modal === "send") {
      const V: [Verdict, string, string][] = [
        ["comment", "Commenter", "Retours, sans bloquer"],
        ["approve", "Approuver", "Prête pour la vraie PR"],
        ["changes", "Demander des changements", "L'auteur doit corriger"],
      ];
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" role="dialog" aria-label="Envoyer la revue">
        <div class="mh"><h3>${isAuthor() ? "Envoyer votre réponse" : "Envoyer la revue"}</h3><span class="mut" style="font-size:12px">${plural(d.drafts, "brouillon")}</span><button class="x" data-act="close" aria-label="Fermer">✕</button></div>
        ${isAuthor() ? '<p class="mut" style="font-size:12px;margin:10px 0">Vous êtes l\'auteur : vos réponses et vos fils partent aux relecteurs.</p>' : `<div class="verdicts">${V.map(([k, l, s]) => `<button class="vd v-${k}${S.verdict === k ? " on" : ""}" data-act="verdict" data-v="${k}"><b>${l}</b><span>${s}</span></button>`).join("")}</div>`}
        <textarea class="ta gen" placeholder="Message général (facultatif)">${esc(S.general)}</textarea>
        <div class="plabel">Ce que les agents reçoivent <span class="mut" style="font-weight:400">· aussi via <span class="mono">lr feedback ${d.review.id}</span></span></div>
        <pre class="prompt" id="prompt">…</pre>
        <div class="mf"><button class="btn" data-act="copy">Copier</button><span class="sp"></span><span class="hint" style="margin:0"><kbd>Ctrl</kbd>+<kbd>↵</kbd></span><button class="btn" data-act="close">Annuler</button><button class="btn pri" data-act="send" ${S.busy ? "disabled" : ""}>Envoyer</button></div>
      </div></div>`;
      void refreshPreview();
      setTimeout(() => $<HTMLTextAreaElement>(".gen")?.focus(), 0);
    } else if (S.modal === "help") {
      const K: string[][] = [
        ["Navigation"], ["j / k", "ligne suivante / précédente"], ["n / p", "bloc modifié suivant / précédent"], ["] / [", "fichier suivant / précédent"], ["x", "replier le fichier"],
        ["Commentaires"], ["clic n° de ligne", "commenter la ligne"], ["glisser", "commenter une plage"], ["⇧ + j / k", "étendre la sélection"], ["c", "commenter la sélection"],
        ["s", "proposer du code"], ["Alt + 1…5", "type de commentaire"], ["Ctrl + ↵", "ajouter / envoyer"],
        ["Vue"], ["v", "marquer vu (passe au suivant)"], ["u", "unifié / côte à côte"], ["w", "retour à la ligne"], ["Esc", "annuler / fermer"],
      ];
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" style="width:min(540px,100%)"><div class="mh"><h3>Raccourcis clavier</h3><button class="x" data-act="close" aria-label="Fermer">✕</button></div>
        <div class="keys">${K.map((r) => (r.length === 1 ? `<h5>${r[0]}</h5>` : `<span class="k"><kbd>${esc(r[0])}</kbd></span><span>${r[1]}</span>`)).join("")}</div>
        <p class="mut" style="font-size:11.5px;margin:14px 0 0">Sélectionnez du texte dans le code pour citer un passage précis.</p></div></div>`;
    } else if (S.modal === "edit") {
      const r = d.review;
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal"><div class="mh"><h3>Modifier la revue</h3><button class="x" data-act="close" aria-label="Fermer">✕</button></div>
        <form id="editf"><label class="field">Titre<input name="title" required value="${esc(r.title)}"></label>
        <label class="field">Description<textarea name="description">${esc(r.description)}</textarea></label>
        <label class="field" style="max-width:200px">Rounds maximum<input name="maxRounds" type="number" min="1" value="${r.maxRounds}"></label>
        <div class="mf"><span class="sp"></span><button type="button" class="btn" data-act="close">Annuler</button><button class="btn pri" type="submit">Enregistrer</button></div></form></div></div>`;
      $<HTMLFormElement>("#editf")!.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target as HTMLFormElement);
        try {
          await api.patch(id, { title: String(fd.get("title")), description: String(fd.get("description")), maxRounds: Number(fd.get("maxRounds")) });
          S.modal = null;
          await load();
        } catch (err) {
          toast((err as Error).message, true);
        }
      });
    }
  }

  /* ---------- actions ---------- */

  function scrollToEl(el: Element | null, pad = 70, center = false) {
    if (!el || !diffEl) return;
    const er = el.getBoundingClientRect();
    const dr = diffEl.getBoundingClientRect();
    if (center) {
      diffEl.scrollTop += er.top - dr.top - dr.height / 3;
      return;
    }
    if (er.top < dr.top + pad) diffEl.scrollTop += er.top - dr.top - pad;
    else if (er.bottom > dr.bottom - 24) diffEl.scrollTop += er.bottom - dr.bottom + Math.min(pad, dr.height / 3);
  }

  function selToInput(fs: FileState, a: number, b: number) {
    const end = fs.rows[b]!;
    const sd = end.t === "-" ? ("old" as const) : ("new" as const);
    const e = (sd === "old" ? end.o : end.n)!;
    let start = e;
    for (let i = a; i <= b; i++) {
      const r = fs.rows[i]!;
      const v = sd === "old" ? (r.t !== "+" ? r.o : null) : r.t !== "-" ? r.n : null;
      if (v !== null) {
        start = v;
        break;
      }
    }
    return { side: sd, start, end: e };
  }

  function defaultSugg(fs: FileState, a: number, b: number) {
    const out: string[] = [];
    for (let i = a; i <= b; i++) if (fs.rows[i]!.t !== "-") out.push(fs.rows[i]!.text);
    return out.join("\n");
  }

  function hideFbar() {
    fbar.hidden = true;
    S.pending = null;
  }

  function openComposer(p: { f: number; a: number; b: number; quote?: string; kind?: Kind; sugg?: boolean }) {
    if (S.data?.review.state === "closed") return toast("La revue est fermée.", true);
    const fs = S.files[p.f]!;
    S.composer = { f: p.f, a: p.a, b: p.b, quote: p.quote ?? "", kind: p.kind ?? S.lastKind, text: "", sugg: p.sugg ? defaultSugg(fs, p.a, p.b) : null };
    S.sel = { f: p.f, a: p.a, b: p.b };
    S.cur = { f: p.f, i: p.b };
    S.reply = null;
    hideFbar();
    getSelection()?.removeAllRanges();
    S.collapsed.delete(fs.f.path);
    renderDiff();
    focusComposer(!!p.sugg);
    renderStatus();
  }

  function focusComposer(code: boolean) {
    const c = $("[data-composer]");
    if (!c) return;
    const ta = c.querySelector<HTMLTextAreaElement>(code ? ".code-ta" : ".main-ta");
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    scrollToEl(c, 60);
  }

  function cancelComposer() {
    S.composer = null;
    S.sel = null;
    renderDiff();
    renderStatus();
  }

  async function saveComposer() {
    const c = S.composer;
    if (!c || S.busy) return;
    if (!c.text.trim() && !(c.sugg && c.sugg.trim())) {
      const el = $("[data-composer]");
      el?.classList.remove("shake");
      void el?.offsetWidth;
      el?.classList.add("shake");
      return;
    }
    S.busy = true;
    try {
      if (c.editId !== undefined) await api.editThread(id, c.editId, { body: c.text, kind: c.kind, suggestion: c.sugg });
      else {
        const pos = selToInput(S.files[c.f]!, c.a, c.b);
        await api.addThread(id, {
          path: pos.side === "new" ? S.files[c.f]!.f.path : S.files[c.f]!.f.oldPath,
          ...pos,
          kind: c.kind,
          body: c.text,
          ...(c.sugg !== null ? { suggestion: c.sugg } : {}),
          ...(c.quote ? { quote: c.quote } : {}),
          // Ancre le fil sur la révision affichée, même si un commit est arrivé pendant la saisie.
          revision: shownRevision(),
        });
      }
      S.lastKind = c.kind;
      S.composer = null;
      S.sel = null;
      await load();
      toast(`Ajouté à votre revue · ${plural(S.data!.drafts, "brouillon")}`);
    } catch (e) {
      c.error = (e as Error).message;
      renderDiff();
      focusComposer(false);
    } finally {
      S.busy = false;
    }
  }

  async function saveReply() {
    const r = S.reply;
    if (!r || S.busy) return;
    if (!r.text.trim() && (!r.action || r.action === "dispute")) {
      r.error = r.action === "dispute" ? "Expliquez votre désaccord." : "La réponse est vide.";
      renderDiff();
      return;
    }
    S.busy = true;
    try {
      await api.reply(id, r.tid, { body: r.text, action: r.action });
      S.reply = null;
      await load();
      toast("Réponse ajoutée à votre revue");
    } catch (e) {
      r.error = (e as Error).message;
      renderDiff();
    } finally {
      S.busy = false;
    }
  }

  async function quickAction(tid: number, action: CommentAction, body = "") {
    try {
      await api.reply(id, tid, { action, body });
      await load();
      toast(`T${tid} : ${action === "resolve" ? "résolu" : action === "reopen" ? "rouvert" : action === "fixed" ? "marqué corrigé" : "contesté"} · à envoyer avec votre revue`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  }

  async function toggleViewed(f: number | null) {
    if (f === null) return;
    const fs = S.files[f];
    if (!fs) return;
    const now = !fs.f.viewed;
    try {
      await api.viewed(id, fs.f.path, now ? (fs.f.newBlob ?? fs.f.oldBlob) : null);
    } catch (e) {
      return toast((e as Error).message, true);
    }
    fs.f.viewed = now;
    S.data!.files[f]!.viewed = now;
    if (now) {
      S.collapsed.add(fs.f.path);
      if (S.cur?.f === f) {
        S.cur = null;
        S.sel = null;
      }
    } else S.collapsed.delete(fs.f.path);
    renderTop();
    renderTree();
    renderDiff();
    if (now) {
      const vis = visibleFiles();
      const k = vis.findIndex((x) => x.idx === f);
      const next = vis.slice(k + 1).find((x) => !x.f.viewed);
      const n = S.data!.files.filter((x) => x.viewed).length;
      toast(`${fs.f.path.split("/").pop()} vu · ${n}/${S.files.length}`);
      gotoFile(next ? next.idx : f, !!next);
    }
  }

  function toggleCollapse(f: number | null) {
    if (f === null) return;
    const p = S.files[f]?.f.path;
    if (!p) return;
    if (S.collapsed.has(p)) S.collapsed.delete(p);
    else S.collapsed.add(p);
    renderDiff();
  }

  function gotoFile(f: number, setCur = true) {
    const sec = $(`#file-${f}`);
    if (!sec || !diffEl) return;
    diffEl.scrollTop = sec.offsetTop;
    S.curFile = f;
    renderTree();
    const fs = S.files[f]!;
    if (setCur && !S.collapsed.has(fs.f.path)) {
      const i = fs.rows.findIndex((r) => r.t !== " ");
      if (i >= 0) {
        S.cur = S.anchor = { f, i };
        S.sel = null;
        paint();
      }
    }
  }

  function order() {
    const o: { f: number; i: number }[] = [];
    for (const fs of visibleFiles()) {
      if (S.collapsed.has(fs.f.path)) continue;
      for (const it of fs.items) if ("row" in it) o.push({ f: fs.idx, i: it.row });
    }
    return o;
  }

  const curF = () => (S.cur ? S.cur.f : S.curFile);
  const curEl = () => (S.cur ? diffEl?.querySelector(`[data-f="${S.cur.f}"][data-i="${S.cur.i}"]`) ?? null : null);

  function move(d: number, extend = false) {
    const ord = order();
    if (!ord.length) return;
    const k = S.cur ? ord.findIndex((o) => o.f === S.cur!.f && o.i === S.cur!.i) : -1;
    const nx = ord[k < 0 ? 0 : Math.max(0, Math.min(ord.length - 1, k + d))]!;
    if (extend) {
      if (!S.cur) return;
      if (!S.anchor || S.anchor.f !== S.cur.f) S.anchor = { ...S.cur };
      if (nx.f !== S.anchor.f) return;
      S.sel = { f: nx.f, a: Math.min(S.anchor.i, nx.i), b: Math.max(S.anchor.i, nx.i) };
    } else {
      S.sel = null;
      S.anchor = { ...nx };
    }
    S.cur = nx;
    paint();
    scrollToEl(curEl(), 80);
  }

  function hunk(d: number) {
    const ord = order();
    const starts: number[] = [];
    ord.forEach((o, k) => {
      const r = S.files[o.f]!.rows[o.i]!;
      if (r.t === " ") return;
      const p = ord[k - 1];
      if (!p || p.f !== o.f || S.files[p.f]!.rows[p.i]!.t === " ") starts.push(k);
    });
    if (!starts.length) return;
    const k = S.cur ? ord.findIndex((o) => o.f === S.cur!.f && o.i === S.cur!.i) : -1;
    const t = d > 0 ? starts.find((s) => s > k) : [...starts].reverse().find((s) => s < k);
    if (t === undefined) return;
    S.cur = S.anchor = ord[t]!;
    S.sel = null;
    paint();
    scrollToEl(curEl(), 80, true);
  }

  function fileStep(d: number) {
    const vis = visibleFiles();
    const k = vis.findIndex((x) => x.idx === curF());
    const t = vis[Math.max(0, Math.min(vis.length - 1, k + d))];
    if (t) gotoFile(t.idx);
  }

  function commentHere(kind: Kind, sugg = false) {
    const s = S.sel ?? (S.cur ? { f: S.cur.f, a: S.cur.i, b: S.cur.i } : null);
    if (!s) return toast("Placez-vous sur une ligne (j / k) ou cliquez un numéro de ligne.");
    openComposer({ ...s, kind, sugg });
  }

  async function jumpTo(tid: number) {
    const t = threads().find((x) => x.id === tid);
    if (!t) return;
    if (S.tab !== "files") {
      S.tab = "files";
      navigate(`${base}/r/${id}`);
    }
    S.filter = "";
    const fs = S.files.find((x) => t.pos.path === (t.side === "new" ? x.f.path : x.f.oldPath));
    if (fs) {
      S.collapsed.delete(fs.f.path);
      if (S.since && !fs.f.hasFresh) S.since = false;
      const g = gapOf(fs, t);
      if (g) {
        await loadFull(fs);
        fs.expanded.add(g.id);
        build(fs);
      }
    }
    if (!S.wide) S.panel = false;
    render();
    const el = $(`#t${tid}`);
    scrollToEl(el, 0, true);
    el?.classList.add("flash");
  }

  async function doSend() {
    if (S.busy) return;
    S.busy = true;
    try {
      const round = await api.submit(id, isAuthor() ? undefined : S.verdict, S.general);
      S.modal = null;
      S.general = "";
      await load();
      toast(`${round.role === "author" ? "Réponse envoyée" : "Revue envoyée"} · ${plural(round.threadIds.length + round.commentRefs.length, "élément")}`);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      S.busy = false;
      renderLayer();
    }
  }

  function openSend() {
    if (!S.data) return;
    if (!isAuthor()) S.verdict = threads().some((t) => isMineDraft(t) && t.kind === "fix") ? "changes" : S.verdict === "changes" ? "comment" : S.verdict;
    S.modal = "send";
    hideFbar();
    renderLayer();
  }

  function closeLayer() {
    S.modal = null;
    renderLayer();
  }

  /* ---------- événements ---------- */

  const onClick = async (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!a || !app.contains(a)) return;
    const act = a.dataset.act!;
    const tid = a.dataset.tid !== undefined ? Number(a.dataset.tid) : null;
    const f = a.dataset.f !== undefined ? Number(a.dataset.f) : null;
    const t = tid !== null ? threads().find((x) => x.id === tid) : undefined;
    switch (act) {
      case "tab":
        navigate(a.dataset.tab === "activity" ? `${base}/r/${id}/activity` : `${base}/r/${id}`);
        break;
      case "expand": {
        const fs = S.files[f!]!;
        try {
          await loadFull(fs);
        } catch (err) {
          return toast((err as Error).message, true);
        }
        fs.expanded.add(Number(a.dataset.gap));
        S.sel = null;
        build(fs);
        renderDiff();
        break;
      }
      case "collapse":
        toggleCollapse(f);
        break;
      case "viewed":
        await toggleViewed(f);
        break;
      case "goto":
        if (f !== null && S.collapsed.has(S.files[f]!.f.path) && !S.files[f]!.f.viewed) {
          S.collapsed.delete(S.files[f]!.f.path);
          renderDiff();
        }
        if (f !== null) gotoFile(f);
        break;
      case "kind":
        if (S.composer) {
          S.composer.kind = a.dataset.kind as Kind;
          app.querySelectorAll<HTMLElement>("[data-composer] .kchip").forEach((b) => b.classList.toggle("on", b.dataset.kind === S.composer!.kind));
          $<HTMLTextAreaElement>("[data-composer] .main-ta")?.focus();
        }
        break;
      case "sugg-on":
        if (S.composer) {
          const edited = S.composer.editId !== undefined ? threads().find((x) => x.id === S.composer!.editId) : undefined;
          S.composer.sugg = edited
            ? edited.snippet.map((s) => s.text).join("\n")
            : defaultSugg(S.files[S.composer.f]!, S.composer.a, S.composer.b);
          renderDiff();
          focusComposer(true);
        }
        break;
      case "sugg-off":
        if (S.composer) {
          S.composer.sugg = null;
          renderDiff();
          focusComposer(false);
        }
        break;
      case "c-cancel":
        cancelComposer();
        break;
      case "c-save":
        await saveComposer();
        break;
      case "reply":
        S.reply = { tid: tid!, text: "", action: a.dataset.action as CommentAction | undefined };
        S.composer = null;
        renderDiff();
        $<HTMLTextAreaElement>(".reply .ta")?.focus();
        break;
      case "reply-cancel":
        S.reply = null;
        renderDiff();
        break;
      case "reply-save":
        await saveReply();
        break;
      case "action":
        await quickAction(tid!, a.dataset.action as CommentAction);
        break;
      case "arbitrate":
        if (a.dataset.side === "reviewer") await quickAction(tid!, "reopen", "Arbitrage : il faut corriger.");
        else await quickAction(tid!, "resolve", "Arbitrage : on garde tel quel.");
        break;
      case "expand-thread":
        S.shown.add(tid!);
        renderDiff();
        break;
      case "edit":
        if (t) {
          const fs = S.files.find((x) => t.pos.path === (t.side === "new" ? x.f.path : x.f.oldPath));
          const i = fs ? rowOf(fs, t) : -1;
          S.composer = {
            f: fs?.idx ?? 0,
            a: i,
            b: i,
            kind: t.kind,
            text: t.comments[0]?.body ?? "",
            sugg: t.comments[0]?.suggestion ?? null,
            quote: t.quote ?? "",
            editId: t.id,
            pos: t.pos,
          };
          renderDiff();
          focusComposer(false);
        }
        break;
      case "del":
        try {
          await api.deleteThread(id, tid!);
          await load();
          toast("Brouillon supprimé");
        } catch (err) {
          toast((err as Error).message, true);
        }
        break;
      case "del-comment":
        try {
          await api.deleteComment(id, tid!, Number(a.dataset.cid));
          await load();
        } catch (err) {
          toast((err as Error).message, true);
        }
        break;
      case "view":
        S.view = a.dataset.v as "unified" | "split";
        renderTop();
        renderDiff();
        break;
      case "wrap":
        S.wrap = !S.wrap;
        renderTop();
        renderDiff();
        break;
      case "since":
        S.since = !S.since;
        render();
        toast(S.since ? "Seulement ce qui a changé depuis votre revue" : "Tout le diff");
        break;
      case "panel":
        S.panel = !S.panel;
        renderTop();
        renderPanel();
        break;
      case "ptab":
        S.panelTab = a.dataset.k as typeof S.panelTab;
        renderPanel();
        break;
      case "jump":
        await jumpTo(tid!);
        break;
      case "open-send":
        openSend();
        break;
      case "help":
        S.modal = "help";
        renderLayer();
        break;
      case "close":
        closeLayer();
        break;
      case "overlay":
        if (e.target === a) closeLayer();
        break;
      case "verdict":
        S.verdict = a.dataset.v as Verdict;
        app.querySelectorAll<HTMLElement>(".vd").forEach((b) => b.classList.toggle("on", b.dataset.v === S.verdict));
        void refreshPreview();
        break;
      case "copy": {
        const text = $("#prompt")?.textContent ?? "";
        navigator.clipboard.writeText(text).then(
          () => toast("Copié"),
          () => toast("Copie impossible", true),
        );
        break;
      }
      case "send":
        await doSend();
        break;
      case "fb":
        if (S.pending) openComposer({ ...S.pending, kind: a.dataset.kind as Kind, sugg: !!a.dataset.sugg });
        break;
      case "reload":
        await load();
        break;
      case "round": {
        const rid = Number(a.dataset.rid);
        if (S.openRounds.has(rid)) S.openRounds.delete(rid);
        else {
          S.openRounds.add(rid);
          if (!S.feedback.has(rid)) {
            api.feedback(id, rid).then(
              (r) => {
                S.feedback.set(rid, r.markdown);
                renderActivity();
              },
              (err) => toast((err as Error).message, true),
            );
          }
        }
        renderActivity();
        break;
      }
      case "edit-review":
        S.modal = "edit";
        renderLayer();
        break;
      case "toggle-state":
        try {
          await api.patch(id, { state: S.data!.review.state === "open" ? "closed" : "open" });
          await load();
        } catch (err) {
          toast((err as Error).message, true);
        }
        break;
    }
  };

  const onMouseDown = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("#fbar")) {
      e.preventDefault();
      return;
    }
    if (!diffEl?.contains(target)) return;
    const g = target.closest(".g, .addc");
    if (!g) return;
    const cell = g.closest<HTMLElement>("[data-i]");
    if (!cell) return;
    e.preventDefault();
    const f = Number(cell.dataset.f);
    const i = Number(cell.dataset.i);
    if (e.shiftKey && S.anchor && S.anchor.f === f) {
      S.sel = { f, a: Math.min(S.anchor.i, i), b: Math.max(S.anchor.i, i) };
      S.drag = { f, a: S.anchor.i };
    } else {
      S.anchor = { f, i };
      S.sel = { f, a: i, b: i };
      S.drag = { f, a: i };
    }
    S.cur = { f, i };
    paint();
  };

  let hoverT: number | null = null;
  const onMouseOver = (e: MouseEvent) => {
    if (!diffEl) return;
    const target = e.target as HTMLElement;
    if (S.drag) {
      const cell = target.closest<HTMLElement>("[data-i]");
      if (!cell || Number(cell.dataset.f) !== S.drag.f) return;
      const i = Number(cell.dataset.i);
      S.sel = { f: S.drag.f, a: Math.min(S.drag.a, i), b: Math.max(S.drag.a, i) };
      paint();
      return;
    }
    const th = target.closest<HTMLElement>(".thread[data-tid]");
    const tid = th ? Number(th.dataset.tid) : null;
    if (tid === hoverT) return;
    hoverT = tid;
    diffEl.querySelectorAll(".trng").forEach((x) => x.classList.remove("trng"));
    const t = tid !== null ? threads().find((x) => x.id === tid) : undefined;
    const fs = t ? S.files.find((x) => t.pos.path === (t.side === "new" ? x.f.path : x.f.oldPath)) : undefined;
    if (!t || !fs) return;
    diffEl.querySelectorAll<HTMLElement>(`[data-f="${fs.idx}"][data-i]`).forEach((el) => {
      const r = fs.rows[Number(el.dataset.i)];
      const v = r ? (t.pos.side === "new" ? (r.t !== "-" ? r.n : null) : r.t !== "+" ? r.o : null) : null;
      if (v !== null && v >= t.pos.start && v <= t.pos.end) el.classList.add("trng");
    });
  };

  const onMouseUp = (e: MouseEvent) => {
    if (S.drag) {
      S.drag = null;
      if (S.sel) openComposer({ ...S.sel });
      return;
    }
    const target = e.target as HTMLElement;
    if (diffEl?.contains(target) && !target.closest(".thread")) setTimeout(checkTextSel, 0);
  };

  const nodeCell = (n: Node | null) => (n ? (n.nodeType === 3 ? n.parentElement : (n as HTMLElement))?.closest<HTMLElement>("[data-i]") : null);
  function checkTextSel() {
    const s = getSelection();
    if (!s || s.isCollapsed || !s.toString().trim()) return hideFbar();
    const c1 = nodeCell(s.anchorNode);
    const c2 = nodeCell(s.focusNode);
    if (!c1 || !c2 || c1.dataset.f !== c2.dataset.f) return hideFbar();
    const f = Number(c1.dataset.f);
    const a = Math.min(Number(c1.dataset.i), Number(c2.dataset.i));
    const b = Math.max(Number(c1.dataset.i), Number(c2.dataset.i));
    const txt = s.toString().trim();
    S.pending = { f, a, b, quote: a === b ? (txt.length > 140 ? txt.slice(0, 137) + "…" : txt) : "" };
    const rr = s.getRangeAt(0).getBoundingClientRect();
    const ar = app.getBoundingClientRect();
    fbar.hidden = false;
    fbar.style.left = Math.max(8, Math.min(rr.left - ar.left, ar.width - fbar.offsetWidth - 8)) + "px";
    fbar.style.top = (rr.top - ar.top - 40 < 60 ? rr.bottom - ar.top + 6 : rr.top - ar.top - 40) + "px";
  }

  function onScroll() {
    hideFbar();
    if (!diffEl) return;
    const secs = diffEl.querySelectorAll<HTMLElement>(".file");
    let cf: number | null = null;
    const top = diffEl.scrollTop + 40;
    for (const s of secs) if (s.offsetTop <= top) cf = Number(s.dataset.file);
    if (cf === null && secs[0]) cf = Number(secs[0].dataset.file);
    if (cf !== null && cf !== S.curFile) {
      S.curFile = cf;
      renderTree();
    }
  }

  const onInput = (e: Event) => {
    const el = e.target as HTMLTextAreaElement | HTMLInputElement;
    if (!app.contains(el)) return;
    if (el.matches("[data-composer] .main-ta") && S.composer) S.composer.text = el.value;
    else if (el.matches("[data-composer] .code-ta") && S.composer) S.composer.sugg = el.value;
    else if (el.matches(".reply .ta") && S.reply) S.reply.text = el.value;
    else if (el.matches(".gen")) {
      S.general = el.value;
      clearTimeout(previewTimer);
      previewTimer = setTimeout(refreshPreview, 250);
    } else if (el.id === "tfil") {
      S.filter = el.value;
      renderTree();
      renderDiff();
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const tg = e.target as HTMLElement;
    const field = tg.matches?.("textarea, input, select");
    if (e.key === "Escape") {
      if (S.modal) closeLayer();
      else if (S.composer) cancelComposer();
      else if (S.reply) {
        S.reply = null;
        renderDiff();
      } else if (!fbar.hidden) hideFbar();
      else if (S.sel) {
        S.sel = null;
        paint();
      } else if (S.panel && !S.wide) {
        S.panel = false;
        renderTop();
        renderPanel();
      }
      if (field) tg.blur();
      return;
    }
    if (field) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (tg.closest("[data-composer]")) void saveComposer();
        else if (tg.closest(".reply")) void saveReply();
        else if (S.modal === "send") void doSend();
      } else if (e.altKey && /^[1-5]$/.test(e.key) && tg.closest("[data-composer]") && S.composer) {
        e.preventDefault();
        S.composer.kind = KIND_ORDER[Number(e.key) - 1]!;
        app.querySelectorAll<HTMLElement>("[data-composer] .kchip").forEach((b) => b.classList.toggle("on", b.dataset.kind === S.composer!.kind));
      }
      return;
    }
    if (S.modal || e.ctrlKey || e.metaKey || e.altKey || S.tab !== "files") return;
    const map: Record<string, () => void> = {
      j: () => move(1),
      k: () => move(-1),
      J: () => move(1, true),
      K: () => move(-1, true),
      n: () => hunk(1),
      p: () => hunk(-1),
      "]": () => fileStep(1),
      "[": () => fileStep(-1),
      c: () => commentHere(S.lastKind),
      s: () => commentHere("suggest", true),
      v: () => void toggleViewed(curF()),
      x: () => toggleCollapse(curF()),
      u: () => {
        S.view = S.view === "split" ? "unified" : "split";
        renderTop();
        renderDiff();
      },
      w: () => {
        S.wrap = !S.wrap;
        renderTop();
        renderDiff();
      },
      "?": () => {
        S.modal = "help";
        renderLayer();
      },
    };
    const fn = map[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };

  const onResize = () => {
    const was = S.wide;
    layout();
    if (was !== S.wide && S.tab === "files") {
      S.panel = S.wide;
      renderTop();
      renderPanel();
    }
  };

  document.addEventListener("click", onClick);
  document.addEventListener("mousedown", onMouseDown);
  document.addEventListener("mouseover", onMouseOver);
  document.addEventListener("mouseup", onMouseUp);
  document.addEventListener("input", onInput);
  document.addEventListener("keydown", onKey);
  window.addEventListener("resize", onResize);

  void load(true);

  return {
    setTab(tab: Tab) {
      if (S.tab === tab) return;
      S.tab = tab;
      render();
    },
    /** Un autre participant a écrit : on recharge, sauf si l'utilisateur est en train d'écrire. */
    onRemoteChange() {
      const typing = !!S.composer || !!S.reply || S.modal === "send" || S.modal === "edit";
      if (typing) {
        S.stale = true;
        renderRefresh();
      } else void load();
    },
    destroy() {
      document.removeEventListener("click", onClick);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseover", onMouseOver);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("input", onInput);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    },
  };
}
