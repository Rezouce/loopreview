import type { CommentAction, DiffLine, FileView, Kind, LinePosition, ReviewView, Round, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { TARGET_SECTIONS, targetExists, targetSection, toTarget } from "../src/core/manifest.ts";
import type { LinkCandidates, PrCreated, PrPreview, ProjectApi } from "./api.ts";
import { alertPillsHTML, bannersHTML, decisionHTML, participantChipsHTML, participantsHTML, sendPlan, shownReady } from "./status.ts";
import { architectureHTML, archPanelHTML, componentPaths, dgBoxKey, diagramLayout, statusPill, type ArchState } from "./architecture.ts";
import {
  codeSections, effectiveMode, fileShownIn, groupPaths, pillLine, placeOf, readCodeMode, saveCodeMode, symbolsIn, testOfThread, testsLabel, withFreshTests,
  type CodeMode,
} from "./code.ts";
import type { DiagramMode } from "./diagram.ts";
import { generalHTML, type LightboxShot, lightboxShots, overviewHTML } from "./overview.ts";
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
  /** Highlighted code of each line: highlighting is most of the cost of a render. */
  hcache: Map<number, string>;
  full: string[] | null;
  expanded: Set<number>;
  anchors: Map<number, ThreadView[]>;
  outside: ThreadView[];
  /** Pills of the declared symbols: shown line -> indices in manifest.symbols. */
  syms: Map<number, number[]>;
  /** Declared symbols that contain each shown line (new side): the "n tests" pill on hover. */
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
  /** Position of the edited thread (the selection is only used on creation). */
  pos?: { side: "new" | "old"; start: number; end: number };
  /** Thread on a manifest block: f, a and b are then -1. */
  target?: ThreadTarget;
  /** Thread on the range of a declared test, from a symbol panel: f, a and b are then -1. */
  test?: { key: string; path: string; start: number; end: number };
  error?: string;
}

export type { Tab } from "./route.ts";

const LARGE = 800;
const ARCH_PILL: Record<ReviewView["summary"]["architecture"]["state"], [string, string] | null> = {
  none: null,
  requested: ["k-warn", "architecture: review requested"],
  approved: ["k-ok", "architecture approved"],
  changes: ["k-fix", "architecture: changes requested"],
};
const fullCache = new Map<string, string[]>();

export function mountReview(
  root: HTMLElement,
  ctx: { pid: string; projectName: string; api: ProjectApi },
  id: number,
  /** null: the overview if there is a manifest, otherwise the code. */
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
    /** Grouping chosen in this browser (null: by component if there are components). */
    mode: readCodeMode(),
    /** Open symbol panels (indices in manifest.symbols) and expanded test code ("k:j"). */
    symOpen: new Set<number>(),
    /** Symbol panel opened from a line (hover): shown under that line rather than under the symbol's first line. */
    symAt: new Map<number, { f: number; i: number }>(),
    /** Line comment being saved: shown at once in its place, replaced on reload. */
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
    /** "Create PR" dialog: preview (lr create-pr --dry-run), then result. */
    pr: null as { preview: PrPreview | null; error: string | null; created: PrCreated | null } | null,
    /** Branch gone: local branches offered (loaded on demand). */
    link: null as { list: LinkCandidates | null; error: string | null } | null,
    /** A human decision (approve, relaunch, relink, create the PR) is in progress. */
    acting: false,
    /** Element that had focus when "Create PR" was opened. */
    prReturn: null as HTMLElement | null,
    /** Zoom on a screenshot: its images (before, after) and the one shown. */
    lightbox: null as { shots: LightboxShot[]; i: number } | null,
    arch: { mode: "changes" as DiagramMode, zoom: new Map(), sel: null } as ArchState,
    /** Current thread of the n / p navigation in the overview and the architecture. */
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
      <button data-act="fb" data-kind="fix">${ICON_C} Comment <kbd>c</kbd></button>
      <button data-act="fb" data-kind="suggest" data-sugg="1">± Suggest code <kbd>s</kbd></button>
      <button data-act="fb" data-kind="question">? Question</button>
    </div>
    <div id="refresh"></div>
  </div>`;
  const app = root.querySelector<HTMLElement>("#rv")!;
  const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.querySelector<T>(sel);
  const fbar = $("#fbar")!;
  let diffEl: HTMLElement | null = null;

  /* ---------- data ---------- */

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
      // Review imported from another machine: its commits have not been fetched yet.
      const title = msg.startsWith("This review's commits are missing") ? "Commits missing" : "Review not found";
      $("#body")!.innerHTML = `<div class="empty"><h3>${title}</h3>${esc(msg)}<p><a href="${base}">Back to the list</a></p></div>`;
      $("#top")!.innerHTML = "";
      return;
    }
    S.stale = false;
    S.sending = null;
    if (S.tab === null) S.tab = defaultTab(!!S.data.manifest);
    if (S.arch.sel && !targetExists(S.data.manifest?.current.data, S.arch.sel)) S.arch.sel = null;
    // A new manifest version renumbers the symbols: open panels close.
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
    // Same lines as before (reload with the file unchanged): the highlighting stays valid.
    const unchanged = fs.rows.length === rows.length && rows.every((r, k) => r.t === fs.rows[k]!.t && r.text === fs.rows[k]!.text);
    fs.rows = rows;
    fs.items = items;
    fs.pair = pair;
    if (!unchanged) {
      fs.wcache = new Map();
      fs.hcache = new Map();
      // The lines moved: a panel opened from a line goes back under the first line of its symbol.
      for (const [k, at] of S.symAt) if (at.f === fs.idx) S.symAt.delete(k);
    }
    placeThreads(fs);
    placeSymbols(fs);
  }

  /** Pill of each declared symbol of the file: on its first shown line (new side). */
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
    // Nested symbols (method in a class): the smallest first.
    const size = (k: number) => mv.symbols[k]!.end - mv.symbols[k]!.start;
    for (const ks of fs.cover.values()) ks.sort((a, b) => size(a) - size(b));
  }

  /** Symbol whose tests a line shows: the smallest that has some, otherwise the smallest. */
  function coverSym(fs: FileState, i: number): number | null {
    const ks = fs.cover.get(i);
    if (!ks?.length) return null;
    const syms = S.data!.manifest!.current.data.symbols!;
    return ks.find((k) => syms[k]!.tests.length) ?? ks[0]!;
  }

  /** "n tests" pill of a line, visible on hover (like the "+" to comment). */
  function coverHTML(fs: FileState, i: number) {
    const k = coverSym(fs, i);
    if (k === null) return "";
    const s = S.data!.manifest!.current.data.symbols![k]!;
    const at = S.symAt.get(k);
    const on = S.symOpen.has(k) && !!at && at.f === fs.idx && at.i === i;
    return `<button class="addt${s.tests.length ? "" : " none"}${on ? " on" : ""}" data-act="sym-at" data-f="${fs.idx}" data-i="${i}" title="Tests of ${esc(s.name)}">${ICON_T}${testsLabel(s.tests.length)}</button>`;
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

  /** Revision shown on screen (the page does not reload while typing). */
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

  /** Expands the context gaps that contain a thread. */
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

  /* ---------- rendering ---------- */

  function layout() {
    const w = app.clientWidth;
    S.wide = w >= 1180;
    app.classList.toggle("narrow", w < 700);
  }

  /** Grouping shown: by component only if the manifest has components. */
  const mode = (): CodeMode => effectiveMode(S.mode, S.data?.codeGroups ?? null);

  /** Grouping in effect: the view's, plus the hidden tests changed since my last round in "Since my last round" mode. */
  const grouping = () => withFreshTests(S.data!, S.since ? new Set(S.files.filter((fs) => fs.f.hasFresh).map((fs) => fs.f.path)) : null);

  /** Sections of the Code tab in display order (one group per component, or a single one by file). */
  function sections(): { id: string | null | undefined; files: FileState[] }[] {
    const q = S.filter.toLowerCase();
    const vis = S.files.filter((fs) => (!S.since || fs.f.hasFresh) && (!q || fs.f.path.toLowerCase().includes(q)));
    if (!S.data) return [{ id: undefined, files: vis }];
    const byPath = new Map(vis.map((fs) => [fs.f.path, fs]));
    return codeSections(grouping(), mode(), [...byPath.keys()]).map((sec) => ({ id: sec.id, files: sec.paths.map((p) => byPath.get(p)!) }));
  }

  /** Shown files, in screen order: keyboard navigation follows it. */
  function visibleFiles() {
    return sections().flatMap((sec) => sec.files);
  }

  /** The file is shown in the diff of the current mode (a test read from its symbols is not, by component). */
  const shownInDiff = (path: string) => S.files.some((fs) => fs.f.path === path) && (!S.data || fileShownIn(grouping(), mode(), path));

  /** Symbols whose pill is shown (file visible in this mode, line present). */
  function placedSymbols() {
    const out = new Set<number>();
    for (const fs of S.files) if (shownInDiff(fs.f.path)) for (const ks of fs.syms.values()) ks.forEach((k) => out.add(k));
    return out;
  }

  /**
   * Thread shown in a test panel: on the range of a declared test, when the test file is not shown
   * in the diff (hidden by component, or unchanged) and the symbol's pill is.
   */
  function panelSpot(t: ThreadView, placed = placedSymbols()) {
    const at = testOfThread(S.data?.manifest ?? null, t);
    return at && !shownInDiff(t.pos.path) && placed.has(at.sym) ? at : null;
  }

  /** Tab shown at the last render(): the scroll is kept as long as it does not change. */
  let shownTab: Tab | null = null;

  function render() {
    if (!S.data || !S.tab) return;
    renderTop();
    const body = $("#body")!;
    const restore = S.tab === shownTab && (S.tab === "overview" || S.tab === "architecture") ? docScroll() : null;
    // Already on the code: the tree, the diff and their scroll are kept, only the changed files are redrawn.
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
        <aside class="tree"><input class="tfil" id="tfil" placeholder="Filter files…" value="${esc(S.filter)}"><div id="tree"></div>
          <div class="legend"><div><span class="nd"></span>changed since your last round</div><div><span class="mono" style="color:var(--brand-fg)">▏</span>line new since your last round</div></div></aside>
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
      d.review.state === "closed" ? '<span class="pill">closed</span>' : "",
      s.needsHuman ? `<button class="pill k-warn" data-act="tab" data-tab="activity" title="${esc(s.needsHuman)}">human decision needed</button>` : "",
      shownReady(s) ? '<button class="pill k-ok" data-act="tab" data-tab="activity" title="Create the PR from the Activity tab">ready for PR</button>' : "",
      alertPillsHTML(d),
      arch
        ? `<button class="pill ${arch[0]}" data-act="tab" data-tab="architecture" title="Architecture review${s.architecture.by.length ? `: ${esc(s.architecture.by.join(", "))}` : ""}">${arch[1]}</button>`
        : "",
    ].join("");
    const openOn = (tab: "overview" | "architecture") => threads().filter((t) => t.target && !t.draft && t.status !== "resolved" && targetTab(t.target) === tab).length;
    const tabBtn = (k: Tab, label: string, extra: string) =>
      `<button class="tab${S.tab === k ? " on" : ""}" data-act="tab" data-tab="${k}">${label}${extra ? ` <span class="mut">${extra}</span>` : ""}</button>`;
    const cnt = (n: number) => (n ? `${ICON_C}${n}` : "");
    $("#top")!.innerHTML = `<div class="t1"><a class="logo" href="#/" title="Projects" aria-label="Projects"></a><a class="crumb" href="${base}" title="Project reviews">${esc(ctx.projectName)}</a><span class="mut crumb-sep">/</span>
      <span class="ttl" title="${esc(d.review.title)}">${esc(d.review.title)} <span class="mut">#${d.review.id}</span></span>
      <span class="br">${esc(d.review.base)}</span><span class="mut arrow">←</span><span class="br">${esc(d.review.head)}</span>${pills}
      <span class="sp"></span>${participantChipsHTML(d)}
      <button class="btn pri" data-act="send" ${d.review.state === "closed" ? 'disabled title="The review is closed: reopen it to submit."' : ""}>${esc(plan().label)}${d.drafts ? ` <span class="cnt">${d.drafts}</span>` : ""}</button></div>
    <div class="t2">
      <div class="tabs">${tabBtn("overview", "Overview", cnt(openOn("overview")))}${tabBtn("architecture", "Architecture", cnt(openOn("architecture")))}${tabBtn("code", "Code", String(tot))}${tabBtn(
        "activity",
        "Activity",
        `<span class="tx">round </span>${s.round}/${s.maxRounds}`,
      )}</div>
      ${
        S.tab === "code"
          ? `<button class="sw${S.since ? " on" : ""}" data-act="since" ${d.since ? "" : "disabled"} title="${d.since ? "Show only what changed since your last round" : "Available after your first round, when new commits arrive"}"><i></i>Since my last round${d.since ? ` <span class="mut">· ${plural(d.since.commits, "commit")}</span>` : ""}</button>
      ${
        d.codeGroups
          ? `<div class="seg" role="group" aria-label="File grouping"><button data-act="code-mode" data-mode="components" class="${mode() === "components" ? "on" : ""}" title="In the order of the manifest's components">By component</button><button data-act="code-mode" data-mode="files" class="${mode() === "files" ? "on" : ""}" title="All files, in diff order">By file</button></div>`
          : ""
      }
      <span class="sp"></span>
      <div class="seg"><button data-act="view" data-v="unified" class="${S.view === "unified" ? "on" : ""}">Unified</button><button data-act="view" data-v="split" class="${S.view === "split" ? "on" : ""}">Side by side</button></div>
      <button class="ib${S.wrap ? " on" : ""}" data-act="wrap" title="Wrap lines (w)">↵</button>
      <span class="prog">${nv}/${tot} viewed<span class="bar"><i style="width:${tot ? (nv / tot) * 100 : 0}%"></i></span></span>
      <button class="ib${S.panel ? " on" : ""}" data-act="panel" title="Comment list">${ICON_C} ${openCount()}</button>
      <button class="ib" data-act="help" title="Keyboard shortcuts (?)">?</button>`
          : `<span class="sp"></span><span class="mut" style="font-size:11.5px">revision ${s.revision} · ${plural(d.commits.length, "commit")}</span>${
              S.tab === "activity" ? "" : '<button class="ib" data-act="help" title="Keyboard shortcuts (?)">?</button>'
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
        h += `<button class="tgrp" data-act="goto-grp" data-id="${esc(sec.id ?? "")}" title="Go to group"><span class="tgn">${esc(groupName(sec.id))}</span><span class="mut">${sec.files.length}</span></button>`;
      }
      for (const fs of sec.files) {
        const f = fs.f;
        const parts = f.path.split("/");
        const name = parts.pop()!;
        const dir = parts.join("/");
        if (dir !== last) {
          h += `<div class="tdir" title="${esc(dir || "root")}">${esc(dir || "root")}</div>`;
          last = dir;
        }
        const c = threadsOf(fs).filter((t) => t.status !== "resolved").length;
        const stCls = f.status === "added" ? " st-a" : f.status === "deleted" ? " st-d" : "";
        h += `<button class="tf${f.viewed ? " viewed" : ""}${S.curFile === fs.idx ? " on" : ""}" data-act="goto" data-f="${fs.idx}" title="${esc(f.path)}">
          <span class="ck">${f.viewed ? "✓" : ""}</span><span class="tn${stCls}">${esc(name)}</span>
          <span class="tm">${f.hasFresh ? '<span class="nd" title="Changed since your last round"></span>' : ""}${c ? `<span>${ICON_C}${c}</span>` : ""}</span></button>`;
      }
    }
    const hidden = mode() === "components" ? grouping().hiddenTests : [];
    if (hidden.length) {
      h += `<div class="tgrp static" title="All their changed lines are in declared tests: open the symbols' &quot;n tests&quot; pills"><span class="tgn">Tests read from their symbols</span><span class="mut">${hidden.length}</span></div>`;
      h += hidden
        .map((p) => `<button class="tf thid" data-act="ref-file" data-path="${esc(p)}" title="${esc(p)} · opens the by-file view"><span class="ck"></span><span class="tn">${esc(p.split("/").pop()!)}</span></button>`)
        .join("");
    }
    tree.innerHTML = h || '<div class="pempty">No files</div>';
  }

  function groupName(id: string | null) {
    if (id === null) return "Outside components";
    return S.data?.manifest?.current.data.components?.find((c) => c.id === id)?.name ?? id;
  }

  /** Header of a group in By component mode. */
  function groupHeadHTML(id: string | null, shown: number) {
    const d = S.data!;
    // Grouping in effect: in "Since my last round", the tests put back in Outside components count too.
    const groups = grouping().codeGroups;
    const total = id === null ? (groups?.find((g) => g.id === null)?.files.length ?? shown) : groupPaths(groups, id).length;
    const count = `<span class="mut">${shown < total ? `${shown} / ${total} files` : plural(total, "file")}</span>`;
    if (id === null) {
      return `<div class="cgroup out" data-grp=""><div class="cgh"><b>Outside components</b>${count}</div>
        <div class="cgd">Files that match no component (configuration, deletions…) and tests with changed lines outside any declared test.</div></div>`;
    }
    const comps = d.manifest?.current.data.components ?? [];
    const k = comps.findIndex((c) => c.id === id);
    const c = comps[k];
    if (!c) return "";
    const changed = d.manifest!.changedComponents.includes(id)
      ? '<span class="pill k-warn" title="One of its files changed since the manifest was sent">changed since the description</span>'
      : "";
    return `<div class="cgroup" data-grp="${esc(id)}"><div class="cgh"><span class="mut">${k + 1}</span><b>${esc(c.name)}</b>${statusPill(c.status)}${changed}${count}
      <span class="sp"></span><button class="lk" data-act="ref-comp" data-id="${esc(id)}" title="See the component in the architecture">Architecture ↗</button></div></div>`;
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
    if (!S.files.length) blocks.push(["empty", '<div class="empty"><h3>No differences</h3>The reviewed branch changes no file compared to the base.</div>']);
    else if (!blocks.length) blocks.push(["empty", '<div class="empty">No file matches.</div>']);
    let h = "";
    const placed = placedSymbols();
    const lined = threads().filter((t) => !t.target && !panelSpot(t, placed));
    const hiddenThreads = lined.filter((t) => !t.pos.missing && !shownInDiff(t.pos.path));
    const hidden = mode() === "components" ? grouping().hiddenTests : [];
    if (hidden.length) {
      h += `<div class="hnote">${plural(hidden.length, "hidden test file")}, to read from the symbols' "n tests" pills:
        ${hidden.map((p) => `<button class="ref rf" data-act="ref-file" data-path="${esc(p)}" title="Open in the by-file view">${esc(p)}</button>`).join("")}
        <button class="lnk" data-act="code-mode" data-mode="files">Show by file</button></div>`;
    }
    if (hiddenThreads.length) {
      h += `<div class="outside"><div class="olabel">Threads on tests read from their symbols, outside the declared tests</div>${hiddenThreads.map((t) => threadHTML(t)).join("")}</div>`;
    }
    const missing = lined.filter((t) => t.pos.missing);
    if (missing.length) {
      h += `<div class="outside"><div class="olabel">Threads on files no longer in the diff</div>${missing.map((t) => threadHTML(t)).join("")}</div>`;
    }
    if (h) blocks.push(["tail", `<div class="dtail">${h}</div>`]);
    patchDiff(diffEl, blocks);
    syncSel();
  }

  /**
   * Shown diff: one element per block (group header, file, end notes), with the HTML that produced
   * it. A render replaces only the blocks whose HTML changed: ticking "Viewed" or opening a
   * comment rebuilds one file, not the thousands of lines of the others.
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

  /* ---------- declared symbols and tests ---------- */

  /** Code of the test files, by revision head and path: null if the file cannot be read. */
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
        const title = `${s.name}: summary and tests${p.outdated ? " · the symbol's code changed since the description" : ""}`;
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
        ? `<button class="ref rf" data-act="ref-file" data-path="${esc(tp.path)}" data-line="${tp.start}" title="Open in the diff">${esc(placeOf(tp))}</button>`
        : `<code class="ref" title="File unchanged by this review">${esc(placeOf(tp))}</code>`;
      const list = threads().filter((t) => {
        const at = panelSpot(t, placed);
        return at?.sym === k && at.test === j;
      });
      const c = S.composer;
      const composing = !!c?.test && c.editId === undefined && c.test.key === key;
      return `<div class="stest"><div class="sth"><button class="stname" data-act="test-code" data-key="${key}" aria-expanded="${open}" title="${open ? "Collapse the code" : "See the test's code"}"><span class="chev">${open ? "▾" : "▸"}</span>${esc(t.name)}</button>
          ${loc}${tp.outdated ? '<span class="pill" title="The test\'s code changed since the description">code changed since</span>' : ""}
          <span class="sp"></span><button class="btn sm" data-act="test-comment" data-key="${key}">${ICON_C} Comment on this test</button></div>
        ${t.explanation ? `<div class="desc">${md(t.explanation)}</div>` : ""}
        ${open ? testCodeHTML(tp) : ""}${list.map(threadHTML).join("")}${composing ? composerHTML() : ""}</div>`;
    });
    return `<div class="sympanel" data-sympanel="${k}"><div class="sph"><b class="mono">${esc(s.name)}</b><span class="mut mono">${esc(placeOf(p))}</span>
        ${p.outdated ? '<span class="pill" title="The symbol\'s code changed since the manifest was sent">code changed since the description</span>' : ""}
        <span class="sp"></span><button class="x" data-act="sym" data-sym="${k}" aria-label="Close">✕</button></div>
      ${s.summary ? `<div class="desc ssum">${md(s.summary)}</div>` : ""}
      <div class="stl">${testsLabel(s.tests.length)}</div>
      ${tests.join("") || '<div class="stest mut">The manifest links no test to this symbol.</div>'}</div>`;
  }

  /** Lines start..end of a test, highlighted; the lines added by the review are marked. */
  function testCodeHTML(p: LinePosition) {
    const lines = testCode.get(testKey(p.path));
    if (lines === undefined) return '<div class="tcode tmsg">Loading…</div>';
    if (lines === null) return `<div class="tcode tmsg err">Cannot read ${esc(p.path)} in the shown revision.</div>`;
    const fs = S.files.find((x) => x.f.path === p.path && x.f.status !== "deleted");
    const added = new Set(fs ? fs.f.hunks.flatMap((h) => h.lines.filter((l) => l.t === "+").map((l) => l.n!)) : []);
    let h = "";
    for (let n = p.start; n <= Math.min(p.end, lines.length); n++) {
      h += `<div class="tl${added.has(n) ? " add" : ""}"><span class="ln">${n}</span><span class="code">${hl(lines[n - 1] ?? "", p.path, null)}</span></div>`;
    }
    return `<div class="tcode">${h || '<div class="tmsg">Empty range.</div>'}</div>`;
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
    if (S.data?.review.state === "closed") return toast("The review is closed.", true);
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
    // The order changes: the current line stays in view if its file is still shown.
    if (cur && shownInDiff(cur.f.path)) scrollToEl(curEl(), 80, true);
  }

  /** "Read the code" of a component: By component mode, on its group header. */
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
    if (!paths.length) return toast("No file of the diff matches this component.");
    if (!d.codeGroups) return gotoCode(paths[0]!);
    // Session choice, without changing the saved one: the link explicitly asks for this group.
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
      f.status === "added" ? '<span class="tagx">new</span>' : "",
      f.status === "deleted" ? '<span class="tagx">deleted</span>' : "",
      f.status === "renamed" ? `<span class="tagx" title="${esc(f.oldPath)}">renamed</span>` : "",
      f.generated ? '<span class="tagx">generated</span>' : "",
      f.hasFresh && f.status !== "added" ? '<span class="tagx fr" title="Changed since your last round">updated</span>' : "",
    ].join("");
    let body = "";
    if (!col) {
      if (f.binary) body = '<div class="fnote">Binary file.</div>';
      else if (!f.hunks.length) body = `<div class="fnote">${f.status === "renamed" ? `Renamed from ${esc(f.oldPath)}, unchanged.` : "No changed lines (mode change)."}</div>`;
      else {
        const outside = fs.outside.length
          ? `<div class="outside"><div class="olabel">Threads outside the shown lines</div>${fs.outside.map((t) => threadHTML(t)).join("")}</div>`
          : "";
        // A new or deleted file has only one side: it takes the full width, even side by side.
        const oneSide = f.status === "added" || f.status === "deleted";
        body = outside + (S.view === "split" && !oneSide ? splitBody(fs) : unifiedBody(fs));
      }
    }
    return `<section class="file${col ? " collapsed" : ""}${f.viewed ? " viewed" : ""}" id="file-${fs.idx}" data-file="${fs.idx}">
      <div class="fhead"><button class="chev" data-act="collapse" data-f="${fs.idx}" title="Collapse (x)">${col ? "▸" : "▾"}</button>
        <span class="path" title="${esc(f.path)}"><span class="dir">${esc(dir)}</span>${esc(name)}</span>${tags}
        <span class="st"><span class="plus">+${f.additions}</span> <span class="minus">−${f.deletions}</span></span>
        ${c ? `<span class="cc">${ICON_C}${c}</span>` : ""}
        <button class="vw" data-act="viewed" data-f="${fs.idx}" title="Mark as viewed (v)"><span class="box">${f.viewed ? "✓" : ""}</span>Viewed</button></div>
      <div class="fbody">${body}</div></section>`;
  }

  const inSel = (f: number, i: number) => !!S.sel && S.sel.f === f && i >= S.sel.a && i <= S.sel.b;
  function rcls(fs: FileState, i: number) {
    const r = fs.rows[i]!;
    // "sel" and "cur" are set by syncSel after the render: a file's HTML does not change when the cursor moves.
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
    return `<div class="row ${tk(r)}${rcls(fs, i)}" data-f="${fs.idx}" data-i="${i}"><div class="g">${r.o ?? ""}</div><div class="g">${r.n ?? ""}</div><div class="sg">${r.t === "+" ? "+" : r.t === "-" ? "−" : ""}</div><div class="code"><span class="addc" title="Comment · drag for a range">+</span>${hlRow(fs, i)}${pillsHTML(fs, i)}</div>${r.t === "-" ? "" : coverHTML(fs, i)}</div>`;
  }
  function side(fs: FileState, i: number | undefined, sd: "L" | "R") {
    if (i === undefined) return `<div class="side ${sd} blank"></div>`;
    const r = fs.rows[i]!;
    const num = sd === "L" ? r.o : r.n;
    return `<div class="side ${sd} ${tk(r)}${rcls(fs, i)}" data-f="${fs.idx}" data-i="${i}"><div class="g">${num ?? ""}</div><div class="code"><span class="addc">+</span>${hlRow(fs, i)}${sd === "R" ? pillsHTML(fs, i) : ""}</div>${sd === "R" ? coverHTML(fs, i) : ""}</div>`;
  }
  function gapHTML(fs: FileState, g: Gap) {
    const n = g.newTo - g.newFrom + 1;
    return `<div class="gap" data-act="expand" data-f="${fs.idx}" data-gap="${g.id}"><span>⇕</span>Show ${plural(n, "unchanged line")}<span class="mut">· L${g.newFrom}–${g.newTo}</span></div>`;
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
        h += `<div class="thread draft sending"><div class="msg"><div class="who">${who(me())}<span class="pill k-${p.kind}">${KIND_LABEL[p.kind]}</span><span class="when">Adding…</span></div><div class="body">${md(p.text)}</div></div></div>`;
      }
    }
    return h;
  }

  /** An old "Detail" or "Good catch" is edited as a suggestion: these kinds are no longer created. */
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
    // Declared test (or file outside the diff): no code suggestion, since there are no shown lines to replace.
    if (c.test) return renderComposer(c, me(), `${c.test.path.split("/").pop()!} · ${lineLabel({ ...c.test, side: "new" })}`, null);
    const fs = S.files[c.f]!;
    const pos = c.pos ?? selToInput(fs, c.a, c.b);
    return renderComposer(c, me(), `${fs.f.path.split("/").pop()!} · ${lineLabel(pos)}`, lineLabel(pos));
  }

  /* ---------- overview and architecture ---------- */

  /** Threads of a manifest block, followed by the form if it is open on that block. */
  function blockHTML(target: ThreadTarget) {
    // A thread whose target is gone (attention point removed or moved) goes in the section of
    // missing blocks, not under the block that now holds the same index.
    const list = threadsOn(threads(), target).filter((t) => !t.pos.missing);
    const c = S.composer;
    const composing = !!c?.target && c.editId === undefined && sameTarget(c.target, target);
    if (!list.length && !composing) return "";
    return `<div class="tblock">${list.map(threadHTML).join("")}${composing ? composerHTML() : ""}</div>`;
  }

  function missingHTML(tab: "overview" | "architecture") {
    const list = threads().filter((t) => t.target && t.pos.missing && targetTab(t.target) === tab);
    if (!list.length) return "";
    return `<section class="card"><h2>Threads on blocks missing from the current manifest</h2><div class="tblock">${list.map(threadHTML).join("")}</div></section>`;
  }

  const bctx = (): BlockCtx => ({
    view: S.data!,
    manifest: S.data!.manifest!,
    block: blockHTML,
    missing: missingHTML,
    mediaUrl: (mid) => api.mediaUrl(id, mid),
  });

  /** Captures the tab's scroll (page, diagrams, panel) and returns a way to restore it. */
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
    // The general threads (whole review) do not need a manifest: their block stays above the explanation.
    if (!S.data.manifest && S.tab === "overview") doc.innerHTML = `<div class="inner">${generalHTML(threads(), blockHTML)}${noManifestHTML(id, "The rest of the overview")}</div>`;
    else if (!S.data.manifest) doc.innerHTML = noManifestHTML(id, "The architecture (components and diagrams)");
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

  /** After an action on a thread: redraws the current tab. */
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
      ["all", "All", all],
      ["mine", "My round", all.filter(hasMyDraft)],
      ["todo", "To handle", all.filter((t) => !t.draft && t.status !== "resolved")],
    ];
    const list = tabs.find((x) => x[0] === S.panelTab)![2];
    let h = "";
    const m = manifestData();
    const item = (t: ThreadView) => {
      const first = t.comments[0];
      return `<button class="pitem${t.status === "resolved" ? " isres" : ""}" data-act="jump" data-tid="${t.id}"><div class="r1">${avatar(t.author, true)}<b>${esc(t.author.name)}</b>
        <span class="pill k-${t.kind}">${KIND_LABEL[t.kind]}</span><span class="mut${t.target ? "" : " mono"}">${esc(placeLabel(t, m))}</span>
        ${t.draft ? '<span class="pill k-warn">draft</span>' : t.status !== "open" ? `<span class="pill ${STATUS_CLASS[t.status]}">${STATUS_LABEL[t.status]}</span>` : ""}</div>
        <div class="ex">${md(first?.body ?? "")}</div>${t.comments.length > 1 ? `<div class="mut" style="font-size:11px;margin-top:2px">${plural(t.comments.length - 1, "reply", "replies")}</div>` : ""}</button>`;
    };
    // Targeted threads first (the whole review, then the manifest blocks in their order), then the files.
    for (const section of TARGET_SECTIONS) {
      const group = list.filter((t) => t.target && targetSection(t.target) === section).sort((a, b) => targetOrder(a.target!, m) - targetOrder(b.target!, m) || a.id - b.id);
      if (group.length) h += `<div class="pgroup sans">${section}</div>${group.map(item).join("")}`;
    }
    const lined = list.filter((t) => !t.target);
    const paths = [...new Set(lined.map((t) => t.pos.path))].sort();
    for (const path of paths) {
      h += `<div class="pgroup">${esc(path)}</div>`;
      h += lined.filter((x) => x.pos.path === path).sort((a, b) => a.pos.start - b.pos.start).map(item).join("");
    }
    const d = S.data!;
    p.innerHTML = `<div class="ph"><b>Comments</b><span class="sp"></span>${S.wide ? "" : '<button class="x" data-act="panel" aria-label="Close">✕</button>'}</div>
      <div class="ptabs">${tabs.map(([k, l, a]) => `<button class="ptab${S.panelTab === k ? " on" : ""}" data-act="ptab" data-k="${k}">${l} ${a.length}</button>`).join("")}</div>
      <div class="plist">${h || '<div class="pempty">Nothing here.<br>Click a line number to comment.</div>'}</div>
      <div class="pfoot"><button class="btn pri full" data-act="send" ${d.review.state === "closed" ? 'disabled title="The review is closed: reopen it to submit."' : ""}>${esc(plan().label)}${d.drafts ? ` · ${d.drafts}` : ""}</button></div>`;
  }

  function renderStatus() {
    const st = $("#status");
    if (!st) return;
    if (S.tab === "overview" || S.tab === "architecture") {
      const t = S.tcur !== null ? threads().find((x) => x.id === S.tcur) : undefined;
      // Counted on the data: on the architecture, threads are in the DOM only while the panel is open.
      const tab = S.tab;
      const n = threads().filter((x) => x.target && targetTab(x.target) === tab).length;
      st.innerHTML = `<span><kbd>n</kbd><kbd>p</kbd> next / previous thread</span>${S.tab === "architecture" ? "<span><kbd>Esc</kbd> close the panel</span>" : ""}<span><kbd>?</kbd> help</span>
        <span class="sp"></span><span>${t ? `T${t.id} · ${esc(placeLabel(t, manifestData()))}` : plural(n, "thread")}</span>`;
      return;
    }
    if (S.tab !== "code") return;
    let pos = "";
    const P = S.sel ?? (S.cur ? { f: S.cur.f, a: S.cur.i, b: S.cur.i } : null);
    if (P && S.files[P.f]?.rows[P.a]) {
      const fs = S.files[P.f]!;
      pos = `${fs.f.path.split("/").pop()} · ${lineLabel(selToInput(fs, P.a, P.b))}`;
    }
    st.innerHTML = `<span><kbd>j</kbd><kbd>k</kbd> line</span><span><kbd>⇧</kbd>+<kbd>j</kbd> range</span><span><kbd>n</kbd><kbd>p</kbd> hunk</span><span><kbd>]</kbd><kbd>[</kbd> file</span><span><kbd>c</kbd> comment</span><span><kbd>v</kbd> viewed</span><span><kbd>?</kbd> help</span><span class="sp"></span><span class="mono">${esc(pos)}</span>`;
  }

  function renderRefresh() {
    const el = $("#refresh")!;
    el.innerHTML = S.stale
      ? `<div class="refresh"><span>The review changed (new commit or new reply).</span><button class="btn sm pri" data-act="reload">Refresh</button></div>`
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

  /* ---------- activity ---------- */

  function renderActivity() {
    const el = $("#activity");
    if (!el) return;
    const d = S.data!;
    const s = d.summary;
    const r = d.review;
    // Branch gone: the branches offered to relink it load on first view.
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
        html: `<div class="ev"><span class="dot">○</span><div><div class="line1">${who(r.author, true)}<span class="mut">opened the review · ${ago(r.createdAt)}</span></div></div></div>`,
      },
    ];
    for (const v of r.revisions.slice(1)) {
      events.push({
        at: v.at,
        html: `<div class="ev"><span class="dot">⟳</span><div><div class="line1"><b>Revision ${v.n}</b><span class="mono mut">${esc(v.head.slice(0, 8))}</span><span class="mut">new commits · ${ago(v.at)}</span></div></div></div>`,
      });
    }
    for (const x of r.rounds) events.push({ at: x.at, html: roundHTML(x) });
    events.sort((a, b) => b.at.localeCompare(a.at));

    const cols: [string, string, ThreadView[]][] = [
      ["Disputed", "var(--warning)", threads().filter((t) => !t.draft && t.status === "disputed")],
      ["Open", "var(--info)", threads().filter((t) => !t.draft && t.status === "open")],
      ["Fixed, to verify", "var(--brand)", threads().filter((t) => !t.draft && t.status === "fixed")],
      ["Resolved", "var(--success)", threads().filter((t) => !t.draft && t.status === "resolved")],
    ];
    el.innerHTML = `<div class="inner">
      ${banners.join("")}
      ${decisionHTML(d, S.acting)}
      ${participantsHTML(d)}
      <div class="card"><div style="display:flex;gap:8px;align-items:center"><h2 style="margin:0">Description</h2><span class="sp"></span><button class="btn sm" data-act="edit-review">Edit</button>
        <button class="btn sm" data-act="toggle-state">${r.state === "open" ? "Close the review" : "Reopen the review"}</button></div>
        <div class="desc" style="margin-top:10px">${r.description ? md(r.description) : '<span class="mut">No description.</span>'}</div>
        <div class="facts"><span>Owner: ${esc(r.author.name)}${r.author.agent ? " (agent)" : ""}</span><span>${esc(r.head)} → ${esc(r.base)}</span>
          <span>Revision ${s.revision}</span><span>Round ${s.round}/${s.maxRounds}</span><span>${plural(s.blocking, "blocking thread")}</span></div></div>
      <div class="card"><h2>Threads</h2><div class="board">${cols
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
      <div class="card"><h2>History</h2><div class="timeline">${events.map((e) => e.html).join("")}</div></div>
      <div class="card"><h2>Commits of revision ${s.revision}</h2><div class="commits">${d.commits
        .map((c) => `<div><span class="mono mut">${esc(c.sha.slice(0, 8))}</span><span>${esc(c.subject)}</span><span class="sp"></span><span class="mut">${esc(c.author)} · ${ago(c.at)}</span></div>`)
        .join("")}</div></div>
    </div>`;
  }

  function roundHTML(x: Round) {
    const arch = x.scope === "architecture";
    const what =
      x.role === "author"
        ? `<span class="pill k-brand">${arch ? "architecture review request" : "owner's reply"}</span>`
        : `${arch ? '<span class="pill k-brand">architecture</span>' : ""}<span class="pill ${VERDICT_CLASS[x.verdict]}">${VERDICT_LABEL[x.verdict]}</span>`;
    const open = S.openRounds.has(x.id);
    const fb = S.feedback.get(x.id);
    return `<div class="ev"><span class="dot">✉</span><div><div class="line1">${who(x.author, true)}${what}
      <span class="mut">${plural(x.threadIds.length, "comment")} · ${plural(x.commentRefs.length, "reply", "replies")} · revision ${x.revision} · ${ago(x.at)}</span>
      <button class="lk" data-act="round" data-rid="${x.id}">${open ? "Hide" : "See the sent message"}</button></div>
      ${x.body ? `<div class="desc" style="margin-top:4px">${md(x.body)}</div>` : ""}
      ${open ? `<pre class="prompt" style="margin-top:8px">${fb ? esc(fb) : "Loading…"}</pre>` : ""}</div></div>`;
  }

  /* ---------- layers: submit, help, edit ---------- */

  function renderLayer() {
    const el = $("#layer")!;
    if (!S.modal || !S.data) {
      el.innerHTML = "";
      return;
    }
    const d = S.data;
    if (S.modal === "help") {
      const K: string[][] = [
        ["Navigation"], ["j / k", "next / previous line"], ["n / p", "next / previous changed hunk"], ["] / [", "next / previous file"], ["x", "collapse the file"],
        ["Comments"], ["click line no.", "comment on the line"], ["drag", "comment on a range"], ["⇧ + j / k", "extend the selection"], ["c", "comment on the selection"],
        ["s", "suggest code"], ["Alt + 1…3", "comment kind"], ["Ctrl + ↵", "add / send"],
        ["View"], ["v", "mark viewed (moves to the next)"], ["u", "unified / side by side"], ["w", "wrap lines"], ["Esc", "cancel / close"],
        ["click \"n tests\"", "symbol summary and its tests"],
        ["Overview and architecture"], ["n / p", "next / previous thread"], ["← / →", "before / after in an enlarged screenshot"], ["Esc", "close the panel"],
      ];
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" style="width:min(540px,100%)"><div class="mh"><h3>Keyboard shortcuts</h3><button class="x" data-act="close" aria-label="Close">✕</button></div>
        <div class="keys">${K.map((r) => (r.length === 1 ? `<h5>${r[0]}</h5>` : `<span class="k"><kbd>${esc(r[0])}</kbd></span><span>${r[1]}</span>`)).join("")}</div>
        <p class="mut" style="font-size:11.5px;margin:14px 0 0">Select text in the code to quote a precise passage.</p></div></div>`;
    } else if (S.modal === "pr" && S.pr) {
      const p = S.pr;
      let content: string;
      if (p.created) {
        const sh = p.created.share;
        const shared =
          "error" in sh
            ? `<div class="banner" style="--kc:var(--warning)"><b>Review not shared</b><span>${esc(sh.error)}. Share it again with "Sync" (or <code class="mono">lr sync</code>).</span></div>`
            : `<p class="mut" style="font-size:12px">${sh.remote ? `Review pushed to ${esc(sh.remote)}.` : "Review saved locally (no origin remote)."}</p>`;
        const link = /^https?:\/\//.test(p.created.url)
          ? `<a href="${esc(p.created.url)}" target="_blank" rel="noreferrer noopener">${esc(p.created.url)}</a>`
          : `<span class="mono">${esc(p.created.url || "(gh gave no URL)")}</span>`;
        content = `<div class="banner" style="--kc:var(--success);margin-top:12px"><b>Pull request created</b><span>${link}</span></div>${shared}
          <div class="mf"><span class="sp"></span><button class="btn pri" data-act="close">Close</button></div>`;
      } else if (p.error && !p.preview) {
        content = `<div class="banner" style="--kc:var(--destructive);margin-top:12px"><b>Cannot create the PR</b><span>${esc(p.error)}</span></div>
          <div class="mf"><span class="sp"></span><button class="btn" data-act="close">Close</button></div>`;
      } else if (!p.preview) {
        content = '<p class="mut" style="margin:14px 0">Preparing the preview…</p>';
      } else {
        const pv = p.preview;
        content = `<div class="plabel">Command</div><pre class="prompt">${esc(pv.command)}</pre>
          <div class="plabel">PR body</div><pre class="prompt" style="max-height:min(320px,40vh)">${esc(pv.body)}</pre>
          ${pv.notPushed ? `<div class="banner" style="--kc:var(--warning);margin-top:10px"><b>Before creating it</b><span>${esc(pv.notPushed)}</span></div>` : ""}
          ${p.error ? `<div class="banner" style="--kc:var(--destructive);margin-top:10px"><b>Failed</b><span>${esc(p.error)}</span></div>` : ""}
          <div class="mf"><span class="hint" style="margin:0">Created with gh (GitHub CLI), then the review is shared.</span><span class="sp"></span><button class="btn" data-act="close">Cancel</button>
            <button class="btn pri" data-act="pr-create" ${pv.notPushed || S.acting ? "disabled" : ""}>${S.acting ? "Creating…" : "Create PR"}</button></div>`;
      }
      const keep = focusKey(el);
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="Create the pull request" tabindex="-1" style="width:min(680px,100%)">
        <div class="mh"><h3>Create the pull request</h3><span class="mut" style="font-size:12px">${esc(d.review.head)} → ${esc(d.review.base)}</span><button class="x" data-act="close" aria-label="Close">✕</button></div>
        ${content}</div></div>`;
      // Focus enters the dialog and stays there from one render to the next (preview loaded, creation, failure).
      focusModal(el, keep);
    } else if (S.modal === "lightbox" && S.lightbox) {
      const { shots, i } = S.lightbox;
      // Before/after: all images are in the page, only the current one is visible, to switch without delay.
      const nav = shots.length > 1
        ? `<div class="lbnav" data-act="lb-nav"><div class="seg" role="group" aria-label="Compare">${shots
            .map((s, k) => `<button data-act="lb-go" data-i="${k}" class="${k === i ? "on" : ""}" aria-pressed="${k === i}">${s.label}</button>`)
            .join("")}</div><span class="mut">← →</span></div>`
        : "";
      el.innerHTML = `<div class="overlay lb" data-act="close" role="dialog" aria-label="${esc(shots[i]!.alt)}"><button class="x" data-act="close" aria-label="Close">✕</button>
        ${nav}${shots.map((s, k) => `<img src="${esc(s.src)}" alt="${esc(s.alt)}"${k === i ? "" : " hidden"}>`).join("")}</div>`;
    } else if (S.modal === "edit") {
      const r = d.review;
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal"><div class="mh"><h3>Edit the review</h3><button class="x" data-act="close" aria-label="Close">✕</button></div>
        <form id="editf"><label class="field">Title<input name="title" required value="${esc(r.title)}"></label>
        <label class="field">Description<textarea name="description">${esc(r.description)}</textarea></label>
        <label class="field" style="max-width:200px">Maximum rounds<input name="maxRounds" type="number" min="1" value="${r.maxRounds}"></label>
        <div class="mf"><span class="sp"></span><button type="button" class="btn" data-act="close">Cancel</button><button class="btn pri" type="submit">Save</button></div></form></div></div>`;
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
    if (S.data?.review.state === "closed") return toast("The review is closed.", true);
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
      // No automatic scroll: it could jump elsewhere and change the current file; scrollToEl handles it.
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

  /** The architecture panel changes subject: an empty form on the old one goes away with it. */
  function dropIdleComposer() {
    const c = S.composer;
    if (c?.target && c.editId === undefined && !c.text.trim()) S.composer = null;
  }

  /** "Comment" on a manifest block. Architecture threads live in the panel, which opens on the target. */
  function openTargetComposer(target: ThreadTarget) {
    if (S.data?.review.state === "closed") return toast("The review is closed.", true);
    if (target.type === "node" || target.type === "component") {
      const sel = S.arch.sel;
      const m = manifestData();
      const nodeComp =
        sel?.type === "node" ? m?.diagrams?.find((d) => d.id === sel.diagram)?.nodes.find((n) => n.id === sel.id)?.component : undefined;
      // A node's panel also shows its component: it stays open in that case.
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
    if (S.busy) return toast("A save is in progress: try again in a moment.");
    if (!c.text.trim() && !(c.sugg && c.sugg.trim())) {
      const el = $("[data-composer]");
      el?.classList.remove("shake");
      void el?.offsetWidth;
      el?.classList.add("shake");
      return;
    }
    S.busy = true;
    // Line comment: the editor closes and the comment shows at once; a failure reopens the editor.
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
          // Anchors the thread on the shown revision, even if a commit arrived while typing.
          revision: shownRevision(),
        });
      }
      S.lastKind = c.kind;
      // Another editor may have opened during the save (line comment): only this one is closed.
      if (S.composer === c) {
        S.composer = null;
        S.sel = null;
      }
      // Typing in progress in another editor: which field, and where the cursor was.
      const el = document.activeElement;
      const field = el instanceof HTMLTextAreaElement && el.closest("[data-composer]") ? { el, code: el.classList.contains("code-ta"), a: el.selectionStart, b: el.selectionEnd } : null;
      await load();
      // The reload may have redrawn its file: the cursor is put back in the same place, otherwise left alone.
      if (field && !field.el.isConnected && S.composer) {
        const ta = $<HTMLTextAreaElement>(`[data-composer] ${field.code ? ".code-ta" : ".main-ta"}`);
        if (ta) {
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(field.a, field.b);
        }
      }
      toast(`Added to your round · ${plural(S.data!.drafts, "draft")}`);
    } catch (e) {
      S.sending = null;
      const msg = (e as Error).message;
      if (!S.composer || S.composer === c) {
        S.composer = c;
        c.error = msg;
        renderMain();
        focusComposer(false);
      } else {
        // Another editor is open: it is not overwritten, the rejected text stays in the message.
        renderMain();
        toast(`Comment not added (${msg}): "${c.text.slice(0, 80)}${c.text.length > 80 ? "…" : ""}"`, true);
      }
    } finally {
      S.busy = false;
    }
  }

  async function saveReply() {
    const r = S.reply;
    if (!r) return;
    if (S.busy) return toast("A save is in progress: try again in a moment.");
    if (!r.text.trim() && (!r.action || r.action === "dispute")) {
      r.error = r.action === "dispute" ? "Explain why you disagree." : "The reply is empty.";
      renderMain();
      return;
    }
    S.busy = true;
    try {
      await api.reply(id, r.tid, { body: r.text, action: r.action });
      S.reply = null;
      await load();
      toast("Reply added to your round");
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
      toast(`T${tid}: ${action === "resolve" ? "resolved" : action === "reopen" ? "reopened" : action === "fixed" ? "marked fixed" : "disputed"} · to send with your round`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  }

  async function toggleViewed(f: number | null) {
    if (f === null) return;
    const fs = S.files[f];
    if (!fs) return;
    const now = !fs.f.viewed;
    // Shown at once; a failure restores the previous state.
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
      toast(`${fs.f.path.split("/").pop()} viewed · ${n}/${S.files.length}`);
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
    if (!s) return toast("Move to a line (j / k) or click a line number.");
    openComposer({ ...s, kind, sugg });
  }

  /** Switches tab without waiting for the hashchange event (setTab will do nothing more). */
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

  /** Targeted thread: its tab, and for the architecture the panel of its node or component. */
  function jumpToTarget(t: ThreadView & { target: ThreadTarget }) {
    if ((t.target.type === "node" || t.target.type === "component") && !t.pos.missing) S.arch.sel = t.target;
    if (!S.wide) S.panel = false;
    go(targetTab(t.target));
    S.tcur = t.id;
    render();
    reveal($(`#t${t.id}`));
  }

  /** Opens the Code tab on a file, and on a line (new side) if it is known. */
  async function gotoCode(path: string, line?: number) {
    const fs = S.files.find((x) => x.f.path === path);
    if (!fs) return toast(`${path} is not part of the diff.`, true);
    if (!shownInDiff(path)) {
      // Test read from its symbols: switch to the by-file view, which shows it.
      S.mode = "files";
      toast("Test file read from its symbols: by-file view.");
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
            /* the file stays open at the top */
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

  /** n / p in the overview and the architecture: next or previous thread, in page order. */
  function threadStep(d: number) {
    const els = [...app.querySelectorAll<HTMLElement>("#body .thread[data-tid]")];
    if (!els.length) return toast("No threads in this tab.");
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
      // Thread on a test read from its symbol: open the symbol panel and the test's code.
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

  /** Submit button: its label and what it sends depend on the drafts (see sendPlan). */
  const plan = () =>
    sendPlan({ author: isAuthor(), archRequested: S.data!.summary.architecture.state === "requested", threads: threads(), me: me() });

  /**
   * Shows the current editor wherever it is (other tab, collapsed file, closed architecture panel),
   * focuses it and returns its location, for the message.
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
      // Comment on a test: it lives in its symbol's panel, in the symbol's file.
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

  /** Direct submit, without a dialog: comments request changes, none approves. */
  async function doSend() {
    if (!S.data) return;
    if (S.busy) return toast("A save is in progress: try again in a moment.");
    // Without a confirmation dialog, a comment or reply still being typed would be left out.
    const c = S.composer;
    if (c && (c.text.trim() || c.sugg?.trim())) {
      toast(`A comment is being typed (${revealComposer(c)}): add it (Ctrl+Enter) or cancel it before submitting.`, true);
      return;
    }
    const r = S.reply;
    if (r?.text.trim()) {
      toast(`A reply to T${r.tid} is being typed: add it or cancel it before submitting.`, true);
      await jumpTo(r.tid);
      $<HTMLTextAreaElement>(".reply .ta")?.focus({ preventScroll: true });
      return;
    }
    S.busy = true;
    hideFbar();
    const p = plan();
    // Disabled only while submitting: the reload that follows redraws the buttons.
    const buttons = app.querySelectorAll<HTMLButtonElement>('[data-act="send"]');
    buttons.forEach((b) => (b.disabled = true));
    try {
      const round = await api.submit(id, p.verdict, "", p.scope);
      await load();
      const what =
        round.scope === "architecture"
          ? round.role === "author"
            ? "Architecture review requested"
            : "Architecture round sent"
          : round.role === "author"
            ? "Reply sent"
            : p.verdict === "approve"
              ? "Approval sent"
              : "Round sent";
      const n = round.threadIds.length + round.commentRefs.length;
      toast(n ? `${what} · ${plural(n, "item")}` : what);
    } catch (e) {
      buttons.forEach((b) => (b.disabled = false));
      toast((e as Error).message, true);
    } finally {
      S.busy = false;
    }
  }

  /** Before/after zoom: shows another image without rebuilding the dialog (the images stay loaded). */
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

  /* ---------- dialog focus ---------- */

  const FOCUSABLE = 'button:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), input:not([disabled])';

  /** The dialog element that has focus, identified by its action and its text (the render replaces the elements). */
  function focusKey(layer: HTMLElement): string | null {
    const a = document.activeElement as HTMLElement | null;
    return a && layer.contains(a) && a.dataset.act ? `${a.dataset.act}|${a.textContent}` : null;
  }

  /** Puts the focus back on the same element as before the render, otherwise on the main action, otherwise on the dialog. */
  function focusModal(layer: HTMLElement, keep: string | null) {
    const modal = layer.querySelector<HTMLElement>(".modal");
    if (!modal) return;
    const all = [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const same = keep ? all.find((b) => `${b.dataset.act}|${b.textContent}` === keep) : undefined;
    // During creation, the button is disabled: the focus stays on the dialog.
    const target = same ?? (S.acting ? modal : (all.find((b) => b.classList.contains("pri")) ?? all.find((b) => b.closest(".mf")) ?? modal));
    target.focus();
  }

  /** Tab and Shift+Tab stay inside the "Create PR" dialog. */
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

  /* ---------- human decision, PR, branch ---------- */

  /** Runs a human action, one at a time; the view is reloaded after. */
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
      if (!confirm(`Approve the owner's publication ${n}?\nYour verdict overrides the reviewers'; the owner is notified.`)) return;
      const uid = d.publication!.uid;
      await act(() => api.approve(id, uid), () => `Publication ${n} approved · owner notified`);
    } else {
      const active = d.participants.filter((p) => p.role === "reviewer" && p.state === "active").length;
      const msg =
        "Relaunch reviewers?\n\n" +
        "The current verdicts (reviewers and human) no longer count" +
        (active ? `, ${active === 1 ? "1 active reviewer stops" : `${active} active reviewers stop`}` : "") +
        ", and the round limit starts again from zero.\nThe owner is notified to launch new reviewers.";
      if (!confirm(msg)) return;
      await act(() => api.relaunch(id), () => "Reviewers relaunched · owner notified");
    }
  }

  async function openPr() {
    // Focus returns to the original button on close (or to its replacement after a render).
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
      toast("Pull request created");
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
    const ok = await act(() => api.link(id, branch), (res) => `Review relinked to ${res.head}`);
    if (ok) S.link = null;
  }

  /* ---------- events ---------- */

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
        if (a.dataset.side === "reviewer") await quickAction(tid!, "reopen", "Decision: this must be fixed.");
        else await quickAction(tid!, "resolve", "Decision: keep it as is.");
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
            // Thread on a test outside the diff (symbol panel): the label comes from its position.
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
          toast("Draft deleted");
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
        toast(S.since ? "Only what changed since your last round" : "The whole diff");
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
          /* unreadable target: ignored */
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
          // The zoom is a scale (1 = natural size): in Changes, the before and after, of different widths,
          // keep the same proportions. The current scale is read from the first diagram shown.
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
        // Closing notifies the owner and the active reviewers, reopening notifies the owner.
        const agents = S.data!.participants.length > 0;
        if (closing && !confirm(`Close review #${id}?${agents ? "\nThe owner and the active reviewers are notified and stop." : ""}`)) break;
        try {
          await api.patch(id, { state: closing ? "closed" : "open" });
          await load();
          toast(closing ? `Review closed${agents ? " · agents notified" : ""}` : `Review reopened${agents ? " · owner notified" : ""}`);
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
    // A group header belongs to its first file: once on it, that file is the current one.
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
      // A diagram node (SVG) and a component card have no native keyboard click.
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
    /** null: address without a suffix (the overview if there is a manifest, otherwise the code). */
    setTab(tab: Tab | null) {
      const next = tab ?? (S.data ? defaultTab(!!S.data.manifest) : null);
      if (S.tab === next) return;
      S.tab = next;
      render();
    },
    /** Another participant wrote: reload, unless the user is typing. */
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
