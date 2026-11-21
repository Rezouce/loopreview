import type { CommentAction, DiffLine, FileView, Kind, LinePosition, ReviewView, Round, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { targetExists, toTarget } from "../src/core/manifest.ts";
import type { LinkCandidates, PrCreated, PrPreview, ProjectApi } from "./api.ts";
import { alertPillsHTML, bannersHTML, decisionHTML, participantChipsHTML, participantsHTML, sendPlan, shownReady } from "./status.ts";
import { architectureHTML, archPanelHTML, componentPaths, dgBoxKey, diagramLayout, statusPill, type ArchState } from "./architecture.ts";
import {
  codeSections, effectiveMode, fileShownIn, groupPaths, pillLine, placeOf, readCodeMode, saveCodeMode, symbolsIn, testOfThread, testsLabel, withFreshTests,
  type CodeMode,
} from "./code.ts";
import type { DiagramMode } from "./diagram.ts";
import { type LightboxShot, lightboxShots, overviewHTML } from "./overview.ts";
import { defaultTab, reviewHash, type Tab } from "./route.ts";
import { noManifestHTML, sameTarget, targetKey, targetOrder, targetShort, targetTab, threadsOn, type BlockCtx } from "./targets.ts";
import { composerHTML as renderComposer, lineLabel, placeLabel, threadHTML as renderThread, type ThreadUi } from "./threads.ts";
import { avatar, ICON_C, ICON_T, KIND_LABEL, KIND_ORDER, STATUS_CLASS, STATUS_LABEL, toast, VERDICT_CLASS, VERDICT_LABEL, who } from "./ui.ts";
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
  /** Code coloré de chaque ligne : la coloration est le plus gros du coût d'un rendu. */
  hcache: Map<number, string>;
  full: string[] | null;
  expanded: Set<number>;
  anchors: Map<number, ThreadView[]>;
  outside: ThreadView[];
  /** Pastilles des symboles déclarés : ligne affichée -> indices dans manifest.symbols. */
  syms: Map<number, number[]>;
  /** Symboles déclarés qui contiennent chaque ligne affichée (côté nouveau) : la pastille « n tests » au survol. */
  cover: Map<number, number[]>;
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
  /** Fil sur un bloc du manifeste : f, a et b valent alors -1. */
  target?: ThreadTarget;
  /** Fil sur la plage d'un test déclaré, depuis le panneau d'un symbole : f, a et b valent alors -1. */
  test?: { key: string; path: string; start: number; end: number };
  error?: string;
}

export type { Tab } from "./route.ts";

const LARGE = 800;
const ARCH_PILL: Record<ReviewView["summary"]["architecture"]["state"], [string, string] | null> = {
  none: null,
  requested: ["k-warn", "architecture : revue demandée"],
  approved: ["k-ok", "architecture approuvée"],
  changes: ["k-fix", "architecture : changements demandés"],
};
const fullCache = new Map<string, string[]>();

export function mountReview(
  root: HTMLElement,
  ctx: { pid: string; projectName: string; api: ProjectApi },
  id: number,
  /** null : vue d'ensemble s'il y a un manifeste, sinon le code. */
  initialTab: Tab | null,
  navigate: (hash: string) => void,
) {
  const api = ctx.api;
  const base = `#/p/${ctx.pid}`;
  const S = {
    tab: initialTab as Tab | null,
    data: null as ReviewView | null,
    files: [] as FileState[],
    view: "unified" as "unified" | "split",
    wrap: true,
    since: false,
    filter: "",
    /** Regroupement choisi dans ce navigateur (null : par composant s'il y a des composants). */
    mode: readCodeMode(),
    /** Panneaux de symboles ouverts (indices dans manifest.symbols) et code des tests déplié (« k:j »). */
    symOpen: new Set<number>(),
    /** Panneau de symbole ouvert depuis une ligne (survol) : affiché sous cette ligne plutôt que sous la première du symbole. */
    symAt: new Map<number, { f: number; i: number }>(),
    /** Commentaire de ligne en cours d'enregistrement : affiché tout de suite à sa place, remplacé au rechargement. */
    sending: null as { f: number; b: number; text: string; kind: Kind } | null,
    testOpen: new Set<string>(),
    manifestN: 0,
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
    modal: null as null | "help" | "edit" | "lightbox" | "pr",
    /** Fenêtre « Créer la PR » : aperçu (lr create-pr --dry-run), puis résultat. */
    pr: null as { preview: PrPreview | null; error: string | null; created: PrCreated | null } | null,
    /** Branche disparue : branches locales proposées (chargées à la demande). */
    link: null as { list: LinkCandidates | null; error: string | null } | null,
    /** Une décision humaine (approuver, relancer, rattacher, créer la PR) est en cours. */
    acting: false,
    /** Élément qui avait le focus à l'ouverture de « Créer la PR ». */
    prReturn: null as HTMLElement | null,
    /** Zoom sur une capture : ses images (avant, après) et celle affichée. */
    lightbox: null as { shots: LightboxShot[]; i: number } | null,
    arch: { mode: "changes" as DiagramMode, zoom: new Map(), sel: null } as ArchState,
    /** Fil courant de la navigation n / p dans la vue d'ensemble et l'architecture. */
    tcur: null as number | null,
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
      const msg = (e as Error).message;
      // Revue importée d'une autre machine : ses commits n'ont pas encore été récupérés.
      const title = msg.startsWith("Les commits de cette revue sont absents") ? "Commits absents" : "Revue introuvable";
      $("#body")!.innerHTML = `<div class="empty"><h3>${title}</h3>${esc(msg)}<p><a href="${base}">Retour à la liste</a></p></div>`;
      $("#top")!.innerHTML = "";
      return;
    }
    S.stale = false;
    S.sending = null;
    if (S.tab === null) S.tab = defaultTab(!!S.data.manifest);
    if (S.arch.sel && !targetExists(S.data.manifest?.current.data, S.arch.sel)) S.arch.sel = null;
    // Une nouvelle version du manifeste renumérote les symboles : les panneaux ouverts se referment.
    const mn = S.data.manifest?.current.n ?? 0;
    if (mn !== S.manifestN) {
      S.manifestN = mn;
      S.symOpen.clear();
      S.symAt.clear();
      S.testOpen.clear();
    }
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
        items: [],
        pair: new Map(),
        wcache: same ? old!.wcache : new Map(),
        hcache: same ? old!.hcache : new Map(),
        rows: same ? old!.rows : [],
        full: same ? old!.full : (fullCache.get(`${f.path}@${f.newBlob}`) ?? null),
        expanded: same ? old!.expanded : new Set(),
        anchors: new Map(),
        outside: [],
        syms: new Map(),
        cover: new Map(),
      };
      build(fs);
      return fs;
    });
    if (S.since && !S.data.since) S.since = false;
    if (first) {
      layout();
      S.panel = S.wide;
      S.view = app.clientWidth >= 1300 ? "split" : "unified";
      const vis = visibleFiles();
      if (vis[0]) S.curFile = vis[0].idx;
      const first = vis.find((fs) => !S.collapsed.has(fs.f.path));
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
    // Mêmes lignes qu'avant (rechargement sans changement du fichier) : la coloration reste valable.
    const unchanged = fs.rows.length === rows.length && rows.every((r, k) => r.t === fs.rows[k]!.t && r.text === fs.rows[k]!.text);
    fs.rows = rows;
    fs.items = items;
    fs.pair = pair;
    if (!unchanged) {
      fs.wcache = new Map();
      fs.hcache = new Map();
      // Les lignes ont bougé : un panneau ouvert depuis une ligne revient sous la première ligne de son symbole.
      for (const [k, at] of S.symAt) if (at.f === fs.idx) S.symAt.delete(k);
    }
    placeThreads(fs);
    placeSymbols(fs);
  }

  /** Pastille de chaque symbole déclaré du fichier : sur sa première ligne affichée (côté nouveau). */
  function placeSymbols(fs: FileState) {
    fs.syms = new Map();
    fs.cover = new Map();
    const mv = S.data?.manifest ?? null;
    if (!mv || fs.f.status === "deleted") return;
    const rowOfLine = new Map<number, number>();
    fs.rows.forEach((r, i) => {
      if (r.t !== "-" && r.n !== null && !rowOfLine.has(r.n)) rowOfLine.set(r.n, i);
    });
    const shown = [...rowOfLine.keys()];
    for (const k of symbolsIn(mv, fs.f.path)) {
      const line = pillLine(mv.symbols[k]!, shown);
      if (line === null) continue;
      const i = rowOfLine.get(line)!;
      fs.syms.set(i, [...(fs.syms.get(i) ?? []), k]);
      const p = mv.symbols[k]!;
      for (const n of shown) {
        if (n < p.start || n > p.end) continue;
        const r = rowOfLine.get(n)!;
        fs.cover.set(r, [...(fs.cover.get(r) ?? []), k]);
      }
    }
    // Symboles imbriqués (méthode dans une classe) : le plus petit d'abord.
    const size = (k: number) => mv.symbols[k]!.end - mv.symbols[k]!.start;
    for (const ks of fs.cover.values()) ks.sort((a, b) => size(a) - size(b));
  }

  /** Symbole dont une ligne montre les tests : le plus petit qui en a, sinon le plus petit. */
  function coverSym(fs: FileState, i: number): number | null {
    const ks = fs.cover.get(i);
    if (!ks?.length) return null;
    const syms = S.data!.manifest!.current.data.symbols!;
    return ks.find((k) => syms[k]!.tests.length) ?? ks[0]!;
  }

  /** Pastille « n tests » d'une ligne, visible au survol (comme le « + » pour commenter). */
  function coverHTML(fs: FileState, i: number) {
    const k = coverSym(fs, i);
    if (k === null) return "";
    const s = S.data!.manifest!.current.data.symbols![k]!;
    const at = S.symAt.get(k);
    const on = S.symOpen.has(k) && !!at && at.f === fs.idx && at.i === i;
    return `<button class="addt${s.tests.length ? "" : " none"}${on ? " on" : ""}" data-act="sym-at" data-f="${fs.idx}" data-i="${i}" title="Tests de ${esc(s.name)}">${ICON_T}${testsLabel(s.tests.length)}</button>`;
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
    if (changed && S.tab === "code") {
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

  /** Regroupement affiché : par composant seulement si le manifeste a des composants. */
  const mode = (): CodeMode => effectiveMode(S.mode, S.data?.codeGroups ?? null);

  /** Regroupement en vigueur : celui de la vue, plus les tests masqués modifiés depuis ma revue en mode « Depuis ma revue ». */
  const grouping = () => withFreshTests(S.data!, S.since ? new Set(S.files.filter((fs) => fs.f.hasFresh).map((fs) => fs.f.path)) : null);

  /** Sections de l'onglet Code dans l'ordre affiché (un groupe par composant, ou une seule par fichier). */
  function sections(): { id: string | null | undefined; files: FileState[] }[] {
    const q = S.filter.toLowerCase();
    const vis = S.files.filter((fs) => (!S.since || fs.f.hasFresh) && (!q || fs.f.path.toLowerCase().includes(q)));
    if (!S.data) return [{ id: undefined, files: vis }];
    const byPath = new Map(vis.map((fs) => [fs.f.path, fs]));
    return codeSections(grouping(), mode(), [...byPath.keys()]).map((sec) => ({ id: sec.id, files: sec.paths.map((p) => byPath.get(p)!) }));
  }

  /** Fichiers affichés, dans l'ordre de l'écran : la navigation clavier le suit. */
  function visibleFiles() {
    return sections().flatMap((sec) => sec.files);
  }

  /** Le fichier est affiché dans le diff du mode courant (un test lu depuis ses symboles ne l'est pas par composant). */
  const shownInDiff = (path: string) => S.files.some((fs) => fs.f.path === path) && (!S.data || fileShownIn(grouping(), mode(), path));

  /** Symboles dont la pastille est affichée (fichier visible dans ce mode, ligne présente). */
  function placedSymbols() {
    const out = new Set<number>();
    for (const fs of S.files) if (shownInDiff(fs.f.path)) for (const ks of fs.syms.values()) ks.forEach((k) => out.add(k));
    return out;
  }

  /**
   * Fil affiché dans le panneau d'un test : sur la plage d'un test déclaré, quand le fichier de test
   * n'est pas affiché dans le diff (masqué par composant, ou inchangé) et que la pastille du symbole l'est.
   */
  function panelSpot(t: ThreadView, placed = placedSymbols()) {
    const at = testOfThread(S.data?.manifest ?? null, t);
    return at && !shownInDiff(t.pos.path) && placed.has(at.sym) ? at : null;
  }

  /** Onglet affiché au dernier render() : on garde le défilement tant qu'il ne change pas. */
  let shownTab: Tab | null = null;

  function render() {
    if (!S.data || !S.tab) return;
    renderTop();
    const body = $("#body")!;
    const restore = S.tab === shownTab && (S.tab === "overview" || S.tab === "architecture") ? docScroll() : null;
    // Déjà sur le code : on garde l'arbre, le diff et leur défilement, seuls les fichiers changés sont refaits.
    const reuse = S.tab === "code" && shownTab === "code" && !!diffEl?.isConnected;
    shownTab = S.tab;
    if (S.tab === "activity") {
      diffEl = null;
      body.innerHTML = `<div class="activity" id="activity"></div>`;
      renderActivity();
      $("#status")!.hidden = true;
    } else if (S.tab === "overview" || S.tab === "architecture") {
      diffEl = null;
      body.innerHTML =
        S.tab === "architecture"
          ? `<div class="arch"><div class="doc" id="doc"></div><aside class="panel apanel" id="apanel" hidden></aside></div>`
          : `<div class="doc" id="doc"></div>`;
      renderDoc();
      restore?.();
      $("#status")!.hidden = false;
      renderStatus();
    } else if (reuse) {
      $("#status")!.hidden = false;
      renderTree();
      renderDiff();
      renderPanel();
      renderStatus();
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
    const arch = ARCH_PILL[s.architecture.state];
    const pills = [
      d.review.state === "closed" ? '<span class="pill">fermée</span>' : "",
      s.needsHuman ? `<button class="pill k-warn" data-act="tab" data-tab="activity" title="${esc(s.needsHuman)}">arbitrage nécessaire</button>` : "",
      shownReady(s) ? '<button class="pill k-ok" data-act="tab" data-tab="activity" title="Créer la PR depuis l\'onglet Activité">prête pour la PR</button>' : "",
      alertPillsHTML(d),
      arch
        ? `<button class="pill ${arch[0]}" data-act="tab" data-tab="architecture" title="Revue d'architecture${s.architecture.by.length ? ` : ${esc(s.architecture.by.join(", "))}` : ""}">${arch[1]}</button>`
        : "",
    ].join("");
    const openOn = (tab: "overview" | "architecture") => threads().filter((t) => t.target && !t.draft && t.status !== "resolved" && targetTab(t.target) === tab).length;
    const tabBtn = (k: Tab, label: string, extra: string) =>
      `<button class="tab${S.tab === k ? " on" : ""}" data-act="tab" data-tab="${k}">${label}${extra ? ` <span class="mut">${extra}</span>` : ""}</button>`;
    const cnt = (n: number) => (n ? `${ICON_C}${n}` : "");
    $("#top")!.innerHTML = `<div class="t1"><a class="logo" href="#/" title="Projets" aria-label="Projets"></a><a class="crumb" href="${base}" title="Revues du projet">${esc(ctx.projectName)}</a><span class="mut crumb-sep">/</span>
      <span class="ttl" title="${esc(d.review.title)}">${esc(d.review.title)} <span class="mut">#${d.review.id}</span></span>
      <span class="br">${esc(d.review.base)}</span><span class="mut arrow">←</span><span class="br">${esc(d.review.head)}</span>${pills}
      <span class="sp"></span>${participantChipsHTML(d)}
      <button class="btn pri" data-act="send" ${d.review.state === "closed" ? 'disabled title="La revue est fermée : rouvrez-la pour envoyer."' : ""}>${esc(plan().label)}${d.drafts ? ` <span class="cnt">${d.drafts}</span>` : ""}</button></div>
    <div class="t2">
      <div class="tabs">${tabBtn("overview", "Vue d'ensemble", cnt(openOn("overview")))}${tabBtn("architecture", "Architecture", cnt(openOn("architecture")))}${tabBtn("code", "Code", String(tot))}${tabBtn(
        "activity",
        "Activité",
        `<span class="tx">round </span>${s.round}/${s.maxRounds}`,
      )}</div>
      ${
        S.tab === "code"
          ? `<button class="sw${S.since ? " on" : ""}" data-act="since" ${d.since ? "" : "disabled"} title="${d.since ? "N'afficher que ce qui a changé depuis votre dernière revue" : "Disponible après votre première revue, quand de nouveaux commits arrivent"}"><i></i>Depuis ma revue${d.since ? ` <span class="mut">· ${plural(d.since.commits, "commit")}</span>` : ""}</button>
      ${
        d.codeGroups
          ? `<div class="seg" role="group" aria-label="Regroupement des fichiers"><button data-act="code-mode" data-mode="components" class="${mode() === "components" ? "on" : ""}" title="Dans l'ordre des composants du manifeste">Par composant</button><button data-act="code-mode" data-mode="files" class="${mode() === "files" ? "on" : ""}" title="Tous les fichiers, dans l'ordre du diff">Par fichier</button></div>`
          : ""
      }
      <span class="sp"></span>
      <div class="seg"><button data-act="view" data-v="unified" class="${S.view === "unified" ? "on" : ""}">Unifié</button><button data-act="view" data-v="split" class="${S.view === "split" ? "on" : ""}">Côte à côte</button></div>
      <button class="ib${S.wrap ? " on" : ""}" data-act="wrap" title="Retour à la ligne (w)">↵</button>
      <span class="prog">${nv}/${tot} vus<span class="bar"><i style="width:${tot ? (nv / tot) * 100 : 0}%"></i></span></span>
      <button class="ib${S.panel ? " on" : ""}" data-act="panel" title="Liste des commentaires">${ICON_C} ${openCount()}</button>
      <button class="ib" data-act="help" title="Raccourcis clavier (?)">?</button>`
          : `<span class="sp"></span><span class="mut" style="font-size:11.5px">révision ${s.revision} · ${plural(d.commits.length, "commit")}</span>${
              S.tab === "activity" ? "" : '<button class="ib" data-act="help" title="Raccourcis clavier (?)">?</button>'
            }`
      }
    </div>`;
  }

  function renderTree() {
    const tree = $("#tree");
    if (!tree) return;
    let h = "";
    for (const sec of sections()) {
      let last: string | null = null;
      if (sec.id !== undefined) {
        h += `<button class="tgrp" data-act="goto-grp" data-id="${esc(sec.id ?? "")}" title="Aller au groupe"><span class="tgn">${esc(groupName(sec.id))}</span><span class="mut">${sec.files.length}</span></button>`;
      }
      for (const fs of sec.files) {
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
    }
    const hidden = mode() === "components" ? grouping().hiddenTests : [];
    if (hidden.length) {
      h += `<div class="tgrp static" title="Toutes leurs lignes modifiées sont dans des tests déclarés : ouvrez les pastilles « n tests » des symboles"><span class="tgn">Tests lus depuis leurs symboles</span><span class="mut">${hidden.length}</span></div>`;
      h += hidden
        .map((p) => `<button class="tf thid" data-act="ref-file" data-path="${esc(p)}" title="${esc(p)} · ouvre l'affichage par fichier"><span class="ck"></span><span class="tn">${esc(p.split("/").pop()!)}</span></button>`)
        .join("");
    }
    tree.innerHTML = h || '<div class="pempty">Aucun fichier</div>';
  }

  function groupName(id: string | null) {
    if (id === null) return "Hors composants";
    return S.data?.manifest?.current.data.components?.find((c) => c.id === id)?.name ?? id;
  }

  /** En-tête d'un groupe du mode Par composant. */
  function groupHeadHTML(id: string | null, shown: number) {
    const d = S.data!;
    // Regroupement en vigueur : en « Depuis ma revue », les tests remis dans Hors composants comptent aussi.
    const groups = grouping().codeGroups;
    const total = id === null ? (groups?.find((g) => g.id === null)?.files.length ?? shown) : groupPaths(groups, id).length;
    const count = `<span class="mut">${shown < total ? `${shown} / ${total} fichiers` : plural(total, "fichier")}</span>`;
    if (id === null) {
      return `<div class="cgroup out" data-grp=""><div class="cgh"><b>Hors composants</b>${count}</div>
        <div class="cgd">Fichiers qui ne correspondent à aucun composant (configuration, suppressions…) et tests dont des lignes modifiées ne sont dans aucun test déclaré.</div></div>`;
    }
    const comps = d.manifest?.current.data.components ?? [];
    const k = comps.findIndex((c) => c.id === id);
    const c = comps[k];
    if (!c) return "";
    const changed = d.manifest!.changedComponents.includes(id)
      ? '<span class="pill k-warn" title="Un de ses fichiers a changé depuis l\'envoi du manifeste">modifié depuis la description</span>'
      : "";
    return `<div class="cgroup" data-grp="${esc(id)}"><div class="cgh"><span class="mut">${k + 1}</span><b>${esc(c.name)}</b>${statusPill(c.status)}${changed}${count}
      <span class="sp"></span><button class="lk" data-act="ref-comp" data-id="${esc(id)}" title="Voir le composant dans l'architecture">Architecture ↗</button></div></div>`;
  }

  function renderDiff() {
    if (!diffEl) return;
    diffEl.classList.toggle("wrap", S.wrap);
    const blocks: [string, string][] = [];
    for (const sec of sections()) {
      const head = sec.id !== undefined ? groupHeadHTML(sec.id, sec.files.length) : "";
      if (head) blocks.push([`g:${sec.id ?? ""}`, head]);
      for (const fs of sec.files) blocks.push([`f:${fs.idx}`, fileHTML(fs)]);
    }
    if (!S.files.length) blocks.push(["empty", '<div class="empty"><h3>Aucune différence</h3>La branche relue ne change aucun fichier par rapport à la base.</div>']);
    else if (!blocks.length) blocks.push(["empty", '<div class="empty">Aucun fichier ne correspond.</div>']);
    let h = "";
    const placed = placedSymbols();
    const lined = threads().filter((t) => !t.target && !panelSpot(t, placed));
    const hiddenThreads = lined.filter((t) => !t.pos.missing && !shownInDiff(t.pos.path));
    const hidden = mode() === "components" ? grouping().hiddenTests : [];
    if (hidden.length) {
      h += `<div class="hnote">${plural(hidden.length, "fichier de test masqué", "fichiers de test masqués")}, à lire depuis les pastilles « n tests » des symboles :
        ${hidden.map((p) => `<button class="ref rf" data-act="ref-file" data-path="${esc(p)}" title="Ouvrir dans l'affichage par fichier">${esc(p)}</button>`).join("")}
        <button class="lnk" data-act="code-mode" data-mode="files">Afficher par fichier</button></div>`;
    }
    if (hiddenThreads.length) {
      h += `<div class="outside"><div class="olabel">Fils sur des tests lus depuis leurs symboles, hors des tests déclarés</div>${hiddenThreads.map((t) => threadHTML(t)).join("")}</div>`;
    }
    const missing = lined.filter((t) => t.pos.missing);
    if (missing.length) {
      h += `<div class="outside"><div class="olabel">Fils sur des fichiers qui ne font plus partie du diff</div>${missing.map((t) => threadHTML(t)).join("")}</div>`;
    }
    if (h) blocks.push(["tail", `<div class="dtail">${h}</div>`]);
    patchDiff(diffEl, blocks);
    syncSel();
  }

  /**
   * Diff affiché : un élément par bloc (en-tête de groupe, fichier, notes de fin), avec le HTML qui l'a
   * produit. Un rendu ne remplace que les blocs dont le HTML a changé : cocher « Vu » ou ouvrir un
   * commentaire ne reconstruit qu'un fichier, pas les milliers de lignes des autres.
   */
  let shownBlocks: { box: HTMLElement; list: { key: string; html: string; el: Element }[] } | null = null;
  function patchDiff(box: HTMLElement, blocks: [string, string][]) {
    const prev = shownBlocks?.box === box ? shownBlocks.list : null;
    const sameKeys = !!prev && prev.length === blocks.length && prev.every((b, i) => b.key === blocks[i]![0] && b.el.parentNode === box);
    if (!sameKeys) {
      box.innerHTML = blocks.map((b) => b[1]).join("");
      const els = [...box.children];
      shownBlocks = { box, list: blocks.map(([key, html], i) => ({ key, html, el: els[i]! })) };
      return;
    }
    const tpl = document.createElement("template");
    blocks.forEach(([, html], i) => {
      const b = prev![i]!;
      if (b.html === html) return;
      tpl.innerHTML = html;
      const el = tpl.content.firstElementChild;
      if (!el) return;
      b.el.replaceWith(el);
      b.el = el;
      b.html = html;
    });
  }

  /* ---------- symboles et tests déclarés ---------- */

  /** Code des fichiers de test, par tête de révision et chemin : null si le fichier est illisible. */
  const testCode = new Map<string, string[] | null>();
  const testKey = (path: string) => `${S.data!.review.revisions.at(-1)!.head}:${path}`;

  async function loadTestCode(path: string) {
    const key = testKey(path);
    if (testCode.has(key)) return;
    const fs = S.files.find((x) => x.f.path === path && x.f.status !== "deleted");
    try {
      if (fs) {
        await loadFull(fs);
        testCode.set(key, fs.full);
      } else testCode.set(key, (await api.file(id, path, "new", shownRevision())).lines);
    } catch {
      testCode.set(key, null);
    }
  }

  function pillsHTML(fs: FileState, i: number) {
    const ks = fs.syms.get(i);
    const mv = S.data?.manifest;
    if (!ks || !mv) return "";
    const placed = placedSymbols();
    return ks
      .map((k) => {
        const s = mv.current.data.symbols![k]!;
        const p = mv.symbols[k]!;
        const n = threads().filter((t) => !t.target && t.status !== "resolved" && panelSpot(t, placed)?.sym === k).length;
        const title = `${s.name} : résumé et tests${p.outdated ? " · le code du symbole a changé depuis la description" : ""}`;
        return `<button class="sympill${s.tests.length ? "" : " none"}${p.outdated ? " old" : ""}${S.symOpen.has(k) ? " on" : ""}" data-act="sym" data-sym="${k}" title="${esc(title)}" aria-expanded="${S.symOpen.has(k)}">${p.outdated ? "≈ " : ""}${testsLabel(s.tests.length)}${n ? ` ${ICON_C}${n}` : ""}</button>`;
      })
      .join("");
  }

  function symPanelHTML(k: number) {
    const mv = S.data!.manifest!;
    const s = mv.current.data.symbols![k]!;
    const p = mv.symbols[k]!;
    const placed = placedSymbols();
    const tests = s.tests.map((t, j) => {
      const tp = p.tests[j]!;
      const key = `${k}:${j}`;
      const open = S.testOpen.has(key);
      const inDiff = S.files.some((x) => x.f.path === tp.path && x.f.status !== "deleted");
      const loc = inDiff
        ? `<button class="ref rf" data-act="ref-file" data-path="${esc(tp.path)}" data-line="${tp.start}" title="Ouvrir dans le diff">${esc(placeOf(tp))}</button>`
        : `<code class="ref" title="Fichier inchangé par cette revue">${esc(placeOf(tp))}</code>`;
      const list = threads().filter((t) => {
        const at = panelSpot(t, placed);
        return at?.sym === k && at.test === j;
      });
      const c = S.composer;
      const composing = !!c?.test && c.editId === undefined && c.test.key === key;
      return `<div class="stest"><div class="sth"><button class="stname" data-act="test-code" data-key="${key}" aria-expanded="${open}" title="${open ? "Replier le code" : "Voir le code du test"}"><span class="chev">${open ? "▾" : "▸"}</span>${esc(t.name)}</button>
          ${loc}${tp.outdated ? '<span class="pill" title="Le code du test a changé depuis la description">code modifié depuis</span>' : ""}
          <span class="sp"></span><button class="btn sm" data-act="test-comment" data-key="${key}">${ICON_C} Commenter ce test</button></div>
        ${t.explanation ? `<div class="desc">${md(t.explanation)}</div>` : ""}
        ${open ? testCodeHTML(tp) : ""}${list.map(threadHTML).join("")}${composing ? composerHTML() : ""}</div>`;
    });
    return `<div class="sympanel" data-sympanel="${k}"><div class="sph"><b class="mono">${esc(s.name)}</b><span class="mut mono">${esc(placeOf(p))}</span>
        ${p.outdated ? '<span class="pill" title="Le code du symbole a changé depuis l\'envoi du manifeste">code modifié depuis la description</span>' : ""}
        <span class="sp"></span><button class="x" data-act="sym" data-sym="${k}" aria-label="Fermer">✕</button></div>
      ${s.summary ? `<div class="desc ssum">${md(s.summary)}</div>` : ""}
      <div class="stl">${testsLabel(s.tests.length)}</div>
      ${tests.join("") || '<div class="stest mut">Le manifeste ne rattache aucun test à ce symbole.</div>'}</div>`;
  }

  /** Lignes start..end d'un test, colorées ; les lignes ajoutées par la revue sont marquées. */
  function testCodeHTML(p: LinePosition) {
    const lines = testCode.get(testKey(p.path));
    if (lines === undefined) return '<div class="tcode tmsg">Chargement…</div>';
    if (lines === null) return `<div class="tcode tmsg err">Impossible de lire ${esc(p.path)} dans la révision affichée.</div>`;
    const fs = S.files.find((x) => x.f.path === p.path && x.f.status !== "deleted");
    const added = new Set(fs ? fs.f.hunks.flatMap((h) => h.lines.filter((l) => l.t === "+").map((l) => l.n!)) : []);
    let h = "";
    for (let n = p.start; n <= Math.min(p.end, lines.length); n++) {
      h += `<div class="tl${added.has(n) ? " add" : ""}"><span class="ln">${n}</span><span class="code">${hl(lines[n - 1] ?? "", p.path, null)}</span></div>`;
    }
    return `<div class="tcode">${h || '<div class="tmsg">Plage vide.</div>'}</div>`;
  }

  async function toggleTestCode(key: string) {
    if (S.testOpen.has(key)) {
      S.testOpen.delete(key);
      return renderDiff();
    }
    S.testOpen.add(key);
    const [k, j] = key.split(":").map(Number) as [number, number];
    const tp = S.data?.manifest?.symbols[k]?.tests[j];
    if (!tp) return;
    renderDiff();
    await loadTestCode(tp.path);
    renderDiff();
  }

  function openTestComposer(key: string) {
    if (S.data?.review.state === "closed") return toast("La revue est fermée.", true);
    const [k, j] = key.split(":").map(Number) as [number, number];
    const tp = S.data?.manifest?.symbols[k]?.tests[j];
    if (!tp) return;
    S.symOpen.add(k);
    S.composer = { f: -1, a: -1, b: -1, kind: S.lastKind, text: "", sugg: null, quote: "", test: { key, path: tp.path, start: tp.start, end: tp.end } };
    S.sel = null;
    S.reply = null;
    renderDiff();
    focusComposer(false);
  }

  function setMode(m: CodeMode) {
    S.mode = m;
    saveCodeMode(m);
    const cur = S.cur ? S.files[S.cur.f] : undefined;
    render();
    // L'ordre change : on garde la ligne courante en vue si son fichier reste affiché.
    if (cur && shownInDiff(cur.f.path)) scrollToEl(curEl(), 80, true);
  }

  /** « Lire le code » d'un composant : le mode Par composant, sur l'en-tête de son groupe. */
  function gotoGroup(gid: string | null) {
    const sec = sections().find((x) => x.id === gid);
    const fs = sec?.files[0];
    if (!fs || !diffEl) return;
    gotoFile(fs.idx);
    const head = [...diffEl.querySelectorAll<HTMLElement>(".cgroup")].find((x) => (x.dataset.grp || null) === gid);
    if (head) diffEl.scrollTop = head.offsetTop;
  }

  function readComponent(cid: string) {
    const d = S.data!;
    const paths = componentPaths(d, cid);
    if (!paths.length) return toast("Aucun fichier du diff ne correspond à ce composant.");
    if (!d.codeGroups) return gotoCode(paths[0]!);
    // Choix de la session, sans changer celui enregistré : le lien demande explicitement ce groupe.
    S.mode = "components";
    S.filter = "";
    if (S.since && !paths.some((p) => S.files.find((x) => x.f.path === p)?.f.hasFresh)) S.since = false;
    go("code");
    render();
    gotoGroup(cid);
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
        // Un fichier nouveau ou supprimé n'a qu'un côté : il prend toute la largeur, même en côte à côte.
        const oneSide = f.status === "added" || f.status === "deleted";
        body = outside + (S.view === "split" && !oneSide ? splitBody(fs) : unifiedBody(fs));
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
    // « sel » et « cur » sont posées par syncSel après le rendu : le HTML d'un fichier ne change pas quand le curseur bouge.
    let s = "";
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
  function hlRow(fs: FileState, i: number) {
    let h = fs.hcache.get(i);
    if (h === undefined) fs.hcache.set(i, (h = hl(fs.rows[i]!.text, fs.f.path, wr(fs, i))));
    return h;
  }
  function rowU(fs: FileState, i: number) {
    const r = fs.rows[i]!;
    return `<div class="row ${tk(r)}${rcls(fs, i)}" data-f="${fs.idx}" data-i="${i}"><div class="g">${r.o ?? ""}</div><div class="g">${r.n ?? ""}</div><div class="sg">${r.t === "+" ? "+" : r.t === "-" ? "−" : ""}</div><div class="code"><span class="addc" title="Commenter · glisser pour une plage">+</span>${hlRow(fs, i)}${pillsHTML(fs, i)}</div>${r.t === "-" ? "" : coverHTML(fs, i)}</div>`;
  }
  function side(fs: FileState, i: number | undefined, sd: "L" | "R") {
    if (i === undefined) return `<div class="side ${sd} blank"></div>`;
    const r = fs.rows[i]!;
    const num = sd === "L" ? r.o : r.n;
    return `<div class="side ${sd} ${tk(r)}${rcls(fs, i)}" data-f="${fs.idx}" data-i="${i}"><div class="g">${num ?? ""}</div><div class="code"><span class="addc">+</span>${hlRow(fs, i)}${sd === "R" ? pillsHTML(fs, i) : ""}</div>${sd === "R" ? coverHTML(fs, i) : ""}</div>`;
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
      for (const k of S.symOpen) {
        const at = S.symAt.get(k);
        if (at ? at.f === fs.idx && at.i === i : !!fs.syms.get(i)?.includes(k)) h += symPanelHTML(k);
      }
      for (const t of fs.anchors.get(i) ?? []) h += threadHTML(t);
      if (c && c.editId === undefined && c.f === fs.idx && c.b === i) h += composerHTML();
      const p = S.sending;
      if (p && p.f === fs.idx && p.b === i) {
        h += `<div class="thread draft sending"><div class="msg"><div class="who">${who(me())}<span class="pill k-${p.kind}">${KIND_LABEL[p.kind]}</span><span class="when">Ajout…</span></div><div class="body">${md(p.text)}</div></div></div>`;
      }
    }
    return h;
  }

  /** Un ancien « Détail » ou « Bien vu » se modifie comme une suggestion : ces types ne se créent plus. */
  const editableKind = (k: Kind): Kind => (KIND_ORDER.includes(k) ? k : "suggest");

  const manifestData = () => S.data?.manifest?.current.data ?? null;
  const tui = (): ThreadUi => ({
    me: me(),
    isAuthor: isAuthor(),
    reviewOpen: S.data!.review.state === "open",
    reply: S.reply,
    shown: S.shown,
    manifest: manifestData(),
    editId: S.composer?.editId,
    composer: composerHTML,
  });
  const threadHTML = (t: ThreadView) => renderThread(t, tui());

  function composerHTML() {
    const c = S.composer!;
    if (c.target) return renderComposer(c, me(), targetShort(c.target, manifestData()), null);
    // Test déclaré (ou fichier hors du diff) : pas de proposition de code, faute de lignes affichées à remplacer.
    if (c.test) return renderComposer(c, me(), `${c.test.path.split("/").pop()!} · ${lineLabel({ ...c.test, side: "new" })}`, null);
    const fs = S.files[c.f]!;
    const pos = c.pos ?? selToInput(fs, c.a, c.b);
    return renderComposer(c, me(), `${fs.f.path.split("/").pop()!} · ${lineLabel(pos)}`, lineLabel(pos));
  }

  /* ---------- vue d'ensemble et architecture ---------- */

  /** Fils d'un bloc du manifeste, suivis du formulaire s'il est ouvert sur ce bloc. */
  function blockHTML(target: ThreadTarget) {
    // Un fil dont la cible a disparu (point d'attention supprimé ou déplacé) va dans la section des
    // blocs disparus, pas sous le bloc qui occupe maintenant le même indice.
    const list = threadsOn(threads(), target).filter((t) => !t.pos.missing);
    const c = S.composer;
    const composing = !!c?.target && c.editId === undefined && sameTarget(c.target, target);
    if (!list.length && !composing) return "";
    return `<div class="tblock">${list.map(threadHTML).join("")}${composing ? composerHTML() : ""}</div>`;
  }

  function missingHTML(tab: "overview" | "architecture") {
    const list = threads().filter((t) => t.target && t.pos.missing && targetTab(t.target) === tab);
    if (!list.length) return "";
    return `<section class="card"><h2>Fils sur des blocs absents du manifeste courant</h2><div class="tblock">${list.map(threadHTML).join("")}</div></section>`;
  }

  const bctx = (): BlockCtx => ({
    view: S.data!,
    manifest: S.data!.manifest!,
    block: blockHTML,
    missing: missingHTML,
    mediaUrl: (mid) => api.mediaUrl(id, mid),
  });

  /** Capture le défilement de l'onglet (page, schémas, panneau) et renvoie de quoi le rétablir. */
  function docScroll(): () => void {
    const top = $("#doc")?.scrollTop ?? 0;
    const sel = S.arch.sel ? targetKey(S.arch.sel) : "";
    const ptop = $("#apanel .pbody")?.scrollTop ?? 0;
    const boxes = new Map([...app.querySelectorAll<HTMLElement>("[data-dgbox]")].map((b) => [b.dataset.dgbox!, [b.scrollLeft, b.scrollTop]]));
    return () => {
      const doc = $("#doc");
      if (doc) doc.scrollTop = top;
      const pb = $("#apanel .pbody");
      if (pb && sel === (S.arch.sel ? targetKey(S.arch.sel) : "")) pb.scrollTop = ptop;
      app.querySelectorAll<HTMLElement>("[data-dgbox]").forEach((b) => {
        const v = boxes.get(b.dataset.dgbox!);
        if (v) [b.scrollLeft, b.scrollTop] = v as [number, number];
      });
    };
  }

  function renderDoc() {
    const doc = $("#doc");
    if (!doc || !S.data) return;
    const restore = docScroll();
    if (!S.data.manifest) doc.innerHTML = noManifestHTML(id, S.tab === "architecture" ? "L'architecture (composants et schémas)" : "La vue d'ensemble");
    else if (S.tab === "overview") doc.innerHTML = overviewHTML(bctx());
    else doc.innerHTML = architectureHTML(bctx(), S.arch);
    renderArchPanel();
    restore();
  }

  function renderArchPanel() {
    const p = $("#apanel");
    if (!p) return;
    const html = S.data?.manifest && S.arch.sel ? archPanelHTML(bctx(), S.arch.sel) : "";
    p.hidden = !html;
    p.classList.toggle("float", !S.wide);
    p.innerHTML = html;
  }

  /** Après une action sur un fil : redessine l'onglet courant. */
  function renderMain() {
    if (S.tab === "code") renderDiff();
    else if (S.tab === "overview" || S.tab === "architecture") renderDoc();
    else if (S.tab === "activity") renderActivity();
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
    const m = manifestData();
    const item = (t: ThreadView) => {
      const first = t.comments[0];
      return `<button class="pitem${t.status === "resolved" ? " isres" : ""}" data-act="jump" data-tid="${t.id}"><div class="r1">${avatar(t.author, true)}<b>${esc(t.author.name)}</b>
        <span class="pill k-${t.kind}">${KIND_LABEL[t.kind]}</span><span class="mut${t.target ? "" : " mono"}">${esc(placeLabel(t, m))}</span>
        ${t.draft ? '<span class="pill k-warn">brouillon</span>' : t.status !== "open" ? `<span class="pill ${STATUS_CLASS[t.status]}">${STATUS_LABEL[t.status]}</span>` : ""}</div>
        <div class="ex">${md(first?.body ?? "")}</div>${t.comments.length > 1 ? `<div class="mut" style="font-size:11px;margin-top:2px">${plural(t.comments.length - 1, "réponse")}</div>` : ""}</button>`;
    };
    // Fils ciblés d'abord, dans l'ordre des blocs du manifeste, puis les fichiers.
    for (const [tab, label] of [["overview", "Vue d'ensemble"], ["architecture", "Architecture"]] as const) {
      const group = list.filter((t) => t.target && targetTab(t.target) === tab).sort((a, b) => targetOrder(a.target!, m) - targetOrder(b.target!, m) || a.id - b.id);
      if (group.length) h += `<div class="pgroup sans">${label}</div>${group.map(item).join("")}`;
    }
    const lined = list.filter((t) => !t.target);
    const paths = [...new Set(lined.map((t) => t.pos.path))].sort();
    for (const path of paths) {
      h += `<div class="pgroup">${esc(path)}</div>`;
      h += lined.filter((x) => x.pos.path === path).sort((a, b) => a.pos.start - b.pos.start).map(item).join("");
    }
    const d = S.data!;
    p.innerHTML = `<div class="ph"><b>Commentaires</b><span class="sp"></span>${S.wide ? "" : '<button class="x" data-act="panel" aria-label="Fermer">✕</button>'}</div>
      <div class="ptabs">${tabs.map(([k, l, a]) => `<button class="ptab${S.panelTab === k ? " on" : ""}" data-act="ptab" data-k="${k}">${l} ${a.length}</button>`).join("")}</div>
      <div class="plist">${h || '<div class="pempty">Rien ici.<br>Cliquez un numéro de ligne pour commenter.</div>'}</div>
      <div class="pfoot"><button class="btn pri full" data-act="send" ${d.review.state === "closed" ? 'disabled title="La revue est fermée : rouvrez-la pour envoyer."' : ""}>${esc(plan().label)}${d.drafts ? ` · ${d.drafts}` : ""}</button></div>`;
  }

  function renderStatus() {
    const st = $("#status");
    if (!st) return;
    if (S.tab === "overview" || S.tab === "architecture") {
      const t = S.tcur !== null ? threads().find((x) => x.id === S.tcur) : undefined;
      // Compté sur les données : sur l'architecture, les fils ne sont dans le DOM que panneau ouvert.
      const tab = S.tab;
      const n = threads().filter((x) => x.target && targetTab(x.target) === tab).length;
      st.innerHTML = `<span><kbd>n</kbd><kbd>p</kbd> fil suivant / précédent</span>${S.tab === "architecture" ? "<span><kbd>Esc</kbd> fermer le panneau</span>" : ""}<span><kbd>?</kbd> aide</span>
        <span class="sp"></span><span>${t ? `T${t.id} · ${esc(placeLabel(t, manifestData()))}` : plural(n, "fil")}</span>`;
      return;
    }
    if (S.tab !== "code") return;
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

  function syncSel() {
    diffEl?.querySelectorAll<HTMLElement>("[data-i]").forEach((el) => {
      const f = Number(el.dataset.f);
      const i = Number(el.dataset.i);
      el.classList.toggle("sel", inSel(f, i));
      el.classList.toggle("cur", !!S.cur && S.cur.f === f && S.cur.i === i);
    });
  }

  function paint() {
    syncSel();
    renderStatus();
  }

  /* ---------- activité ---------- */

  function renderActivity() {
    const el = $("#activity");
    if (!el) return;
    const d = S.data!;
    const s = d.summary;
    const r = d.review;
    // Branche disparue : les branches proposées pour la rattacher se chargent à la première vue.
    if (s.branchMissing && r.state === "open" && !S.link) {
      S.link = { list: null, error: null };
      api.linkCandidates(id).then(
        (list) => {
          if (S.link) S.link.list = list;
          renderActivity();
        },
        (err) => {
          if (S.link) S.link.error = (err as Error).message;
          renderActivity();
        },
      );
    }
    const banners = bannersHTML(d, { link: S.link?.list ?? null, linkError: S.link?.error ?? null, busy: S.acting });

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
      ${decisionHTML(d, S.acting)}
      ${participantsHTML(d)}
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
          <div class="ex">${md(t.comments[0]?.body ?? "")}</div><div class="fl">${t.target ? esc(placeLabel(t, manifestData())) : `${esc(t.pos.path)}:${t.pos.start}`}</div></button>`,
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
    const arch = x.scope === "architecture";
    const what =
      x.role === "author"
        ? `<span class="pill k-brand">${arch ? "demande de revue d'architecture" : "réponse de l'auteur"}</span>`
        : `${arch ? '<span class="pill k-brand">architecture</span>' : ""}<span class="pill ${VERDICT_CLASS[x.verdict]}">${VERDICT_LABEL[x.verdict]}</span>`;
    const open = S.openRounds.has(x.id);
    const fb = S.feedback.get(x.id);
    return `<div class="ev"><span class="dot">✉</span><div><div class="line1">${who(x.author, true)}${what}
      <span class="mut">${plural(x.threadIds.length, "commentaire")} · ${plural(x.commentRefs.length, "réponse")} · révision ${x.revision} · ${ago(x.at)}</span>
      <button class="lk" data-act="round" data-rid="${x.id}">${open ? "Masquer" : "Voir le message envoyé"}</button></div>
      ${x.body ? `<div class="desc" style="margin-top:4px">${md(x.body)}</div>` : ""}
      ${open ? `<pre class="prompt" style="margin-top:8px">${fb ? esc(fb) : "Chargement…"}</pre>` : ""}</div></div>`;
  }

  /* ---------- couches : envoi, aide, édition ---------- */

  function renderLayer() {
    const el = $("#layer")!;
    if (!S.modal || !S.data) {
      el.innerHTML = "";
      return;
    }
    const d = S.data;
    if (S.modal === "help") {
      const K: string[][] = [
        ["Navigation"], ["j / k", "ligne suivante / précédente"], ["n / p", "bloc modifié suivant / précédent"], ["] / [", "fichier suivant / précédent"], ["x", "replier le fichier"],
        ["Commentaires"], ["clic n° de ligne", "commenter la ligne"], ["glisser", "commenter une plage"], ["⇧ + j / k", "étendre la sélection"], ["c", "commenter la sélection"],
        ["s", "proposer du code"], ["Alt + 1…3", "type de commentaire"], ["Ctrl + ↵", "ajouter / envoyer"],
        ["Vue"], ["v", "marquer vu (passe au suivant)"], ["u", "unifié / côte à côte"], ["w", "retour à la ligne"], ["Esc", "annuler / fermer"],
        ["clic « n tests »", "résumé du symbole et ses tests"],
        ["Vue d'ensemble et architecture"], ["n / p", "fil suivant / précédent"], ["← / →", "avant / après dans une capture agrandie"], ["Esc", "fermer le panneau"],
      ];
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" style="width:min(540px,100%)"><div class="mh"><h3>Raccourcis clavier</h3><button class="x" data-act="close" aria-label="Fermer">✕</button></div>
        <div class="keys">${K.map((r) => (r.length === 1 ? `<h5>${r[0]}</h5>` : `<span class="k"><kbd>${esc(r[0])}</kbd></span><span>${r[1]}</span>`)).join("")}</div>
        <p class="mut" style="font-size:11.5px;margin:14px 0 0">Sélectionnez du texte dans le code pour citer un passage précis.</p></div></div>`;
    } else if (S.modal === "pr" && S.pr) {
      const p = S.pr;
      let content: string;
      if (p.created) {
        const sh = p.created.share;
        const shared =
          "error" in sh
            ? `<div class="banner" style="--kc:var(--warning)"><b>Revue non partagée</b><span>${esc(sh.error)}. Relancez le partage avec « Synchroniser » (ou <code class="mono">lr sync</code>).</span></div>`
            : `<p class="mut" style="font-size:12px">${sh.remote ? `Revue poussée vers ${esc(sh.remote)}.` : "Revue enregistrée localement (aucun remote origin)."}</p>`;
        const link = /^https?:\/\//.test(p.created.url)
          ? `<a href="${esc(p.created.url)}" target="_blank" rel="noreferrer noopener">${esc(p.created.url)}</a>`
          : `<span class="mono">${esc(p.created.url || "(gh n'a pas donné d'adresse)")}</span>`;
        content = `<div class="banner" style="--kc:var(--success);margin-top:12px"><b>Pull request créée</b><span>${link}</span></div>${shared}
          <div class="mf"><span class="sp"></span><button class="btn pri" data-act="close">Fermer</button></div>`;
      } else if (p.error && !p.preview) {
        content = `<div class="banner" style="--kc:var(--destructive);margin-top:12px"><b>Impossible de créer la PR</b><span>${esc(p.error)}</span></div>
          <div class="mf"><span class="sp"></span><button class="btn" data-act="close">Fermer</button></div>`;
      } else if (!p.preview) {
        content = '<p class="mut" style="margin:14px 0">Préparation de l\'aperçu…</p>';
      } else {
        const pv = p.preview;
        content = `<div class="plabel">Commande</div><pre class="prompt">${esc(pv.command)}</pre>
          <div class="plabel">Corps de la PR</div><pre class="prompt" style="max-height:min(320px,40vh)">${esc(pv.body)}</pre>
          ${pv.notPushed ? `<div class="banner" style="--kc:var(--warning);margin-top:10px"><b>Avant de la créer</b><span>${esc(pv.notPushed)}</span></div>` : ""}
          ${p.error ? `<div class="banner" style="--kc:var(--destructive);margin-top:10px"><b>Échec</b><span>${esc(p.error)}</span></div>` : ""}
          <div class="mf"><span class="hint" style="margin:0">Créée avec gh (GitHub CLI), puis la revue est partagée.</span><span class="sp"></span><button class="btn" data-act="close">Annuler</button>
            <button class="btn pri" data-act="pr-create" ${pv.notPushed || S.acting ? "disabled" : ""}>${S.acting ? "Création…" : "Créer la PR"}</button></div>`;
      }
      const keep = focusKey(el);
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="Créer la pull request" tabindex="-1" style="width:min(680px,100%)">
        <div class="mh"><h3>Créer la pull request</h3><span class="mut" style="font-size:12px">${esc(d.review.head)} → ${esc(d.review.base)}</span><button class="x" data-act="close" aria-label="Fermer">✕</button></div>
        ${content}</div></div>`;
      // Le focus entre dans la fenêtre et y reste d'un rendu à l'autre (aperçu chargé, création, échec).
      focusModal(el, keep);
    } else if (S.modal === "lightbox" && S.lightbox) {
      const { shots, i } = S.lightbox;
      // Avant/après : toutes les images sont dans la page, seule la courante est visible, pour basculer sans délai.
      const nav = shots.length > 1
        ? `<div class="lbnav" data-act="lb-nav"><div class="seg" role="group" aria-label="Comparer">${shots
            .map((s, k) => `<button data-act="lb-go" data-i="${k}" class="${k === i ? "on" : ""}" aria-pressed="${k === i}">${s.label}</button>`)
            .join("")}</div><span class="mut">← →</span></div>`
        : "";
      el.innerHTML = `<div class="overlay lb" data-act="close" role="dialog" aria-label="${esc(shots[i]!.alt)}"><button class="x" data-act="close" aria-label="Fermer">✕</button>
        ${nav}${shots.map((s, k) => `<img src="${esc(s.src)}" alt="${esc(s.alt)}"${k === i ? "" : " hidden"}>`).join("")}</div>`;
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
      // Sans défilement automatique : il pouvait sauter ailleurs et changer le fichier courant ; scrollToEl s'en charge.
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    if (S.tab === "code") scrollToEl(c, 60);
    else c.scrollIntoView({ block: "nearest" });
  }

  function cancelComposer() {
    S.composer = null;
    S.sel = null;
    renderMain();
    renderStatus();
  }

  /** Le panneau d'architecture change de sujet : un formulaire vide sur l'ancien disparaît avec lui. */
  function dropIdleComposer() {
    const c = S.composer;
    if (c?.target && c.editId === undefined && !c.text.trim()) S.composer = null;
  }

  /** « Commenter » sur un bloc du manifeste. Les fils d'architecture vivent dans le panneau, qui s'ouvre sur la cible. */
  function openTargetComposer(target: ThreadTarget) {
    if (S.data?.review.state === "closed") return toast("La revue est fermée.", true);
    if (target.type === "node" || target.type === "component") {
      const sel = S.arch.sel;
      const m = manifestData();
      const nodeComp =
        sel?.type === "node" ? m?.diagrams?.find((d) => d.id === sel.diagram)?.nodes.find((n) => n.id === sel.id)?.component : undefined;
      // Le panneau d'un nœud montre aussi son composant : on le garde ouvert dans ce cas.
      if (!sel || !(sameTarget(sel, target) || (target.type === "component" && nodeComp === target.id))) S.arch.sel = target;
    }
    S.composer = { f: -1, a: -1, b: -1, target, kind: S.lastKind, text: "", sugg: null, quote: "" };
    S.reply = null;
    renderMain();
    focusComposer(false);
  }

  async function saveComposer() {
    const c = S.composer;
    if (!c) return;
    if (S.busy) return toast("Un enregistrement est en cours : réessayez dans un instant.");
    if (!c.text.trim() && !(c.sugg && c.sugg.trim())) {
      const el = $("[data-composer]");
      el?.classList.remove("shake");
      void el?.offsetWidth;
      el?.classList.add("shake");
      return;
    }
    S.busy = true;
    // Commentaire de ligne : l'éditeur se ferme et le commentaire s'affiche tout de suite ; un échec rouvre l'éditeur.
    const instant = c.editId === undefined && !c.target && !c.test;
    if (instant) {
      S.sending = { f: c.f, b: c.b, text: c.text, kind: c.kind };
      S.composer = null;
      S.sel = null;
      renderDiff();
      renderStatus();
    } else $("[data-composer]")?.classList.add("busy");
    try {
      if (c.editId !== undefined) await api.editThread(id, c.editId, { body: c.text, kind: c.kind, ...(c.target ? {} : { suggestion: c.sugg }) });
      else if (c.target) await api.addThread(id, { target: c.target, kind: c.kind, body: c.text });
      else if (c.test) {
        const { path, start, end } = c.test;
        await api.addThread(id, { path, side: "new", start, end, kind: c.kind, body: c.text, revision: shownRevision() });
      } else {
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
      // Un autre éditeur a pu s'ouvrir pendant l'enregistrement (commentaire de ligne) : on ne ferme que celui-ci.
      if (S.composer === c) {
        S.composer = null;
        S.sel = null;
      }
      // Saisie en cours dans un autre éditeur : quelle zone, et où était le curseur.
      const el = document.activeElement;
      const field = el instanceof HTMLTextAreaElement && el.closest("[data-composer]") ? { el, code: el.classList.contains("code-ta"), a: el.selectionStart, b: el.selectionEnd } : null;
      await load();
      // Le rechargement a pu redessiner son fichier : on remet le curseur au même endroit, sinon on n'y touche pas.
      if (field && !field.el.isConnected && S.composer) {
        const ta = $<HTMLTextAreaElement>(`[data-composer] ${field.code ? ".code-ta" : ".main-ta"}`);
        if (ta) {
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(field.a, field.b);
        }
      }
      toast(`Ajouté à votre revue · ${plural(S.data!.drafts, "brouillon")}`);
    } catch (e) {
      S.sending = null;
      const msg = (e as Error).message;
      if (!S.composer || S.composer === c) {
        S.composer = c;
        c.error = msg;
        renderMain();
        focusComposer(false);
      } else {
        // Un autre éditeur est ouvert : on ne l'écrase pas, le texte refusé reste dans le message.
        renderMain();
        toast(`Commentaire non ajouté (${msg}) : « ${c.text.slice(0, 80)}${c.text.length > 80 ? "…" : ""} »`, true);
      }
    } finally {
      S.busy = false;
    }
  }

  async function saveReply() {
    const r = S.reply;
    if (!r) return;
    if (S.busy) return toast("Un enregistrement est en cours : réessayez dans un instant.");
    if (!r.text.trim() && (!r.action || r.action === "dispute")) {
      r.error = r.action === "dispute" ? "Expliquez votre désaccord." : "La réponse est vide.";
      renderMain();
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
      renderMain();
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
    // Affiché tout de suite ; un échec remet l'état d'avant.
    api.viewed(id, fs.f.path, now ? (fs.f.newBlob ?? fs.f.oldBlob) : null).catch((e: Error) => {
      if (fs.f.viewed !== now) return;
      fs.f.viewed = !now;
      S.data!.files[f]!.viewed = !now;
      if (now) S.collapsed.delete(fs.f.path);
      renderTop();
      renderTree();
      renderDiff();
      toast(e.message, true);
    });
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

  /** Change d'onglet sans attendre l'événement hashchange (setTab ne refera rien). */
  function go(tab: Tab) {
    S.tab = tab;
    navigate(reviewHash(ctx.pid, id, tab));
  }

  function reveal(el: HTMLElement | null) {
    if (!el) return;
    if (S.tab === "code") scrollToEl(el, 0, true);
    else el.scrollIntoView({ block: "center" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  }

  /** Fil ciblé : son onglet, et pour l'architecture le panneau de son nœud ou composant. */
  function jumpToTarget(t: ThreadView & { target: ThreadTarget }) {
    if ((t.target.type === "node" || t.target.type === "component") && !t.pos.missing) S.arch.sel = t.target;
    if (!S.wide) S.panel = false;
    go(targetTab(t.target));
    S.tcur = t.id;
    render();
    reveal($(`#t${t.id}`));
  }

  /** Ouvre l'onglet Code sur un fichier, et sur une ligne (côté nouveau) si elle est connue. */
  async function gotoCode(path: string, line?: number) {
    const fs = S.files.find((x) => x.f.path === path);
    if (!fs) return toast(`${path} ne fait pas partie du diff.`, true);
    if (!shownInDiff(path)) {
      // Test lu depuis ses symboles : on bascule sur l'affichage par fichier, qui le montre.
      S.mode = "files";
      toast("Fichier de test lu depuis ses symboles : affichage par fichier.");
    }
    S.filter = "";
    if (S.since && !fs.f.hasFresh) S.since = false;
    S.collapsed.delete(path);
    let i = -1;
    if (line) {
      const rowAt = () => fs.rows.findIndex((r) => r.n === line && r.t !== "-");
      i = rowAt();
      if (i < 0) {
        for (const it of fs.items) {
          if (!("gap" in it) || line < it.gap.newFrom || line > it.gap.newTo) continue;
          try {
            await loadFull(fs);
            fs.expanded.add(it.gap.id);
            build(fs);
            i = rowAt();
          } catch {
            /* le fichier reste ouvert en haut */
          }
          break;
        }
      }
    }
    go("code");
    render();
    gotoFile(fs.idx, i < 0);
    if (i >= 0) {
      S.cur = S.anchor = { f: fs.idx, i };
      S.sel = null;
      paint();
      scrollToEl(curEl(), 80, true);
    }
  }

  function showComponent(cid: string) {
    S.arch.sel = { type: "component", id: cid };
    go("architecture");
    render();
    const el = [...app.querySelectorAll<HTMLElement>(".comp[id]")].find((x) => x.id === `comp-${cid}`) ?? null;
    el?.scrollIntoView({ block: "center" });
  }

  /** n / p dans la vue d'ensemble et l'architecture : fil suivant ou précédent, dans l'ordre de la page. */
  function threadStep(d: number) {
    const els = [...app.querySelectorAll<HTMLElement>("#body .thread[data-tid]")];
    if (!els.length) return toast("Aucun fil dans cet onglet.");
    const k = S.tcur !== null ? els.findIndex((x) => Number(x.dataset.tid) === S.tcur) : -1;
    const el = els[k < 0 ? (d > 0 ? 0 : els.length - 1) : Math.max(0, Math.min(els.length - 1, k + d))]!;
    S.tcur = Number(el.dataset.tid);
    reveal(el);
    renderStatus();
  }

  async function jumpTo(tid: number) {
    const t = threads().find((x) => x.id === tid);
    if (!t) return;
    if (t.target) return jumpToTarget(t as ThreadView & { target: ThreadTarget });
    if (S.tab !== "code") go("code");
    S.filter = "";
    const spot = panelSpot(t);
    if (spot) {
      // Fil sur un test lu depuis son symbole : on ouvre le panneau du symbole et le code du test.
      const mv = S.data!.manifest!;
      S.symOpen.add(spot.sym);
      S.testOpen.add(`${spot.sym}:${spot.test}`);
      const sf = S.files.find((x) => x.f.path === mv.symbols[spot.sym]!.path);
      if (sf) S.collapsed.delete(sf.f.path);
      if (S.since && sf && !sf.f.hasFresh) S.since = false;
      await loadTestCode(mv.symbols[spot.sym]!.tests[spot.test]!.path);
    }
    const fs = spot ? undefined : S.files.find((x) => t.pos.path === (t.side === "new" ? x.f.path : x.f.oldPath));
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

  /** Bouton d'envoi : son libellé et ce qu'il envoie dépendent des brouillons (voir sendPlan). */
  const plan = () =>
    sendPlan({ author: isAuthor(), archRequested: S.data!.summary.architecture.state === "requested", threads: threads(), me: me() });

  /**
   * Montre l'éditeur en cours où qu'il soit (autre onglet, fichier plié, panneau d'architecture fermé),
   * y met le focus et rend l'endroit, pour le message.
   */
  function revealComposer(c: Composer): string {
    let where = "";
    if (c.target) {
      where = targetShort(c.target, manifestData());
      const t = c.target;
      if (t.type === "component" || t.type === "node") S.arch.sel = t;
      const tab = targetTab(t);
      if (S.tab !== tab) go(tab);
    } else {
      const mv = S.data!.manifest;
      const sym = c.test?.key ? Number(c.test.key.split(":")[0]) : null;
      // Commentaire sur un test : il vit dans le panneau de son symbole, dans le fichier du symbole.
      if (sym !== null && mv) S.symOpen.add(sym);
      const fs = sym !== null && mv ? S.files.find((x) => x.f.path === mv.symbols[sym]!.path) : c.f >= 0 ? S.files[c.f] : undefined;
      if (fs) S.collapsed.delete(fs.f.path);
      if (c.test) where = `${c.test.path} · ${lineLabel({ ...c.test, side: "new" })}`;
      else if (fs) where = `${fs.f.path} · ${lineLabel(c.pos ?? selToInput(fs, c.a, c.b))}`;
      if (S.tab !== "code") go("code");
    }
    render();
    focusComposer(false);
    return where;
  }

  /** Envoi direct, sans fenêtre : des commentaires demandent des changements, aucun approuve. */
  async function doSend() {
    if (!S.data) return;
    if (S.busy) return toast("Un enregistrement est en cours : réessayez dans un instant.");
    // Sans fenêtre de confirmation, un commentaire ou une réponse encore en saisie partirait sans compter.
    const c = S.composer;
    if (c && (c.text.trim() || c.sugg?.trim())) {
      toast(`Un commentaire est en cours de saisie (${revealComposer(c)}) : ajoutez-le (Ctrl+Entrée) ou annulez-le avant d'envoyer.`, true);
      return;
    }
    const r = S.reply;
    if (r?.text.trim()) {
      toast(`Une réponse à T${r.tid} est en cours de saisie : ajoutez-la ou annulez-la avant d'envoyer.`, true);
      await jumpTo(r.tid);
      $<HTMLTextAreaElement>(".reply .ta")?.focus({ preventScroll: true });
      return;
    }
    S.busy = true;
    hideFbar();
    const p = plan();
    // Grisé le temps de l'envoi seulement : le rechargement qui suit redessine les boutons.
    const buttons = app.querySelectorAll<HTMLButtonElement>('[data-act="send"]');
    buttons.forEach((b) => (b.disabled = true));
    try {
      const round = await api.submit(id, p.verdict, "", p.scope);
      await load();
      const what =
        round.scope === "architecture"
          ? round.role === "author"
            ? "Revue d'architecture demandée"
            : "Revue d'architecture envoyée"
          : round.role === "author"
            ? "Réponse envoyée"
            : p.verdict === "approve"
              ? "Revue approuvée"
              : "Revue envoyée";
      const n = round.threadIds.length + round.commentRefs.length;
      toast(n ? `${what} · ${plural(n, "élément")}` : what);
    } catch (e) {
      buttons.forEach((b) => (b.disabled = false));
      toast((e as Error).message, true);
    } finally {
      S.busy = false;
    }
  }

  /** Zoom avant/après : affiche une autre image sans reconstruire la fenêtre (les images restent chargées). */
  function showShot(i: number) {
    const lb = S.lightbox;
    if (S.modal !== "lightbox" || !lb) return;
    lb.i = (i + lb.shots.length) % lb.shots.length;
    const box = $("#layer .lb");
    if (!box) return;
    box.setAttribute("aria-label", lb.shots[lb.i]!.alt);
    box.querySelectorAll("img").forEach((im, k) => (im.hidden = k !== lb.i));
    box.querySelectorAll<HTMLElement>('[data-act="lb-go"]').forEach((b, k) => {
      b.classList.toggle("on", k === lb.i);
      b.setAttribute("aria-pressed", String(k === lb.i));
    });
  }

  function closeLayer() {
    if (S.modal === "pr" && S.acting) return;
    const wasPr = S.modal === "pr";
    S.modal = null;
    S.pr = null;
    renderLayer();
    if (wasPr) {
      const back = S.prReturn?.isConnected ? S.prReturn : $('[data-act="pr-open"]');
      S.prReturn = null;
      back?.focus();
    }
  }

  /* ---------- focus des fenêtres ---------- */

  const FOCUSABLE = 'button:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), input:not([disabled])';

  /** L'élément de la fenêtre qui a le focus, désigné par son action et son texte (le rendu remplace les éléments). */
  function focusKey(layer: HTMLElement): string | null {
    const a = document.activeElement as HTMLElement | null;
    return a && layer.contains(a) && a.dataset.act ? `${a.dataset.act}|${a.textContent}` : null;
  }

  /** Remet le focus sur le même élément qu'avant le rendu, sinon sur l'action principale, sinon sur la fenêtre. */
  function focusModal(layer: HTMLElement, keep: string | null) {
    const modal = layer.querySelector<HTMLElement>(".modal");
    if (!modal) return;
    const all = [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const same = keep ? all.find((b) => `${b.dataset.act}|${b.textContent}` === keep) : undefined;
    // Pendant la création, le bouton est désactivé : le focus reste sur la fenêtre.
    const target = same ?? (S.acting ? modal : (all.find((b) => b.classList.contains("pri")) ?? all.find((b) => b.closest(".mf")) ?? modal));
    target.focus();
  }

  /** Tab et Maj+Tab restent dans la fenêtre « Créer la PR ». */
  function trapTab(e: KeyboardEvent): boolean {
    const modal = $(".modal");
    if (S.modal !== "pr" || e.key !== "Tab" || !modal) return false;
    const all = [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)];
    e.preventDefault();
    if (!all.length) return modal.focus(), true;
    const i = all.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (i <= 0 ? all.length - 1 : i - 1) : i < 0 || i === all.length - 1 ? 0 : i + 1;
    all[next]!.focus();
    return true;
  }

  /* ---------- décision humaine, PR, branche ---------- */

  /** Lance une action de l'humain, une à la fois ; la vue est rechargée après. */
  async function act<T>(run: () => Promise<T>, done: (res: T) => string): Promise<boolean> {
    if (S.acting) return false;
    S.acting = true;
    renderActivity();
    try {
      const res = await run();
      await load();
      toast(done(res));
      return true;
    } catch (err) {
      toast((err as Error).message, true);
      return false;
    } finally {
      S.acting = false;
      renderActivity();
    }
  }

  async function decide(what: "approve" | "relaunch") {
    const d = S.data!;
    const n = d.publication?.n;
    if (what === "approve") {
      if (!confirm(`Approuver la publication ${n} de l'owner ?\nVotre verdict l'emporte sur ceux des reviewers ; l'owner est prévenu.`)) return;
      const uid = d.publication!.uid;
      await act(() => api.approve(id, uid), () => `Publication ${n} approuvée · owner prévenu`);
    } else {
      const active = d.participants.filter((p) => p.role === "reviewer" && p.state === "active").length;
      const msg =
        "Relancer les revues ?\n\n" +
        "Les verdicts actuels (reviewers et humain) ne comptent plus" +
        (active ? `, ${plural(active, "reviewer actif s'arrête", "reviewers actifs s'arrêtent")}` : "") +
        ", et la limite de rounds repart de zéro.\nL'owner est prévenu pour lancer de nouveaux reviewers.";
      if (!confirm(msg)) return;
      await act(() => api.relaunch(id), () => "Revues relancées · owner prévenu");
    }
  }

  async function openPr() {
    // Le focus revient au bouton d'origine à la fermeture (ou à son remplaçant après un rendu).
    S.prReturn = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    S.pr = { preview: null, error: null, created: null };
    S.modal = "pr";
    renderLayer();
    try {
      const preview = await api.prPreview(id);
      if (S.pr) S.pr.preview = preview;
    } catch (err) {
      if (S.pr) S.pr.error = (err as Error).message;
    }
    if (S.modal === "pr") renderLayer();
  }

  async function doCreatePr() {
    if (!S.pr?.preview || S.acting) return;
    S.acting = true;
    S.pr.error = null;
    renderLayer();
    try {
      const created = await api.createPr(id);
      if (S.pr) S.pr.created = created;
      toast("Pull request créée");
    } catch (err) {
      if (S.pr) S.pr.error = (err as Error).message;
    } finally {
      S.acting = false;
      if (S.modal === "pr") renderLayer();
    }
  }

  async function doLink() {
    const branch = $<HTMLSelectElement>("#link-branch")?.value;
    if (!branch) return;
    const ok = await act(() => api.link(id, branch), (res) => `Revue rattachée à ${res.head}`);
    if (ok) S.link = null;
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
        navigate(reviewHash(ctx.pid, id, a.dataset.tab as Tab));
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
        renderMain();
        $<HTMLTextAreaElement>(".reply .ta")?.focus();
        break;
      case "reply-cancel":
        S.reply = null;
        renderMain();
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
        renderMain();
        break;
      case "edit":
        if (t?.target) {
          S.composer = { f: -1, a: -1, b: -1, target: t.target, kind: editableKind(t.kind), text: t.comments[0]?.body ?? "", sugg: null, quote: "", editId: t.id };
          S.reply = null;
          renderMain();
          focusComposer(false);
        } else if (t) {
          const fs = S.files.find((x) => t.pos.path === (t.side === "new" ? x.f.path : x.f.oldPath));
          const i = fs ? rowOf(fs, t) : -1;
          S.composer = {
            f: fs?.idx ?? -1,
            a: i,
            b: i,
            // Fil sur un test hors du diff (panneau d'un symbole) : le libellé vient de sa position.
            ...(fs ? {} : { test: { key: "", path: t.pos.path, start: t.pos.start, end: t.pos.end } }),
            kind: editableKind(t.kind),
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
      case "t-comment": {
        let target: ThreadTarget | null = null;
        try {
          target = toTarget(JSON.parse(a.dataset.target ?? "null"));
        } catch {
          /* cible illisible : ignorée */
        }
        if (target) openTargetComposer(target);
        break;
      }
      case "ref-comp":
        showComponent(a.dataset.id!);
        break;
      case "ref-file":
        await gotoCode(a.dataset.path!, a.dataset.line ? Number(a.dataset.line) : undefined);
        break;
      case "read-code":
        await readComponent(a.dataset.id!);
        break;
      case "goto-grp":
        gotoGroup(a.dataset.id || null);
        break;
      case "code-mode":
        setMode(a.dataset.mode as CodeMode);
        break;
      case "sym": {
        const k = Number(a.dataset.sym);
        S.symAt.delete(k);
        if (S.symOpen.has(k)) S.symOpen.delete(k);
        else S.symOpen.add(k);
        renderDiff();
        break;
      }
      case "sym-at": {
        const fs = f !== null ? S.files[f] : undefined;
        const i = Number(a.dataset.i);
        const k = fs ? coverSym(fs, i) : null;
        if (!fs || k === null) break;
        const at = S.symAt.get(k);
        if (S.symOpen.has(k) && at?.f === fs.idx && at.i === i) {
          S.symOpen.delete(k);
          S.symAt.delete(k);
        } else {
          S.symOpen.add(k);
          S.symAt.set(k, { f: fs.idx, i });
        }
        renderDiff();
        break;
      }
      case "test-code":
        await toggleTestCode(a.dataset.key!);
        break;
      case "test-comment":
        openTestComposer(a.dataset.key!);
        break;
      case "comp":
        dropIdleComposer();
        S.arch.sel = { type: "component", id: a.dataset.id! };
        if (S.tab !== "architecture") go("architecture");
        render();
        break;
      case "node":
        dropIdleComposer();
        S.arch.sel = { type: "node", diagram: a.dataset.dg!, id: a.dataset.node! };
        renderDoc();
        break;
      case "arch-close":
        dropIdleComposer();
        S.arch.sel = null;
        renderDoc();
        break;
      case "arch-mode":
        S.arch.mode = a.dataset.mode as DiagramMode;
        renderDoc();
        break;
      case "zoom": {
        const dg = a.dataset.dg!;
        const m = S.data!.manifest;
        const L = m ? diagramLayout(m.current.data, m.current.n, dg, S.arch.mode) : null;
        if (a.dataset.z === "fit" || !L) S.arch.zoom.delete(dg);
        else {
          // Le zoom est une échelle (1 = taille naturelle) : en Changements, l'avant et l'après, de largeurs
          // différentes, gardent les mêmes proportions. L'échelle actuelle se lit sur le premier schéma affiché.
          const keys = S.arch.mode === "changes" ? [dgBoxKey(dg, "before"), dgBoxKey(dg, "after")] : [dgBoxKey(dg, S.arch.mode)];
          const svg = keys.map((k) => [...app.querySelectorAll<HTMLElement>("[data-dgbox]")].find((b) => b.dataset.dgbox === k)?.querySelector("svg")).find(Boolean);
          const natural = svg?.viewBox.baseVal.width || L.width;
          const now = S.arch.zoom.get(dg) ?? (svg ? svg.getBoundingClientRect().width / natural : 1);
          const next = now * (a.dataset.z === "in" ? 1.25 : 0.8);
          S.arch.zoom.set(dg, Math.max(120 / natural, Math.min(4, next)));
        }
        renderDoc();
        break;
      }
      case "lightbox": {
        const m = S.data!.manifest?.current.data.media?.find((x) => x.id === a.dataset.media);
        const shots = m ? lightboxShots(m, (mid) => api.mediaUrl(id, mid)) : [];
        if (!shots.length) break;
        S.lightbox = { shots, i: Math.max(0, shots.findIndex((s) => s.side === a.dataset.side)) };
        S.modal = "lightbox";
        renderLayer();
        break;
      }
      case "lb-go":
        showShot(Number(a.dataset.i));
        break;
      case "toggle-state": {
        const closing = S.data!.review.state === "open";
        // Fermer prévient l'owner et les reviewers actifs, rouvrir l'owner (§10).
        const agents = S.data!.participants.length > 0;
        if (closing && !confirm(`Fermer la revue #${id} ?${agents ? "\nL'owner et les reviewers actifs sont prévenus et s'arrêtent." : ""}`)) break;
        try {
          await api.patch(id, { state: closing ? "closed" : "open" });
          await load();
          toast(closing ? `Revue fermée${agents ? " · agents prévenus" : ""}` : `Revue rouverte${agents ? " · owner prévenu" : ""}`);
        } catch (err) {
          toast((err as Error).message, true);
        }
        break;
      }
      case "approve":
        await decide("approve");
        break;
      case "relaunch":
        await decide("relaunch");
        break;
      case "pr-open":
        await openPr();
        break;
      case "pr-create":
        await doCreatePr();
        break;
      case "link":
        await doLink();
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
    const els = diffEl.querySelectorAll<HTMLElement>(".cgroup, .file");
    let cf: number | null = null;
    let first: number | null = null;
    const top = diffEl.scrollTop + 40;
    // L'en-tête d'un groupe appartient à son premier fichier : arrivé dessus, c'est ce fichier qui est courant.
    let head: number | null = null;
    for (const el of els) {
      if (el.classList.contains("cgroup")) {
        head = el.offsetTop;
        continue;
      }
      const f = Number(el.dataset.file);
      first ??= f;
      if ((head ?? el.offsetTop) <= top) cf = f;
      head = null;
    }
    if (cf === null) cf = first;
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
    else if (el.id === "tfil") {
      S.filter = el.value;
      renderTree();
      renderDiff();
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (trapTab(e)) return;
    const tg = e.target as HTMLElement;
    const field = tg.matches?.("textarea, input, select");
    if (e.key === "Escape") {
      if (S.modal) closeLayer();
      else if (S.composer) cancelComposer();
      else if (S.reply) {
        S.reply = null;
        renderMain();
      } else if (!fbar.hidden) hideFbar();
      else if (S.tab === "architecture" && S.arch.sel) {
        S.arch.sel = null;
        renderDoc();
      }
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
    if (S.modal === "lightbox" && (e.key === "ArrowLeft" || e.key === "ArrowRight") && (S.lightbox?.shots.length ?? 0) > 1) {
      e.preventDefault();
      showShot(S.lightbox!.i + (e.key === "ArrowRight" ? 1 : -1));
      return;
    }
    if (field) {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (tg.closest("[data-composer]")) void saveComposer();
        else if (tg.closest(".reply")) void saveReply();
      } else if (e.altKey && /^[1-3]$/.test(e.key) && tg.closest("[data-composer]") && S.composer) {
        e.preventDefault();
        S.composer.kind = KIND_ORDER[Number(e.key) - 1]!;
        app.querySelectorAll<HTMLElement>("[data-composer] .kchip").forEach((b) => b.classList.toggle("on", b.dataset.kind === S.composer!.kind));
      }
      return;
    }
    if (S.modal || e.ctrlKey || e.metaKey || e.altKey) return;
    const help = () => {
      S.modal = "help";
      renderLayer();
    };
    if (S.tab === "overview" || S.tab === "architecture") {
      // Un nœud de schéma (SVG) et une carte de composant n'ont pas de clic clavier natif.
      if ((e.key === "Enter" || e.key === " ") && (tg.closest?.("svg [data-act]") || tg.matches?.(".comp[data-act]"))) {
        e.preventDefault();
        tg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        return;
      }
      const fn = ({ n: () => threadStep(1), p: () => threadStep(-1), "?": help } as Record<string, () => void>)[e.key];
      if (fn) {
        e.preventDefault();
        fn();
      }
      return;
    }
    if (S.tab !== "code") return;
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
      "?": help,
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
    if (was !== S.wide && S.tab === "code") {
      S.panel = S.wide;
      renderTop();
      renderPanel();
    } else if (was !== S.wide && S.tab === "architecture") renderArchPanel();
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
    /** null : adresse sans suffixe (vue d'ensemble s'il y a un manifeste, sinon le code). */
    setTab(tab: Tab | null) {
      const next = tab ?? (S.data ? defaultTab(!!S.data.manifest) : null);
      if (S.tab === next) return;
      S.tab = next;
      render();
    },
    /** Un autre participant a écrit : on recharge, sauf si l'utilisateur est en train d'écrire. */
    onRemoteChange() {
      const typing = !!S.composer || !!S.reply || S.modal === "edit";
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
