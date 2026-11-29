import type { CommentAction, FileView, Kind, LinePosition, ProofReproduction, ReviewView, Round, ThreadTarget, ThreadView } from "../src/core/model.ts";
import { shortSha } from "../src/core/text.ts";
import { orphanFixes, sameActor, shownReady } from "../src/core/approval.ts";
import { LARGE_DIFF_LINES } from "../src/core/generated.ts";
import { componentSentence, targetExists, toTarget } from "../src/core/manifest.ts";
import type { LinkCandidates, PrCreated, PrPreview, ProjectApi } from "./api.ts";
import { alertPillsHTML, bannersHTML, createPrBoxHTML, decisionHTML, participantChipsHTML, participantsHTML, readinessPillHTML, sendPlan, verifyLeftHTML } from "./status.ts";
import { architectureHTML, archPanelHTML, componentPaths, dgBoxKey, diagramLayout, statusPill, type ArchState } from "./architecture.ts";
import {
  codeSections, effectiveMode, fileShownIn, groupPaths, loadOrTell, placeOf, readCodeMode, saveCodeMode, testOfThread, testsLabel,
  withFreshTests,
  type CodeMode,
} from "./code.ts";
import type { DiagramMode } from "./diagram.ts";
import { coverSym, defaultSugg, type FileDiffModel, fileDiffModel, type Gap, gapOf, isOnFile, type LineAt, lineAt, type Row, rowIndexAt, rowOf, sameRows, selToInput, threadsOf } from "./diffmodel.ts";
import { attentionAtLines, attentionByFile, attentionByGroup, attentionHTML, decisionOptions, pickToast, typedOther, undescribedFiles } from "./attention.ts";
import { choicePlan, viewerChoices } from "../src/core/choice.ts";
import { componentFileLines, pointHome } from "./components.ts";
import { lockFormat, type LockSummary, summarizeLock } from "../src/core/lockfile.ts";
import { lockCountLabel, lockRawBarHTML, lockTableHTML } from "./lockview.ts";
import { fingerprint, type LightboxShot, lightboxShots, mediaBodyHTML, type MediaInfo, type MediaState } from "./overview.ts";
import { isBlankImage } from "../src/core/blank.ts";
import { type CodeJump, codeJump, DEFAULT_TAB, parseReviewHash, reviewHash, type RouteZoom, shownTab as tabShown, type Tab } from "./route.ts";
import { settleScroll } from "./scroll.ts";
import { pointFoldKey, summaryHTML } from "./summary.ts";
import { commentBtn, generalCardHTML, noManifestHTML, REVIEW_TARGET, sameTarget, targetKey, targetShort, targetTab, threadsOn, type BlockCtx } from "./targets.ts";
import { readThreadFilter, saveThreadFilter, type ThreadFilter, threadListHTML } from "./threadlist.ts";
import { composerHTML as renderComposer, lineLabel, placeLabel, threadHTML as renderThread, type ThreadUi } from "./threads.ts";
import { avatar, ICON_C, ICON_T, KIND_LABEL, KIND_ORDER, STATUS_CLASS, STATUS_LABEL, toast, VERDICT_CLASS, VERDICT_LABEL, who } from "./ui.ts";
import { ago, esc, hl, md, plural, UI_SCALE, wdiff, worktreeTag } from "./util.ts";
import { type DiffLayout, hintPending, markHintSeen, readLayout, readWrap, saveLayout, saveWrap, shownLayout, toggledLayout, viewMenuHTML, type LayoutChoice } from "./viewmenu.ts";
import { autoSince, decisionNote, decisionNoteHTML, sinceBannerHTML } from "./onboarding.ts";
import { checksListHTML } from "./checks.ts";
import { HELP_TERMS, TERMS, termAttrs, termText, VERDICT_TERM } from "./terms.ts";
import { mountTips } from "./tooltip.ts";
import { imageRef } from "../src/core/mediaref.ts";

interface FileState extends FileDiffModel {
  idx: number;
  f: FileView;
  wcache: Map<number, [number, number] | null>;
  hcache: Map<number, string>;
  full: string[] | null;
  expanded: Set<number>;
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
  pos?: { side: "new" | "old"; start: number; end: number };
  target?: ThreadTarget;
  /** Where a comment on a block was opened in the Code tab (an attention point shown there). */
  at?: string;
  test?: { key: string; path: string; start: number; end: number };
  error?: string;
}

export type { Tab } from "./route.ts";

const ARCH_PILL: Record<ReviewView["summary"]["architecture"]["state"], [string, string] | null> = {
  none: null,
  requested: ["k-warn", "architecture: review requested"],
  approved: ["k-ok", "architecture approved"],
  changes: ["k-fix", "architecture: changes requested"],
};
const fullCache = new Map<string, string[]>();
// Lockfile summaries by both blobs; null when the lockfile could not be read.
const lockCache = new Map<string, LockSummary | null>();
const lockLoading = new Set<string>();
const lockKey = (f: FileView) => `${f.oldPath}@${f.oldBlob}>${f.path}@${f.newBlob}`;

export function mountReview(
  root: HTMLElement,
  ctx: { pid: string; projectName: string; worktree: string | null; api: ProjectApi },
  id: number,
  initialTab: Tab | null,
  navigate: (hash: string) => void,
  initialZoom: RouteZoom = {},
) {
  const api = ctx.api;
  const base = `#/p/${ctx.pid}`;
  const S = {
    tab: initialTab as Tab | null,
    /** The component expanded in place in the Summary (ADR 0031). */
    comp: (initialTab === "summary" ? (initialZoom.component ?? null) : null) as string | null,
    /** The file the Code tab was opened on from a component's "diff →": the breadcrumb leads back to the component. */
    crumb: (initialTab === "code" && initialZoom.component && initialZoom.file ? { component: initialZoom.component, file: initialZoom.file } : null) as {
      component: string;
      file: string;
    } | null,
    /** Where the last jump inside the Code tab went (ADR 0034): the address carries it, so Back returns before it. */
    jump: codeJump(initialTab, initialZoom) as CodeJump | null,
    data: null as ReviewView | null,
    files: [] as FileState[],
    layout: readLayout(),
    drawn: "unified" as DiffLayout,
    menu: false,
    hint: hintPending(),
    wrap: readWrap(),
    since: false,
    filter: "",
    mode: readCodeMode(),
    symOpen: new Set<number>(),
    symAt: new Map<number, { f: number; i: number }>(),
    sending: null as { f: number; b: number; text: string; kind: Kind } | null,
    testOpen: new Set<string>(),
    manifestN: 0,
    collapsed: new Set<string>(),
    lockAuto: new Set<string>(),
    lockRaw: new Set<string>(),
    lockPatches: new Set<string>(),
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
    pr: null as { preview: PrPreview | null; error: string | null; created: PrCreated | null } | null,
    link: null as { list: LinkCandidates | null; error: string | null } | null,
    acting: false,
    prReturn: null as HTMLElement | null,
    lightbox: null as { shots: LightboxShot[]; i: number } | null,
    media: { info: new Map<string, MediaInfo>(), split: new Map<string, number>() },
    arch: { mode: "changes" as DiagramMode, zoom: new Map(), sel: null } as ArchState,
    tcur: null as number | null,
    curFile: 0,
    wide: false,
    stale: false,
    busy: false,
    /** The "Create the PR once ready" checkbox of the human's approve: checked by default. */
    createPr: true,
    feedback: new Map<number, string>(),
    openRounds: new Set<number>(),
    attOpen: new Set<number>(),
    /**
     * What the viewer typed in a decision's "Other…", by the point's index, until they choose it. The point's text
     * goes with it: a new manifest that puts another point at that index does not inherit it.
     */
    otherText: new Map<number, { point: string; value: string }>(),
    shown: new Set<number>(),
    folds: {} as Record<string, boolean>,
    showResolved: false,
    sinceNote: false,
  };

  root.innerHTML = `<div class="app" id="rv">
    <div class="top" id="top"></div>
    <div id="notes"></div>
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

  const me = () => S.data!.me;
  const isAuthor = () => !!S.data && sameActor(S.data.review.author, S.data.me);
  const threads = () => S.data?.threads ?? [];
  const isMineDraft = (t: ThreadView) => t.draft && sameActor(t.author, me());
  const hasMyDraft = (t: ThreadView) => isMineDraft(t) || t.comments.some((c) => c.draft && sameActor(c.author, me()));
  const hasDiagrams = () => !!S.data?.manifest?.current.data.diagrams?.length;
  /** Shows the asked tab, or the one that replaces it (Architecture without diagrams), and keeps the address in step. */
  function showTab(asked: Tab) {
    S.tab = tabShown(asked, hasDiagrams());
    if (S.tab === asked) return;
    show(reviewHash(ctx.pid, id, S.tab, zoomOf(S.tab)));
    history.replaceState(history.state, "", here);
  }
  /** What the address says past the tab: the expanded component in the Summary, the breadcrumb's in the Code tab. */
  function zoomOf(tab: Tab | null): RouteZoom {
    if (tab === "summary" && S.comp) return { component: S.comp };
    if (tab === "code") return { ...S.crumb, ...S.jump };
    return {};
  }
  /** The threads on lines of code: the Code tab and its comments panel list only these. */
  const codeThreads = () => threads().filter((t) => !t.target);
  const openCount = () => codeThreads().filter((t) => !t.draft && t.status !== "resolved").length;

  async function load(first = false) {
    const keepScroll = diffEl?.scrollTop ?? 0;
    try {
      S.data = await api.view(id);
    } catch (e) {
      const msg = (e as Error).message;
      const title = msg.startsWith("This review's commits are missing") ? "Commits missing" : "Review not found";
      $("#body")!.innerHTML = `<div class="empty"><h3>${title}</h3>${esc(msg)}<p><a href="${base}">Back to the list</a></p></div>`;
      $("#top")!.innerHTML = "";
      return;
    }
    S.stale = false;
    S.sending = null;
    showTab(S.tab ?? DEFAULT_TAB);
    if (S.arch.sel && !targetExists(S.data.manifest?.current.data, S.arch.sel)) S.arch.sel = null;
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
        if (f.viewed || f.generated || f.additions + f.deletions > LARGE_DIFF_LINES) S.collapsed.add(f.path);
        if (!f.viewed && lockFormat(f.path) && !f.binary) S.lockAuto.add(f.path);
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
      if (autoSince(S.data)) S.since = S.sinceNote = true;
      layout();
      S.panel = S.wide;
      const vis = visibleFiles();
      if (vis[0]) S.curFile = vis[0].idx;
      const first = vis.find((fs) => rowsShown(fs));
      const i = first?.rows.findIndex((r) => r.t !== " ") ?? -1;
      if (first && i >= 0) S.cur = S.anchor = { f: first.idx, i };
    } else if (S.cur && !S.files[S.cur.f]?.rows[S.cur.i]) {
      S.cur = S.anchor = null;
      S.sel = null;
    }
    render();
    if (diffEl) diffEl.scrollTop = keepScroll;
    if (first && S.tab === "code") void replayJump();
    autoExpand();
    loadLocks();
  }

  // A lockfile shows the table of its version changes instead of its diff, unless the user asked
  // for the diff or a thread sits on its lines. It opens once its summary is read, if it was only
  // folded for being generated; when it cannot be read it stays a folded generated file.
  const lockOf = (fs: FileState) => lockCache.get(lockKey(fs.f)) ?? null;
  const lockShown = (fs: FileState) => !!lockOf(fs) && !S.lockRaw.has(fs.f.path) && !threadsOf(fs.f, threads()).length;
  const rowsShown = (fs: FileState) => !S.collapsed.has(fs.f.path) && !lockShown(fs);

  async function loadLocks() {
    const todo = S.files.filter(
      (fs) => lockFormat(fs.f.path) && !fs.f.binary && fs.f.hunks.length && !lockCache.has(lockKey(fs.f)) && !lockLoading.has(lockKey(fs.f)),
    );
    if (!todo.length) return;
    const rev = shownRevision();
    await Promise.all(
      todo.map(async (fs) => {
        const f = fs.f;
        const key = lockKey(f);
        const missing = (side: "old" | "new") => (side === "old" ? f.status === "added" : f.status === "deleted");
        const text = async (side: "old" | "new") =>
          missing(side) ? null : (await api.file(id, side === "old" ? f.oldPath : f.path, side, rev)).lines.join("\n");
        lockLoading.add(key);
        try {
          const [before, after] = await Promise.all([text("old"), text("new")]);
          lockCache.set(key, summarizeLock(f.path, before, after));
        } catch {
          // A failed request is not cached: the next reload of the review tries again.
        } finally {
          lockLoading.delete(key);
        }
      }),
    );
    for (const fs of todo) {
      if (!lockCache.has(lockKey(fs.f))) continue;
      // Unfolded only to show its summary: with a thread on it, the lockfile shows its raw diff and stays folded.
      if (lockShown(fs) && S.lockAuto.has(fs.f.path) && !fs.f.viewed) S.collapsed.delete(fs.f.path);
      S.lockAuto.delete(fs.f.path);
    }
    renderDiff();
  }

  function build(fs: FileState) {
    const m = fileDiffModel(fs.f, fs.full, fs.expanded, threads(), S.data?.manifest ?? null);
    if (!sameRows(fs.rows, m.rows)) {
      fs.wcache = new Map();
      fs.hcache = new Map();
      for (const [k, at] of S.symAt) if (at.f === fs.idx) S.symAt.delete(k);
    }
    Object.assign(fs, m);
  }

  function coverHTML(fs: FileState, i: number) {
    const k = coverSym(fs, i, S.data!.manifest!);
    if (k === null) return "";
    const s = S.data!.manifest!.current.data.symbols![k]!;
    const at = S.symAt.get(k);
    const on = S.symOpen.has(k) && !!at && at.f === fs.idx && at.i === i;
    return `<button class="addt${s.tests.length ? "" : " none"}${on ? " on" : ""}" data-act="sym-at" data-f="${fs.idx}" data-i="${i}" title="Tests of ${esc(s.name)}">${ICON_T}${testsLabel(s.tests.length)}</button>`;
  }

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

  function layout() {
    const w = app.clientWidth;
    S.wide = w >= 1180 * UI_SCALE;
    app.classList.toggle("narrow", w < 700 * UI_SCALE);
  }

  const mode = (): CodeMode => effectiveMode(S.mode, S.data?.codeGroups ?? null);

  const grouping = () => withFreshTests(S.data!, S.since ? new Set(S.files.filter((fs) => fs.f.hasFresh).map((fs) => fs.f.path)) : null);

  function sections(): { id: string | null | undefined; files: FileState[] }[] {
    const q = S.filter.toLowerCase();
    const vis = S.files.filter((fs) => (!S.since || fs.f.hasFresh) && (!q || fs.f.path.toLowerCase().includes(q)));
    if (!S.data) return [{ id: undefined, files: vis }];
    const byPath = new Map(vis.map((fs) => [fs.f.path, fs]));
    return codeSections(grouping(), mode(), [...byPath.keys()]).map((sec) => ({ id: sec.id, files: sec.paths.map((p) => byPath.get(p)!) }));
  }

  function visibleFiles() {
    return sections().flatMap((sec) => sec.files);
  }

  const shownInDiff = (path: string) => S.files.some((fs) => fs.f.path === path) && (!S.data || fileShownIn(grouping(), mode(), path));

  function placedSymbols() {
    const out = new Set<number>();
    for (const fs of S.files) if (shownInDiff(fs.f.path)) for (const ks of fs.syms.values()) ks.forEach((k) => out.add(k));
    return out;
  }

  function panelSpot(t: ThreadView, placed = placedSymbols()) {
    const at = testOfThread(S.data?.manifest ?? null, t);
    return at && !shownInDiff(t.pos.path) && placed.has(at.sym) ? at : null;
  }

  let shownTab: Tab | null = null;

  function render() {
    if (!S.data || !S.tab) return;
    if (S.tab !== "code") S.menu = false;
    renderTop();
    renderSinceNote();
    const body = $("#body")!;
    const restore = S.tab === shownTab && (S.tab === "summary" || S.tab === "architecture") ? docScroll() : null;
    const reuse = S.tab === "code" && shownTab === "code" && !!diffEl?.isConnected;
    // A reply or a resolve in the Whole review card re-renders the History tab: keep its scroll.
    const historyTop = S.tab === "history" && shownTab === "history" ? ($("#activity")?.scrollTop ?? 0) : 0;
    shownTab = S.tab;
    if (S.tab === "history") {
      diffEl = null;
      body.innerHTML = `<div class="activity" id="activity"></div>`;
      renderActivity();
      $("#activity")!.scrollTop = historyTop;
      $("#status")!.hidden = true;
    } else if (S.tab === "summary" || S.tab === "architecture") {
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
      watchRoom(diffEl);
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
    const plus = d.files.reduce((n, f) => n + f.additions, 0);
    const minus = d.files.reduce((n, f) => n + f.deletions, 0);
    const stats = `<span class="dstat" title="${plural(d.files.length, "file")} changed"><span class="plus">+${plus}</span> <span class="minus">−${minus}</span></span>`;
    const arch = ARCH_PILL[s.architecture.state];
    const pills = [
      d.review.state === "closed" ? '<span class="pill">closed</span>' : "",
      s.needsHuman ? `<button class="pill k-warn" data-act="tab" data-tab="history" title="${esc(s.needsHuman)}">human decision needed</button>` : "",
      readinessPillHTML(s, d.review.state === "open"),
      s.autoApprove ? `<span class="pill" title="The user said they will not review: the agents' approval is enough for the PR">auto-approved</span>` : "",
      alertPillsHTML(d),
      arch
        ? `<button class="pill ${arch[0]}" data-act="tab" data-tab="${hasDiagrams() ? "architecture" : "summary"}"${termAttrs("architecture-review", false)} title="Architecture review${s.architecture.by.length ? `: ${esc(s.architecture.by.join(", "))}` : ""}">${arch[1]}</button>`
        : "",
    ].join("");
    const openOn = (tab: "summary" | "architecture") =>
      threads().filter((t) => t.target && !t.draft && t.status !== "resolved" && targetTab(t.target, hasDiagrams()) === tab).length;
    const tabBtn = (k: Tab, label: string, extra: string) =>
      `<button class="tab${S.tab === k ? " on" : ""}" data-act="tab" data-tab="${k}">${label}${extra ? ` <span class="mut">${extra}</span>` : ""}</button>`;
    const cnt = (n: number) => (n ? `${ICON_C}${n}` : "");
    const focused = document.activeElement instanceof HTMLElement && document.activeElement.closest("#top .vm") ? document.activeElement : null;
    const refocus = focused && `[data-act="${focused.dataset.act}"]${focused.dataset.v ? `[data-v="${focused.dataset.v}"]` : ""}${focused.dataset.mode ? `[data-mode="${focused.dataset.mode}"]` : ""}`;
    $("#top")!.innerHTML = `<div class="t1"><a class="logo" href="#/" title="Projects" aria-label="Projects"></a><a class="crumb" href="${base}" title="Project reviews">${esc(ctx.projectName)}</a>${worktreeTag(ctx.worktree)}<span class="mut crumb-sep">/</span>
      <span class="ttl" title="${esc(d.review.title)}">${esc(d.review.title)} <span class="mut">#${d.review.id}</span></span>
      <span class="br">${esc(d.review.base)}</span><span class="mut arrow">←</span><span class="br">${esc(d.review.head)}</span>${stats}${pills}
      <span class="sp"></span>${participantChipsHTML(d)}
      ${sendHTML()}</div>
    <div class="t2">
      <div class="tabs">${tabBtn("summary", "Summary", cnt(openOn("summary")))}${
        hasDiagrams() ? tabBtn("architecture", "Architecture", cnt(openOn("architecture"))) : ""
      }${tabBtn("code", "Code", "")}${tabBtn("history", "History", "")}</div>
      ${
        S.tab === "code"
          ? `<button class="sw${S.since ? " on" : ""}" data-act="since" ${d.since ? "" : "disabled"} title="${d.since ? "Show only what changed since your last round" : "Available after your first round, when new commits arrive"}"><i></i>Since my last round${d.since ? ` <span class="mut">· ${plural(d.since.commits, "commit")}</span>` : ""}</button>
      ${crumbHTML()}
      <span class="sp"></span>
      ${viewMenuHTML({ open: S.menu, mode: d.codeGroups ? mode() : null, layout: S.layout, shown: layoutNow(), wrap: S.wrap, panel: S.panel, comments: openCount() })}`
          : `<span class="sp"></span>${
              S.tab === "history" ? "" : '<button class="ib" data-act="help" title="Help and keyboard shortcuts (?)" aria-label="Help">?</button>'
            }`
      }
    </div>`;
    if (refocus) app.querySelector<HTMLElement>(`#top ${refocus}`)?.focus();
  }

  /** "← Component › file": back to the component's card in the Summary, where the file was opened from (ADR 0031). */
  function crumbHTML() {
    const c = S.crumb;
    const comp = c && S.data?.manifest?.current.data.components?.find((x) => x.id === c.component);
    if (!c || !comp) return "";
    return `<span class="ccrumb"><button class="lnk" data-act="crumb-back" title="Back to the component in the Summary">← ${esc(comp.name)}</button><span class="mut"> › </span><span class="mono" title="${esc(c.file)}">${esc(c.file.split("/").pop()!)}</span></span>`;
  }

  const note = () => {
    const d = S.data!;
    const p = plan();
    return decisionNote({
      me: d.me,
      author: isAuthor(),
      verdict: p.verdict,
      architecture: p.scope === "architecture",
      files: d.files,
      threads: d.threads,
      participants: d.review.participants,
    });
  };

  function sendHTML() {
    const d = S.data!;
    // Closed review, or a send the plan refuses (a second approval): disabled, with the reason as its title.
    const off = sendDisabled(d);
    const lines = off ? [] : note();
    const p = plan();
    if (p.pr) return `<button class="btn pri" data-act="pr-open" ${S.acting ? "disabled" : ""}>${esc(p.label)}</button>`;
    const btn = `<button class="btn pri" data-act="send" ${off || (lines.length ? 'aria-describedby="dnote"' : "")}>${esc(p.label)}${d.drafts ? ` <span class="cnt">${d.drafts}</span>` : ""}</button>`;
    // An approval of the code (not a repeat of one): it carries the "Create the PR once ready" choice.
    const box = !off && p.verdict === "approve" && !p.scope && !isAuthor() ? createPrBoxHTML(S.createPr, S.busy) : "";
    return lines.length || box ? `<span class="sendw">${box}${btn}${decisionNoteHTML(lines)}</span>` : btn;
  }

  /** The fixes only this human can verify, once they approved: the PR waits on them (ADR 0005). */
  function fixesLeftToMe(): number[] {
    const d = S.data;
    if (!d || d.review.state !== "open" || d.me.agent || isAuthor() || !d.summary.humanApprover || d.summary.pr) return [];
    return orphanFixes({ ...d.review, threads: d.threads }).map((x) => x.thread.id);
  }

  function renderSinceNote() {
    const el = $("#notes");
    if (!el) return;
    const d = S.data;
    const since = d?.since && S.since && S.sinceNote && S.tab === "code" ? sinceBannerHTML(d.since) : "";
    const html = verifyLeftHTML(fixesLeftToMe(), S.busy) + since;
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  function renderTree() {
    const tree = $("#tree");
    if (!tree) return;
    let h = "";
    for (const sec of sections()) {
      let last: string | null = null;
      if (sec.id !== undefined) {
        const sentence = sec.id === null ? "" : componentSentence(S.data?.manifest?.current.data.components?.find((c) => c.id === sec.id) ?? {});
        h += `<button class="tgrp" data-act="goto-grp" data-id="${esc(sec.id ?? "")}" title="Go to group"><span class="tgt"><span class="tgn">${esc(groupName(sec.id))}</span><span class="mut">${sec.files.length}</span></span>${
          sentence ? `<span class="tgs">${esc(sentence)}</span>` : ""
        }</button>`;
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
        const c = threadsOf(fs.f, threads()).filter((t) => t.status !== "resolved").length;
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

  function groupHeadHTML(id: string | null, shown: number) {
    const d = S.data!;
    const groups = grouping().codeGroups;
    const total = id === null ? (groups?.find((g) => g.id === null)?.files.length ?? shown) : groupPaths(groups, id).length;
    const count = `<span class="mut">${shown < total ? `${shown} / ${total} files` : plural(total, "file")}</span>`;
    if (id === null) {
      return `<div class="cgroup out" data-grp=""><div class="cgh"><b>Outside components</b>${count}</div>
        <div class="cgd">Files that match no component (configuration, deletions…) and tests with changed lines outside any declared test.${
          undescribed().size ? ` Files marked "not described yet" appeared after the owner described the branch.` : ""
        }</div></div>`;
    }
    const comps = d.manifest?.current.data.components ?? [];
    const c = comps.find((x) => x.id === id);
    if (!c) return "";
    const changed = d.manifest!.changedComponents.includes(id)
      ? '<span class="pill k-warn" title="One of its files changed since the owner described it">changed since the description</span>'
      : "";
    // The component's banner: its level-2 content in compact form (ADR 0031); its points follow it.
    const sentence = componentSentence(c);
    const { key } = componentFileLines(d, id);
    const keys = key.length
      ? `<div class="cgk">${key.map((f) => `<button class="lnk" data-act="ref-file" data-path="${esc(f.path)}" title="${esc(f.path)}">${esc(f.path.split("/").pop()!)}</button><span class="mut">${esc(f.note ?? "")}</span>`).join("")}</div>`
      : "";
    return `<div class="cgroup${c.supporting ? " sup" : ""}" data-grp="${esc(id)}"><div class="cgh"><b>${esc(c.name)}</b>${statusPill(c.status)}${c.supporting ? '<span class="pill">supporting</span>' : ""}${changed}${count}
      <span class="sp"></span><button class="lk" data-act="ref-comp" data-id="${esc(id)}" title="Open the component in the Summary">Summary ↗</button>${
        hasDiagrams() ? `<button class="lk" data-act="comp" data-id="${esc(id)}" title="See the component in the architecture">Architecture ↗</button>` : ""
      }</div>${sentence ? `<div class="cgd">${md(sentence)}</div>` : ""}${
        c.changes?.length ? `<ul class="cchg">${c.changes.map((x) => `<li>${md(x)}</li>`).join("")}</ul>` : ""
      }${keys}</div>`;
  }

  const layoutNow = () => shownLayout(S.layout, diffEl?.clientWidth ?? app.clientWidth);

  function renderDiff() {
    if (!diffEl) return;
    S.drawn = layoutNow();
    diffEl.classList.toggle("wrap", S.wrap);
    const blocks: [string, string][] = [];
    const secs = sections();
    const points = attentionPlaces(secs);
    linePoints = points;
    for (const sec of secs) {
      const head = sec.id !== undefined ? groupHeadHTML(sec.id, sec.files.length) : "";
      if (head) blocks.push([`g:${sec.id ?? ""}`, head]);
      const ga = sec.id !== undefined ? points.html(`g:${sec.id ?? ""}`) : "";
      if (ga) blocks.push([`a:g:${sec.id ?? ""}`, ga]);
      for (const fs of sec.files) {
        const fa = sec.id === undefined ? points.html(`f:${fs.f.path}`) : "";
        if (fa) blocks.push([`a:f:${fs.idx}`, fa]);
        blocks.push([`f:${fs.idx}`, fileHTML(fs)]);
      }
    }
    if (!S.files.length) blocks.push(["empty", '<div class="empty"><h3>No differences</h3>The reviewed branch changes no file compared to the base.</div>']);
    else if (!secs.some((sec) => sec.files.length)) blocks.push(["empty", '<div class="empty">No file matches.</div>']);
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

  const undescribed = () => undescribedFiles(S.data?.manifest ?? null, grouping());
  /** The points of the diff being drawn, so that each row can show the ones that cite its line. */
  let linePoints: { html(key: string): string } | null = null;

  function attentionPlaces(secs: { id: string | null | undefined; files: FileState[] }[]) {
    const mv = S.data?.manifest;
    const at = new Map<string, number[]>();
    if (mv?.current.data.attention?.length) {
      const g = grouping();
      // A point that cites a line is shown at that line, with its actions, when the line is in sight (ADR 0031).
      const atLine = new Map<string, number[]>();
      for (const [path, byLine] of attentionAtLines(mv, S.data!.files)) {
        const fs = S.files.find((x) => x.f.path === path);
        if (!fs || !rowsShown(fs) || !secs.some((sec) => sec.files.includes(fs))) continue;
        for (const [line, list] of byLine) {
          if (!fs.rows.some((r) => r.n === line && r.t !== "-")) continue;
          at.set(`l:${fs.idx}:${line}`, list);
          atLine.set(path, [...(atLine.get(path) ?? []), ...list]);
        }
      }
      if (secs.some((sec) => sec.id !== undefined)) {
        for (const [gid, list] of attentionByGroup(mv, g, S.data!.files)) at.set(`g:${gid ?? ""}`, list);
      } else {
        const order = secs.flatMap((sec) => sec.files.map((fs) => fs.f.path));
        for (const [path, list] of attentionByFile(mv, g, S.data!.files, order)) {
          // Shown at its line: not above the file too.
          const rest = list.filter((i) => !atLine.get(path)?.includes(i));
          if (rest.length) at.set(`f:${path}`, rest);
        }
      }
    }
    const c = S.composer;
    const composing = c?.target?.type === "attention" && c.editId === undefined ? c.target.index : null;
    let composeAt: string | null = null;
    if (composing !== null) {
      const places = [...at].filter(([, list]) => list.includes(composing)).map(([key]) => key);
      composeAt = c!.at && places.includes(c!.at) ? c!.at : (places[0] ?? null);
    }
    return {
      html: (key: string) =>
        mv && at.get(key)?.length
          ? attentionHTML(at.get(key)!, {
              manifest: mv,
              threads: threads(),
              open: S.attOpen,
              at: key,
              composer: (i) => (i === composing && key === composeAt ? `<div class="tblock">${composerHTML()}</div>` : ""),
            })
          : "",
    };
  }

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
        ${p.outdated ? '<span class="pill" title="The symbol\'s code changed since the owner described it">code changed since the description</span>' : ""}
        <span class="sp"></span><button class="x" data-act="sym" data-sym="${k}" aria-label="Close">✕</button></div>
      ${s.summary ? `<div class="desc ssum">${md(s.summary)}</div>` : ""}
      <div class="stl">${testsLabel(s.tests.length)}</div>
      ${tests.join("") || '<div class="stest mut">The owner links no test to this symbol.</div>'}</div>`;
  }

  function testCodeHTML(p: LinePosition) {
    const lines = testCode.get(testKey(p.path));
    if (lines === undefined) return '<div class="tcode tmsg">Loading…</div>';
    if (lines === null) return `<div class="tcode tmsg err">Cannot read ${esc(p.path)} in the shown version.</div>`;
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

  function setMenu(open: boolean, focus = true) {
    S.menu = open;
    renderTop();
    if (!focus) return;
    const sel = open ? '#view-pop .vm-opt[aria-checked="true"], #view-pop .vm-opt' : "#top .vm-btn";
    $<HTMLElement>(sel)?.focus();
  }

  function menuKey(e: KeyboardEvent): boolean {
    if (e.key === "Escape") {
      e.preventDefault();
      setMenu(false);
      return true;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return false;
    const opts = [...app.querySelectorAll<HTMLElement>("#view-pop .vm-opt")];
    if (!opts.length) return false;
    e.preventDefault();
    const k = opts.indexOf(document.activeElement as HTMLElement);
    const step = e.key === "ArrowDown" ? 1 : -1;
    opts[k < 0 ? 0 : (k + step + opts.length) % opts.length]!.focus();
    return true;
  }

  /** Redraws the diff (for a new layout or line wrap) and puts the first visible row back where it was. */
  function redrawKeepingTop() {
    if (!diffEl) return;
    const top = diffEl.getBoundingClientRect().top;
    const row = [...diffEl.querySelectorAll<HTMLElement>("[data-f][data-i].row, [data-f][data-i].side")].find((x) => x.getBoundingClientRect().bottom > top);
    const off = row ? row.getBoundingClientRect().top - top : 0;
    renderDiff();
    const again = row && diffEl.querySelector(`[data-f="${row.dataset.f}"][data-i="${row.dataset.i}"]`);
    if (again) diffEl.scrollTop += again.getBoundingClientRect().top - top - off;
  }

  function setLayout(choice: LayoutChoice) {
    S.layout = choice;
    saveLayout(choice);
    if (S.tab === "code") redrawKeepingTop();
    renderTop();
  }

  function toggleWrap() {
    S.wrap = !S.wrap;
    saveWrap(S.wrap);
    if (S.tab === "code") redrawKeepingTop();
    renderTop();
  }

  let roomObserver: ResizeObserver | null = null;

  /** In "auto", the diff switches layout whenever its own width crosses the threshold: window resize, tree or panel. */
  function watchRoom(el: HTMLElement) {
    roomObserver?.disconnect();
    if (typeof ResizeObserver === "undefined") return;
    roomObserver = new ResizeObserver(() => {
      if (diffEl !== el || !el.isConnected || S.tab !== "code" || layoutNow() === S.drawn) return;
      redrawKeepingTop();
      renderTop();
    });
    roomObserver.observe(el);
  }

  function setMode(m: CodeMode) {
    S.mode = m;
    saveCodeMode(m);
    const cur = S.cur ? S.files[S.cur.f] : undefined;
    render();
    if (cur && shownInDiff(cur.f.path)) scrollToEl(curEl(), 80, true);
  }

  function gotoGroup(gid: string | null) {
    const sec = sections().find((x) => x.id === gid);
    const fs = sec?.files[0];
    if (!fs || !diffEl) return;
    gotoFile(fs.idx);
    const head = [...diffEl.querySelectorAll<HTMLElement>(".cgroup")].find((x) => (x.dataset.grp || null) === gid);
    if (head) diffEl.scrollTop = head.offsetTop;
  }

  function readComponent(cid: string | null) {
    const d = S.data!;
    const paths = cid === null ? (d.codeGroups?.find((g) => g.id === null)?.files ?? []) : componentPaths(d, cid);
    if (!paths.length) return toast("No file of the diff matches this component.");
    if (!d.codeGroups) return gotoCode(paths.find((p) => !d.files.find((f) => f.path === p)?.viewed) ?? paths[0]!);
    const left = spot();
    S.mode = "components";
    S.filter = "";
    if (S.since && !paths.some((p) => S.files.find((x) => x.f.path === p)?.f.hasFresh)) S.since = false;
    go("code", null, left);
    render();
    gotoGroup(cid);
  }

  function fileHTML(fs: FileState) {
    const f = fs.f;
    const col = S.collapsed.has(f.path);
    const c = threadsOf(fs.f, threads()).filter((t) => t.status !== "resolved").length;
    const parts = f.path.split("/");
    const name = parts.pop()!;
    const dir = parts.length ? parts.join("/") + "/" : "";
    const tags = [
      f.status === "added" ? '<span class="tagx">new</span>' : "",
      f.status === "deleted" ? '<span class="tagx">deleted</span>' : "",
      f.status === "renamed" ? `<span class="tagx" title="${esc(f.oldPath)}">renamed</span>` : "",
      f.generated ? '<span class="tagx">generated</span>' : "",
      undescribed().has(f.path) ? '<span class="tagx nd-m" title="This file appeared after the owner described the branch: the description does not cover it yet">not described yet</span>' : "",
      lockOf(fs) ? `<span class="lkcount mut">${esc(lockCountLabel(lockOf(fs)!))}</span>` : "",
      f.hasFresh && f.status !== "added" ? '<span class="tagx fr" title="Changed since your last round">updated</span>' : "",
    ].join("");
    let body = "";
    if (!col && lockShown(fs)) body = lockTableHTML(lockOf(fs)!, fs.idx, S.lockPatches.has(f.path));
    else if (!col) {
      if (f.binary) body = '<div class="fnote">Binary file.</div>';
      else if (!f.hunks.length) body = `<div class="fnote">${f.status === "renamed" ? `Renamed from ${esc(f.oldPath)}, unchanged.` : "No changed lines (mode change)."}</div>`;
      else {
        const outside = fs.outside.length
          ? `<div class="outside"><div class="olabel">Threads outside the shown lines</div>${fs.outside.map((t) => threadHTML(t)).join("")}</div>`
          : "";
        const oneSide = f.status === "added" || f.status === "deleted";
        body = (lockOf(fs) ? lockRawBarHTML(fs.idx, threadsOf(f, threads()).length > 0) : "") + outside + (S.drawn === "split" && !oneSide ? splitBody(fs) : unifiedBody(fs));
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
      const row = fs.rows[i];
      if (row && row.t !== "-" && row.n && linePoints) h += linePoints.html(`l:${fs.idx}:${row.n}`);
      for (const t of fs.anchors.get(i) ?? []) h += threadHTML(t);
      if (c && c.editId === undefined && c.f === fs.idx && c.b === i) h += composerHTML();
      const p = S.sending;
      if (p && p.f === fs.idx && p.b === i) {
        h += `<div class="thread draft sending"><div class="msg"><div class="who">${who(me())}<span class="pill k-${p.kind}">${KIND_LABEL[p.kind]}</span><span class="when">Adding…</span></div><div class="body">${md(p.text, mediaUrl)}</div></div></div>`;
      }
    }
    return h;
  }

  const editableKind = (k: Kind): Kind => (KIND_ORDER.includes(k) ? k : "suggest");

  const manifestData = () => S.data?.manifest?.current.data ?? null;
  const mediaUrl = (mid: string) => api.mediaUrl(id, mid);
  const tui = (): ThreadUi => ({
    me: me(),
    isAuthor: isAuthor(),
    reviewOpen: S.data!.review.state === "open",
    reply: S.reply,
    shown: S.shown,
    manifest: manifestData(),
    editId: S.composer?.editId,
    composer: composerHTML,
    mediaUrl,
  });
  const threadHTML = (t: ThreadView) => renderThread(t, tui());

  function composerHTML() {
    const c = S.composer!;
    if (c.target) return renderComposer(c, me(), targetShort(c.target, manifestData()), null);
    if (c.test) return renderComposer(c, me(), `${c.test.path.split("/").pop()!} · ${lineLabel({ ...c.test, side: "new" })}`, null);
    const fs = S.files[c.f]!;
    const pos = c.pos ?? selToInput(fs, c.a, c.b);
    return renderComposer(c, me(), `${fs.f.path.split("/").pop()!} · ${lineLabel(pos)}`, lineLabel(pos));
  }

  function blockHTML(target: ThreadTarget) {
    const list = threadsOn(threads(), target).filter((t) => !t.pos.missing);
    const c = S.composer;
    const composing = !!c?.target && c.editId === undefined && sameTarget(c.target, target);
    if (!list.length && !composing) return "";
    return `<div class="tblock">${list.map(threadHTML).join("")}${composing ? composerHTML() : ""}</div>`;
  }

  function missingHTML(tab: "summary" | "architecture") {
    const list = threads().filter((t) => t.target && t.pos.missing && targetTab(t.target, hasDiagrams()) === tab);
    if (!list.length) return "";
    return `<section class="card"><h2>Threads on blocks the owner's description no longer has</h2><div class="tblock">${list.map(threadHTML).join("")}</div></section>`;
  }

  const bctx = (): BlockCtx => ({
    view: S.data!,
    manifest: S.data!.manifest!,
    block: blockHTML,
    missing: missingHTML,
    mediaUrl: (mid) => api.mediaUrl(id, mid),
  });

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
    if (S.tab === "summary") {
      doc.innerHTML = summaryHTML({
        view: S.data,
        block: blockHTML,
        missing: () => missingHTML("summary"),
        mediaUrl: (mid) => api.mediaUrl(id, mid),
        media: mediaState,
        hasDiagrams: hasDiagrams(),
        folds: S.folds,
        typed: typedOther(S.otherText, S.data.manifest?.current.data.attention ?? []),
        expanded: S.comp,
      });
    } else if (!S.data.manifest) doc.innerHTML = noManifestHTML(id, "The architecture (components and diagrams)");
    else doc.innerHTML = architectureHTML(bctx(), S.arch);
    for (const d of doc.querySelectorAll<HTMLDetailsElement>("details[data-keep]")) {
      const open = S.folds[d.dataset.keep!];
      if (open !== undefined) d.open = open;
    }
    renderArchPanel();
    restore();
    probeMedia(doc);
  }

  const mediaState: MediaState = {
    info: (url) => S.media.info.get(url),
    split: (mid) => S.media.split.get(mid) ?? 50,
  };

  /**
   * Redraws one media item's body (side by side or slider) when its HTML would change, and nothing else:
   * a full render would take the focus from an open comment and restart a playing video.
   */
  function redrawMedia(mid: string) {
    const box = [...app.querySelectorAll<HTMLElement>("[data-mbody]")].find((b) => b.dataset.mbody === mid);
    const m = S.data?.manifest?.current.data.media?.find((x) => x.id === mid);
    if (!box || !m) return;
    const html = mediaBodyHTML(m, (x) => api.mediaUrl(id, x), mediaState);
    const fp = fingerprint(html);
    if (box.dataset.fp === fp) return;
    // Keep the focus on the control the viewer was using when it is redrawn under them.
    const had = document.activeElement instanceof HTMLElement && box.contains(document.activeElement) ? document.activeElement : null;
    const key = had?.classList.contains("mslide") ? ".mslide" : had?.classList.contains("mzbadge") ? `.mzbadge[data-side="${had.dataset.side}"]` : "";
    box.dataset.fp = fp;
    box.innerHTML = html;
    // The control may be gone (the pair became a slider, or its image turned out empty): keep the focus in the item.
    if (key) (box.querySelector<HTMLElement>(key) ?? box.querySelector<HTMLElement>(".mslide, button[data-act=\"lightbox\"]"))?.focus();
    probeMedia(box);
  }

  // An image tells its natural size and whether it is empty once it loads (ADR 0026). Each URL is read
  // once; then only the media items showing it are redrawn, when what it told changes their view.
  function probeMedia(scope: HTMLElement) {
    for (const img of scope.querySelectorAll<HTMLImageElement>("img[data-probe]")) {
      const url = img.dataset.probe!;
      if (S.media.info.has(url)) continue;
      const read = () => {
        if (S.media.info.has(url) || !img.naturalWidth) return;
        S.media.info.set(url, { w: img.naturalWidth, h: img.naturalHeight, blank: blankPixels(img) });
        if (S.tab !== "summary") return;
        const mids = new Set([...app.querySelectorAll<HTMLImageElement>("img[data-probe]")].filter((i) => i.dataset.probe === url).map((i) => i.closest<HTMLElement>("[data-mbody]")?.dataset.mbody));
        for (const mid of mids) if (mid) redrawMedia(mid);
      };
      if (img.complete) read();
      else img.addEventListener("load", read, { once: true });
    }
  }

  function blankPixels(img: HTMLImageElement): boolean {
    try {
      // Read at most about 4 million pixels: a larger image is scaled down, which keeps any content visible.
      const k = Math.min(1, Math.sqrt(4_000_000 / (img.naturalWidth * img.naturalHeight)));
      const w = Math.max(1, Math.round(img.naturalWidth * k));
      const h = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement("canvas");
      [c.width, c.height] = [w, h];
      const g = c.getContext("2d", { willReadFrequently: true });
      if (!g) return false;
      g.drawImage(img, 0, 0, w, h);
      return isBlankImage(g.getImageData(0, 0, w, h).data, w, h);
    } catch {
      return false;
    }
  }

  function renderArchPanel() {
    const p = $("#apanel");
    if (!p) return;
    const html = S.data?.manifest && S.arch.sel ? archPanelHTML(bctx(), S.arch.sel) : "";
    p.hidden = !html;
    p.classList.toggle("float", !S.wide);
    p.innerHTML = html;
  }

  function renderMain() {
    if (S.tab === "code") renderDiff();
    else if (S.tab === "summary" || S.tab === "architecture") renderDoc();
    else if (S.tab === "history") renderActivity();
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
    // The Code tab's panel lists the threads on code; the others are read in the Summary, Architecture and History tabs.
    const all = codeThreads();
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
        <div class="ex">${md(first?.body ?? "")}</div>${t.comments.length > 1 ? `<div class="mut" style="font-size:0.9167rem;margin-top:2px">${plural(t.comments.length - 1, "reply", "replies")}</div>` : ""}</button>`;
    };
    const paths = [...new Set(list.map((t) => t.pos.path))].sort();
    for (const path of paths) {
      h += `<div class="pgroup">${esc(path)}</div>`;
      h += list.filter((x) => x.pos.path === path).sort((a, b) => a.pos.start - b.pos.start).map(item).join("");
    }
    p.innerHTML = `<div class="ph"><b>Comments</b><span class="sp"></span><button class="x" data-act="panel" aria-label="Close the comments panel" title="Close (reopen it from the View menu)">✕</button></div>
      <div class="ptabs">${tabs.map(([k, l, a]) => `<button class="ptab${S.panelTab === k ? " on" : ""}" data-act="ptab" data-k="${k}">${l} ${a.length}</button>`).join("")}</div>
      <div class="plist">${h || '<div class="pempty">Nothing here.<br>Click a line number to comment.</div>'}</div>
`;
  }

  let hintMarked = false;

  function renderStatus() {
    const st = $("#status");
    if (!st) return;
    const range = S.tab === "code" && S.sel && S.sel.a !== S.sel.b && S.files[S.sel.f]?.rows[S.sel.b] ? S.sel : null;
    const hint = S.hint;
    st.hidden = !hint && !range;
    if (st.hidden) return;
    if (hint && !hintMarked && app.clientWidth >= 760 * UI_SCALE) {
      hintMarked = true;
      markHintSeen();
    }
    const tip = hint ? `<span>Tip: press <kbd>?</kbd> for the keyboard shortcuts.</span><button class="x" data-act="hint-off" aria-label="Dismiss the tip">✕</button>` : "";
    let sel = "";
    if (range) {
      const fs = S.files[range.f]!;
      sel = `<span class="mono">${esc(fs.f.path.split("/").pop()!)} · ${esc(lineLabel(selToInput(fs, range.a, range.b)))}</span><span><kbd>c</kbd> comment</span>`;
    }
    st.innerHTML = `${tip}<span class="sp"></span>${sel}`;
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

  function renderActivity() {
    const el = $("#activity");
    if (!el) return;
    const d = S.data!;
    const s = d.summary;
    const r = d.review;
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
        html: `<div class="ev"><span class="dot">⟳</span><div><div class="line1"><b class="term"${termAttrs("version")}>Version ${v.n}</b><span class="mono mut">${esc(shortSha(v.head))}</span><span class="mut">new commits · ${ago(v.at)}</span></div></div></div>`,
      });
    }
    for (const x of r.rounds) events.push({ at: x.at, html: roundHTML(x) });
    events.sort((a, b) => b.at.localeCompare(a.at));

    el.innerHTML = `<div class="inner">
      ${banners.join("")}
      ${decisionHTML(d, S.acting, S.createPr)}
      ${participantsHTML(d)}
      <div class="card"><div style="display:flex;gap:0.6667rem;align-items:center"><h2 style="margin:0">Review</h2><span class="sp"></span>${commentBtn(REVIEW_TARGET, "Comment on the whole review")}<button class="btn sm" data-act="edit-review">Edit</button>
        <button class="btn sm" data-act="toggle-state">${r.state === "open" ? "Close the review" : "Reopen the review"}</button></div>
        <div class="facts"><span><span class="term"${termAttrs("owner")}>Owner</span>: ${esc(r.author.name)}${r.author.agent ? " (agent)" : ""}</span><span>${esc(r.head)} → ${esc(r.base)}</span>
          <span class="term"${termAttrs("roundLimit")}>Up to ${plural(s.maxRounds, "round")} per reviewer</span><span>${plural(s.blocking, "blocking thread")}</span></div></div>
      <div class="card"><h2>Threads</h2>${threadsCardHTML()}</div>
      ${generalCardHTML(blockHTML)}
      <div class="card"><h2>History</h2><div class="timeline">${events.map((e) => e.html).join("")}</div></div>
      <div class="card"><h2>Commits</h2><div class="commits">${d.commits
        .map((c) => `<div><span class="mono mut">${esc(shortSha(c.sha))}</span><span>${esc(c.subject)}</span><span class="sp"></span><span class="mut">${esc(c.author)} · ${ago(c.at)}</span></div>`)
        .join("")}</div></div>
    </div>`;
  }

  function threadsCardHTML() {
    const d = S.data!;
    return threadListHTML({
      threads: d.threads,
      participants: d.review.participants,
      me: d.me,
      manifest: manifestData(),
      filter: readThreadFilter(d.me),
      showResolved: S.showResolved,
    });
  }

  function reproducedHTML(list: ProofReproduction[]) {
    return `<ul class="chks">${list
      .map((p) => `<li><span class="pill ${p.result === "reproduced" ? "k-ok" : "k-fix"}">${p.result === "reproduced" ? "reproduced" : "not reproduced"}</span><span class="cwhat">${esc(p.title)}${p.note ? `<span class="cres"> → ${esc(p.note)}</span>` : ""}</span></li>`)
      .join("")}</ul>`;
  }

  function roundHTML(x: Round) {
    const arch = x.scope === "architecture";
    const what =
      x.role === "author"
        ? `<span class="pill k-brand">${arch ? "architecture review request" : "owner's reply"}</span>`
        : `${arch ? '<span class="pill k-brand">architecture</span>' : ""}<span class="pill ${VERDICT_CLASS[x.verdict]}"${termAttrs(VERDICT_TERM[x.verdict])}>${VERDICT_LABEL[x.verdict]}</span>`;
    const open = S.openRounds.has(x.id);
    const fb = S.feedback.get(x.id);
    return `<div class="ev"><span class="dot">✉</span><div><div class="line1">${who(x.author, true)}${what}
      <span class="mut">${plural(x.threadIds.length, "comment")} · ${plural(x.commentRefs.length, "reply", "replies")} · version ${x.revision} · ${ago(x.at)}</span>
      <button class="lk" data-act="round" data-rid="${x.id}">${open ? "Hide" : "See the sent message"}</button></div>
      ${x.checks?.length ? checksListHTML(x.checks) : ""}
      ${x.reproduced?.length ? reproducedHTML(x.reproduced) : ""}
      ${x.body ? `<div class="desc" style="margin-top:0.3333rem">${md(x.body, mediaUrl)}</div>` : ""}
      ${open ? `<pre class="prompt" style="margin-top:0.6667rem">${fb ? esc(fb) : "Loading…"}</pre>` : ""}</div></div>`;
  }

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
        ["Summary and architecture"], ["n / p", "next / previous thread"], ["← / →", "before / after in an enlarged screenshot"], ["Esc", "close the panel"],
      ];
      const words = HELP_TERMS.map((k) => `<dt>${esc(TERMS[k].label)}</dt><dd>${esc(termText(k) ?? "")}</dd>`).join("");
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="Help" style="width:min(45rem,100%)"><div class="mh"><h3>Help</h3><button class="x" data-act="close" aria-label="Close">✕</button></div>
        <h4 class="hsec">Keyboard shortcuts</h4>
        <div class="keys">${K.map((r) => (r.length === 1 ? `<h5>${r[0]}</h5>` : `<span class="k"><kbd>${esc(r[0])}</kbd></span><span>${r[1]}</span>`)).join("")}</div>
        <p class="mut" style="font-size:0.9583rem;margin:1.1667rem 0 0">Select text in the code to quote a precise passage.</p>
        <details class="words"><summary>Words used in LoopReview</summary><dl>${words}</dl></details></div></div>`;
    } else if (S.modal === "pr" && S.pr) {
      const p = S.pr;
      let content: string;
      if (p.created) {
        const sh = p.created.share;
        const shared =
          "error" in sh
            ? `<div class="banner" style="--kc:var(--warning)"><b>Review not shared</b><span>${esc(sh.error)}. Share it again with "Sync" (or <code class="mono">lr sync</code>).</span></div>`
            : `<p class="mut" style="font-size:1rem">${sh.remote ? `Review pushed to ${esc(sh.remote)}.` : "Review saved locally (no origin remote)."}</p>`;
        const link = /^https?:\/\//.test(p.created.url)
          ? `<a href="${esc(p.created.url)}" target="_blank" rel="noreferrer noopener">${esc(p.created.url)}</a>`
          : `<span class="mono">${esc(p.created.url || "(gh gave no URL)")}</span>`;
        content = `<div class="banner" style="--kc:var(--success);margin-top:1rem"><b>${p.created.existing ? "Pull request already open" : "Pull request created"}</b><span>${link}</span></div>${shared}
          <div class="mf"><span class="sp"></span><button class="btn pri" data-act="close">Close</button></div>`;
      } else if (p.error && !p.preview) {
        content = `<div class="banner" style="--kc:var(--destructive);margin-top:1rem"><b>Cannot create the PR</b><span>${esc(p.error)}</span></div>
          <div class="mf"><span class="sp"></span><button class="btn" data-act="close">Close</button></div>`;
      } else if (!p.preview) {
        content = '<p class="mut" style="margin:1.1667rem 0">Preparing the preview…</p>';
      } else {
        const pv = p.preview;
        content = `<div class="plabel">Command</div><pre class="prompt">${esc(pv.command)}</pre>
          <div class="plabel">PR body</div><pre class="prompt" style="max-height:min(26.6667rem,40vh)">${esc(pv.body)}</pre>
          ${pv.notPushed ? `<p class="mut" style="font-size:1rem;margin:0.8333rem 0 0">The branch is pushed to origin first (${esc(pv.notPushed.replace(/:.*$/, ""))}).</p>` : ""}
          ${p.error ? `<div class="banner" style="--kc:var(--destructive);margin-top:0.8333rem"><b>Failed</b><span>${esc(p.error)}</span></div>` : ""}
          <div class="mf"><span class="hint" style="margin:0">Created with gh (GitHub CLI), then the review is shared.</span><span class="sp"></span><button class="btn" data-act="close">Cancel</button>
            <button class="btn pri" data-act="pr-create" ${S.acting ? "disabled" : ""}>${S.acting ? "Creating…" : pv.notPushed ? "Push and create PR" : "Create PR"}</button></div>`;
      }
      const keep = focusKey(el);
      el.innerHTML = `<div class="overlay" data-act="overlay"><div class="modal" role="dialog" aria-modal="true" aria-label="Create the pull request" tabindex="-1" style="width:min(56.6667rem,100%)">
        <div class="mh"><h3>Create the pull request</h3><span class="mut" style="font-size:1rem">${esc(d.review.head)} → ${esc(d.review.base)}</span><button class="x" data-act="close" aria-label="Close">✕</button></div>
        ${content}</div></div>`;
      focusModal(el, keep);
    } else if (S.modal === "lightbox" && S.lightbox) {
      const { shots, i } = S.lightbox;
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
        <label class="field" style="max-width:18.3333rem">Maximum rounds per reviewer<input name="maxRounds" type="number" min="${r.maxRounds}" value="${r.maxRounds}" title="The round limit never goes down"></label>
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

  // Every scroll of the diff to a new place calls this first, so a jump still settling does
  // not pull the view back to its old target.
  let stopSettling = () => {};
  /** `at`: puts the element that many pixels below the top of the diff, and keeps it there while the layout settles. */
  function scrollToEl(el: Element | null, pad = 70, center = false, at?: number) {
    if (!el || !diffEl) return;
    const box = diffEl;
    // A file off screen is not laid out (content-visibility: auto) and keeps an estimated height: near the end of
    // the diff, the scroll stops at that estimate, short of the target. Lay out the target's file for the jump; once
    // it has been drawn, the browser remembers its real height (contain-intrinsic-size: auto), so it can go back to
    // being skipped when off screen.
    const file = el.closest<HTMLElement>(".file");
    if (file) {
      file.style.setProperty("content-visibility", "visible");
      setTimeout(() => file.style.removeProperty("content-visibility"), 1000);
    }
    stopSettling();
    if (center || at !== undefined) {
      stopSettling = settleScroll({
        offset: () => (el.isConnected ? el.getBoundingClientRect().top - box.getBoundingClientRect().top - (at ?? box.getBoundingClientRect().height / 3) : null),
        scrollBy: (px) => (box.scrollTop += px),
        nextFrame: (fn) => requestAnimationFrame(fn),
      });
      return;
    }
    const er = el.getBoundingClientRect();
    const dr = box.getBoundingClientRect();
    if (er.top < dr.top + pad) diffEl.scrollTop += er.top - dr.top - pad;
    else if (er.bottom > dr.bottom - 24) diffEl.scrollTop += er.bottom - dr.bottom + Math.min(pad, dr.height / 3);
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

  function dropIdleComposer() {
    const c = S.composer;
    if (c?.target && c.editId === undefined && !c.text.trim()) S.composer = null;
  }

  function openTargetComposer(target: ThreadTarget, at?: string) {
    if (S.data?.review.state === "closed") return toast("The review is closed.", true);
    if (target.type === "node" || target.type === "component") {
      const sel = S.arch.sel;
      const m = manifestData();
      const nodeComp =
        sel?.type === "node" ? m?.diagrams?.find((d) => d.id === sel.diagram)?.nodes.find((n) => n.id === sel.id)?.component : undefined;
      if (!sel || !(sameTarget(sel, target) || (target.type === "component" && nodeComp === target.id))) S.arch.sel = target;
    }
    S.composer = { f: -1, a: -1, b: -1, target, ...(at && S.tab === "code" ? { at } : {}), kind: S.lastKind, text: "", sugg: null, quote: "" };
    S.reply = null;
    // A thread on the whole review is written where it will be read: the History tab.
    const tab = S.composer.at ? null : targetTab(target, hasDiagrams());
    if (tab === "history" && S.tab !== tab) {
      go(tab);
      render();
    } else renderMain();
    focusComposer(false);
  }

  async function saveComposer() {
    const c = S.composer;
    if (!c) return;
    if (S.busy) return toast("A save is in progress: try again in a moment.");
    if (uploading(c.text)) return toast("An image is still uploading: try again in a moment.");
    if (!c.text.trim() && !(c.sugg && c.sugg.trim())) {
      const el = $("[data-composer]");
      el?.classList.remove("shake");
      void el?.offsetWidth;
      el?.classList.add("shake");
      return;
    }
    S.busy = true;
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
          revision: shownRevision(),
        });
      }
      S.lastKind = c.kind;
      if (S.composer === c) {
        S.composer = null;
        S.sel = null;
      }
      const el = document.activeElement;
      const field = el instanceof HTMLTextAreaElement && el.closest("[data-composer]") ? { el, code: el.classList.contains("code-ta"), a: el.selectionStart, b: el.selectionEnd } : null;
      await load();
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
    if (uploading(r.text)) return toast("An image is still uploading: try again in a moment.");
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

  /** Resolves every fix only this human can verify, then sends the round with their approval again. */
  async function resolveAll() {
    const ids = fixesLeftToMe();
    if (!ids.length || S.busy) return;
    S.busy = true;
    renderSinceNote();
    try {
      for (const tid of ids) await api.reply(id, tid, { action: "resolve", body: "" });
      await api.submit(id, "approve", "", undefined, S.data!.summary.createPrWhenReady);
      S.busy = false;
      await load();
      const s = S.data!.summary;
      toast(`${plural(ids.length, "fix", "fixes")} resolved${s.readyForPr ? ": the review is ready for the PR" : `. Not ready yet: ${s.notReady ?? ""}`}`);
    } catch (e) {
      toast((e as Error).message, true);
      await load();
    } finally {
      S.busy = false;
      renderSinceNote();
    }
  }

  async function toggleViewed(f: number | null) {
    if (f === null) return;
    const fs = S.files[f];
    if (!fs) return;
    const now = !fs.f.viewed;
    S.lockAuto.delete(fs.f.path);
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
      toast(`${fs.f.path.split("/").pop()} viewed`);
      gotoFile(next ? next.idx : f, !!next);
    }
  }

  function toggleCollapse(f: number | null) {
    if (f === null) return;
    const p = S.files[f]?.f.path;
    if (!p) return;
    S.lockAuto.delete(p);
    if (S.collapsed.has(p)) S.collapsed.delete(p);
    else S.collapsed.add(p);
    renderDiff();
  }

  function gotoFile(f: number, setCur = true) {
    const sec = $(`#file-${f}`);
    if (!sec || !diffEl) return;
    stopSettling();
    diffEl.scrollTop = sec.offsetTop;
    S.curFile = f;
    renderTree();
    const fs = S.files[f]!;
    if (setCur && rowsShown(fs)) {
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
      if (!rowsShown(fs)) continue;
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

  /** The component whose expanded card shows a target in the Summary: a component without diagrams, or a point that lives in one. */
  function targetHome(t: ThreadTarget): string | null {
    if (t.type === "component") return hasDiagrams() ? null : t.id;
    if (t.type !== "attention" || !S.data) return null;
    const a = S.data.manifest?.current.data.attention?.[t.index];
    return a ? pointHome(a, S.data) : null;
  }

  /**
   * Where each address of the page was scrolled, and the Code tab's current line, when the page left it: the back
   * (and forward) button returns there (ADR 0034).
   */
  // A jump can switch the Code tab to the by-file view or leave "since your last round": the place it left is read
  // again in the view it was in.
  const scrollMemo = new Map<string, Spot>();
  const scroller = () => $<HTMLElement>("#doc") ?? diffEl;
  /**
   * `row`: the line of the diff at the top of the view, and how far below the top it was. Files off screen have an
   * estimated height (content-visibility: auto), so after a render the scroll offset alone lands elsewhere. Lines
   * are kept by their numbers: a jump that expands a gap moves the rows' indexes.
   */
  type Spot = {
    top: number;
    cur: LineAt | null;
    mode: CodeMode | null;
    since: boolean;
    row: (LineAt & { off: number }) | null;
  };
  const lineOf = (p: { f: number; i: number } | null): LineAt | null => {
    const fs = p ? S.files[p.f] : undefined;
    const r = fs?.rows[p!.i];
    return fs && r ? lineAt(fs.f.path, r) : null;
  };
  const placeOfLine = (at: LineAt): { f: number; i: number } | null => {
    const fs = S.files.find((x) => x.f.path === at.path);
    const i = fs ? rowIndexAt(fs.rows, at) : -1;
    return fs && i >= 0 ? { f: fs.idx, i } : null;
  };
  /** A line of the diff: a row of the unified layout, or one side of the side-by-side layout. */
  const LINE_EL = ".row[data-f][data-i], .side[data-f][data-i]";
  const lineEl = (f: number, i: number) => `.row[data-f="${f}"][data-i="${i}"], .side[data-f="${f}"][data-i="${i}"]`;
  function topRow(box: HTMLElement): Spot["row"] {
    const r = box.getBoundingClientRect();
    // The file's header is sticky at the top, and a banner or a fold can sit there: look lower for the first line.
    for (let dy = 4; dy < r.height / 2; dy += 16) {
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + dy)?.closest<HTMLElement>(LINE_EL);
      const at = hit && box.contains(hit) ? lineOf({ f: Number(hit.dataset.f), i: Number(hit.dataset.i) }) : null;
      if (at) return { ...at, off: hit!.getBoundingClientRect().top - r.top };
    }
    return null;
  }
  /** The address the page shows, and the last one of the Code tab: the Code tab's button returns there. */
  let here = "";
  let lastCode: string | null = null;
  show(location.hash);
  function show(h: string) {
    here = h;
    if (parseReviewHash(h)?.tab === "code") lastCode = h;
  }
  /** Where the page is now: taken before a jump changes the view, so that Back reads it again as it was. */
  function spot(): Spot | null {
    const el = scroller();
    if (!el) return null;
    const code = S.tab === "code" && el === diffEl;
    return { top: el.scrollTop, cur: code ? lineOf(S.cur) : null, mode: S.mode, since: S.since, row: code ? topRow(el) : null };
  }
  function leave(left = spot()) {
    if (left) scrollMemo.set(here, left);
  }
  /** Renders the address the page now shows, where it was when the page left it, if it did: false when it never did. */
  function renderBack(): boolean {
    const m = scrollMemo.get(here);
    if (m && S.tab === "code") {
      S.mode = m.mode;
      S.since = m.since && !!S.data?.since;
    }
    render();
    const el = scroller();
    if (!m || !el) return false;
    const cur = m.cur && placeOfLine(m.cur);
    if (cur) {
      S.cur = S.anchor = cur;
      S.sel = null;
      paint();
    }
    el.scrollTop = m.top;
    const top = m.row && el === diffEl ? placeOfLine(m.row) : null;
    const row = top ? el.querySelector(lineEl(top.f, top.i)) : null;
    if (row) scrollToEl(row, 0, false, m.row!.off);
    return true;
  }
  /**
   * Shows a tab. In the Code tab, `jump` is where a jump inside the diff goes: a new address, hence an entry of the
   * history, so that Back returns to the place the jump left. Plain scrolling and the keyboard create none.
   */
  function go(tab: Tab, jump: CodeJump | null = null, left = spot()) {
    S.tab = tab;
    S.jump = tab === "code" ? jump : null;
    const h = reviewHash(ctx.pid, id, tab, zoomOf(tab));
    if (h === here) return;
    leave(left);
    show(h);
    navigate(h);
  }

  /** Goes where the address's breadcrumb or jump points, without a new entry: a shared link, a reload. */
  async function replayJump() {
    const j = S.jump;
    if (j && "thread" in j) await jumpTo(j.thread);
    else if (j) await gotoCode(j.file, j.line);
    else if (S.crumb) await gotoCode(S.crumb.file);
  }

  // Picks run one after the other: leaving "Other…" saves it, and the click that left it (another option, or the
  // Other row) waits for that save instead of being refused.
  let pickQueue: Promise<void> = Promise.resolve();
  /** Picks `text` on decision `i`: writes, rewrites or removes the viewer's choice draft (src/core/choice.ts). */
  function pickChoice(i: number, text: string): Promise<void> {
    const run = pickQueue.then(() => savePick(i, text));
    pickQueue = run.catch(() => {});
    return run;
  }

  async function savePick(i: number, text: string) {
    const d = S.data!;
    const a = d.manifest?.current.data.attention?.[i];
    if (!a) return;
    if (S.busy) return toast("A save is in progress: try again in a moment.");
    const plan = choicePlan(viewerChoices(d.threads, i, d.me), text, a.choice ?? null);
    if (plan.op === "none") return;
    S.busy = true;
    try {
      if (plan.op === "create") await api.addThread(id, { target: { type: "attention", index: i }, kind: "suggest", body: plan.body });
      else if (plan.op === "edit") await api.editThread(id, plan.tid, { body: plan.body });
      else await api.deleteThread(id, plan.tid);
      // Saved: the text typed in "Other…" is now the pick. A failed save keeps it in the field.
      S.otherText.delete(i);
      S.busy = false;
      await load();
      toast(pickToast(plan.op, !!viewerChoices(d.threads, i, d.me).sent));
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      S.busy = false;
    }
  }

  /** Expands a component in place in the Summary (level 2), or collapses it with null (ADR 0031). */
  function openComponent(cid: string | null, focus?: string) {
    S.comp = cid;
    go("summary");
    render();
    const el = cid ? $(`#comp-${CSS.escape(cid)}`) : null;
    if (focus) reveal($(focus));
    else if (el) el.scrollIntoView({ block: "nearest" });
  }

  function reveal(el: HTMLElement | null) {
    if (!el) return;
    // A target inside a closed fold is out of sight: open the folds around it.
    for (let d = el.parentElement?.closest("details"); d; d = d.parentElement?.closest("details")) d.open = true;
    if (S.tab === "code") scrollToEl(el, 0, true);
    else el.scrollIntoView({ block: "center" });
    el.classList.remove("flash");
    void el.offsetWidth;
    el.classList.add("flash");
  }

  function jumpToTarget(t: ThreadView & { target: ThreadTarget }) {
    if ((t.target.type === "node" || t.target.type === "component") && !t.pos.missing && hasDiagrams()) S.arch.sel = t.target;
    // A thread on a component, or on a point that lives in one, is read in that component's expanded card.
    const home = targetHome(t.target);
    if (home) S.comp = home;
    if (!S.wide) S.panel = false;
    // A thread on an attention point sits under its fold: open it, so the point is read with its thread.
    if (t.target.type === "attention") S.folds[pointFoldKey(t.target.index)] = true;
    go(targetTab(t.target, hasDiagrams()));
    S.tcur = t.id;
    render();
    reveal($(`#t${t.id}`));
  }

  async function gotoCode(path: string, line?: number) {
    const left = spot();
    const fs = S.files.find((x) => x.f.path === path);
    if (!fs) return toast(`${path} is not part of the diff.`, true);
    // The breadcrumb names the file it was opened on: another file leaves it.
    if (S.crumb && S.crumb.file !== path) S.crumb = null;
    if (!shownInDiff(path)) {
      S.mode = "files";
      toast("Test file read from its symbols: by-file view.");
    }
    S.filter = "";
    if (S.since && !fs.f.hasFresh) S.since = false;
    S.collapsed.delete(path);
    if (line) S.lockRaw.add(path);
    let i = -1;
    if (line) {
      const rowAt = () => fs.rows.findIndex((r) => r.n === line && r.t !== "-");
      i = rowAt();
      if (i < 0) {
        for (const it of fs.items) {
          if (!("gap" in it) || line < it.gap.newFrom || line > it.gap.newTo) continue;
          if (await loadOrTell(() => loadFull(fs), (m) => toast(m, true), `Could not load ${path} to show line ${line}`)) {
            fs.expanded.add(it.gap.id);
            build(fs);
            i = rowAt();
          }
          break;
        }
      }
    }
    // A jump to a line, or to a file outside the breadcrumb, is an entry of the history (ADR 0034).
    go("code", line ? { file: path, line } : S.crumb ? null : { file: path }, left);
    render();
    gotoFile(fs.idx, i < 0);
    if (i >= 0) {
      S.cur = S.anchor = { f: fs.idx, i };
      S.sel = null;
      paint();
      scrollToEl(curEl(), 80, true);
    }
  }

  /** A "◇ Component" link opens the component's expanded card in the Summary (ADR 0031). */
  function showComponent(cid: string) {
    openComponent(cid, `#comp-${CSS.escape(cid)}`);
  }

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
    S.shown.add(tid);
    if (t.target) return jumpToTarget(t as ThreadView & { target: ThreadTarget });
    go("code", { thread: tid });
    S.filter = "";
    const spot = panelSpot(t);
    if (spot) {
      const mv = S.data!.manifest!;
      S.symOpen.add(spot.sym);
      S.testOpen.add(`${spot.sym}:${spot.test}`);
      const sf = S.files.find((x) => x.f.path === mv.symbols[spot.sym]!.path);
      if (sf) S.collapsed.delete(sf.f.path);
      if (S.since && sf && !sf.f.hasFresh) S.since = false;
      await loadTestCode(mv.symbols[spot.sym]!.tests[spot.test]!.path);
    }
    const fs = spot ? undefined : S.files.find((x) => isOnFile(x.f, t));
    if (fs) {
      S.collapsed.delete(fs.f.path);
      if (S.since && !fs.f.hasFresh) S.since = false;
      const g = gapOf(fs, t);
      if (g && (await loadOrTell(() => loadFull(fs), (m) => toast(m, true), `Could not load ${fs.f.path} to show T${tid}`))) {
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

  const plan = () =>
    sendPlan({
      author: isAuthor(),
      archRequested: S.data!.summary.architecture.state === "requested",
      threads: threads(),
      me: me(),
      approver: S.data!.summary.humanApprover,
      publication: S.data!.publication?.n ?? 0,
      ready: S.data!.review.state === "open" && shownReady(S.data!.summary) && !S.data!.summary.pr,
    });

  function sendDisabled(d: ReviewView): string {
    if (d.review.state === "closed") return 'disabled title="The review is closed: reopen it to submit."';
    const refused = plan().refused;
    return refused ? `disabled title="${esc(refused)}"` : "";
  }

  function revealComposer(c: Composer): string {
    let where = "";
    if (c.target) {
      where = targetShort(c.target, manifestData());
      const t = c.target;
      if ((t.type === "component" || t.type === "node") && hasDiagrams()) S.arch.sel = t;
      const tab = c.at ? "code" : targetTab(t, hasDiagrams());
      // A comment typed in a component's card stays out of sight while the card is collapsed: expand it again.
      const home = tab === "summary" ? targetHome(t) : null;
      if (home && S.comp !== home) S.comp = home;
      if (S.tab !== tab || home) go(tab);
    } else {
      const mv = S.data!.manifest;
      const sym = c.test?.key ? Number(c.test.key.split(":")[0]) : null;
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

  async function doSend() {
    if (!S.data) return;
    if (S.busy) return toast("A save is in progress: try again in a moment.");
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
    const p = plan();
    if (p.pr) return openPr();
    if (p.refused) return toast(p.refused, true);
    S.busy = true;
    hideFbar();
    const buttons = app.querySelectorAll<HTMLButtonElement>('[data-act="send"]');
    buttons.forEach((b) => (b.disabled = true));
    try {
      const round = await api.submit(id, p.verdict, "", p.scope, p.verdict === "approve" && !p.scope && S.createPr);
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

  const FOCUSABLE = 'button:not([disabled]), a[href], select:not([disabled]), textarea:not([disabled]), input:not([disabled])';

  function focusKey(layer: HTMLElement): string | null {
    const a = document.activeElement as HTMLElement | null;
    return a && layer.contains(a) && a.dataset.act ? `${a.dataset.act}|${a.textContent}` : null;
  }

  function focusModal(layer: HTMLElement, keep: string | null) {
    const modal = layer.querySelector<HTMLElement>(".modal");
    if (!modal) return;
    const all = [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const same = keep ? all.find((b) => `${b.dataset.act}|${b.textContent}` === keep) : undefined;
    const target = same ?? (S.acting ? modal : (all.find((b) => b.classList.contains("pri")) ?? all.find((b) => b.closest(".mf")) ?? modal));
    target.focus();
  }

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
    if (what === "approve") {
      const lines = decisionNote({ me: d.me, author: false, verdict: "approve", architecture: false, files: d.files, threads: d.threads, participants: d.review.participants });
      const createPr = S.createPr;
      const pr = createPr ? "\nThe owner creates the PR once the review is ready." : "\nNobody creates the PR until you or the owner decide to.";
      if (!confirm(`Approve version ${d.publication!.revision}, the one the owner published?\nYour verdict overrides the reviewers'; the owner is notified.${pr}${lines.length ? `\n\n${lines.join("\n")}` : ""}`)) return;
      const uid = d.publication!.uid;
      await act(() => api.approve(id, uid, "", createPr), () => `Version ${d.publication!.revision} approved · owner notified`);
    } else {
      const active = d.participants.filter((p) => p.role === "reviewer" && p.state === "active").length;
      const msg =
        "Relaunch reviewers?\n\n" +
        "The current verdicts (reviewers and human) no longer count" +
        (active ? `, ${active === 1 ? "1 active reviewer stops" : `${active} active reviewers stop`}` : "") +
        ", and the new reviewers start with no round used.\nThe owner is notified to launch new reviewers.";
      if (!confirm(msg)) return;
      await act(() => api.relaunch(id), () => "Reviewers relaunched · owner notified");
    }
  }

  async function raiseRounds() {
    const now = S.data!.summary.maxRounds;
    const max = Number($<HTMLInputElement>("#max-rounds")?.value);
    if (!Number.isInteger(max) || max <= now) return toast(`Enter a limit above ${now} rounds.`, true);
    const boxes = [...document.querySelectorAll<HTMLInputElement>("input[data-rr]")];
    const keep = boxes.filter((x) => x.checked).map((x) => x.dataset.rr!);
    if (!keep.length) return toast("Keep at least one reviewer, or relaunch the reviewers instead.", true);
    const gone = boxes.filter((x) => !x.checked);
    const removed = gone.length;
    const threads = gone.map((x) => x.dataset.blocking).filter(Boolean).join(", ");
    const msg =
      (removed === 1 ? "1 reviewer is removed from the review and no longer counts." : `${removed} reviewers are removed from the review and no longer count.`) +
      (threads ? `\nTheir blocking threads (${threads}) will no longer block the review.` : "") +
      "\nGo on?";
    if (removed && !confirm(msg)) return;
    await act(
      () => api.raiseRounds(id, max, keep),
      () => `Up to ${max} rounds per reviewer${removed ? ` · ${removed} removed` : ""} · owner notified`,
    );
  }

  async function openPr() {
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
      const created = await api.createPr(id, !!S.pr.preview.notPushed);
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

  const onClick = async (e: MouseEvent) => {
    if (S.menu && !(e.target as HTMLElement).closest?.(".vm")) setMenu(false, false);
    const a = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!(e.target as HTMLElement).closest(".sendw")) app.querySelector(".sendw.open")?.classList.remove("open");
    if (!a || !app.contains(a)) return;
    const act = a.dataset.act!;
    const tid = a.dataset.tid !== undefined ? Number(a.dataset.tid) : null;
    const f = a.dataset.f !== undefined ? Number(a.dataset.f) : null;
    const t = tid !== null ? threads().find((x) => x.id === tid) : undefined;
    switch (act) {
      case "tab":
        // The Code tab returns to the last place it showed, a jump's included, where it was left.
        navigate(a.dataset.tab === "code" && lastCode ? lastCode : reviewHash(ctx.pid, id, a.dataset.tab as Tab));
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
      case "lock-raw":
      case "lock-patches": {
        const p = S.files[f!]!.f.path;
        const set = act === "lock-raw" ? S.lockRaw : S.lockPatches;
        if (!set.delete(p)) set.add(p);
        renderDiff();
        break;
      }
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
      case "resolve-all":
        await resolveAll();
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
          const fs = S.files.find((x) => isOnFile(x.f, t));
          const i = fs ? rowOf(fs, t) : -1;
          S.composer = {
            f: fs?.idx ?? -1,
            a: i,
            b: i,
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
      case "hint-off":
        S.hint = false;
        renderStatus();
        break;
      case "view-menu":
        setMenu(!S.menu);
        break;
      case "view":
        setLayout(a.dataset.v as LayoutChoice);
        break;
      case "wrap":
        toggleWrap();
        break;
      case "since-hide":
        S.sinceNote = false;
        renderSinceNote();
        break;
      case "since":
        S.since = !S.since;
        S.sinceNote = false;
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
      case "tlist-filter":
        saveThreadFilter(me(), a.dataset.filter as ThreadFilter);
        renderActivity();
        break;
      case "tlist-resolved":
        S.showResolved = !S.showResolved;
        renderActivity();
        break;
      case "help":
        if (S.menu) setMenu(false, false);
        S.modal = "help";
        S.hint = false;
        renderLayer();
        renderStatus();
        break;
      case "close":
        closeLayer();
        break;
      case "dnote":
        a.closest(".sendw")?.classList.toggle("open");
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
      case "fold": {
        const key = a.dataset.key!;
        S.folds[key] = !S.folds[key];
        renderDoc();
        // The render replaced the toggle: keep the keyboard on it.
        $(`#doc [data-act="fold"][data-key="${key}"]`)?.focus();
        break;
      }
      case "t-comment": {
        let target: ThreadTarget | null = null;
        try {
          target = toTarget(JSON.parse(a.dataset.target ?? "null"));
        } catch {}
        if (target) openTargetComposer(target, a.dataset.at);
        break;
      }
      case "att-more": {
        const i = Number(a.dataset.i);
        if (S.attOpen.has(i)) S.attOpen.delete(i);
        else S.attOpen.add(i);
        const at = a.closest<HTMLElement>(".catt")?.dataset.at;
        renderDiff();
        const place = [...app.querySelectorAll<HTMLElement>(".catt")].find((x) => x.dataset.at === at);
        place?.querySelector<HTMLElement>(`[data-act="att-more"][data-i="${i}"]`)?.focus();
        break;
      }
      case "ref-comp":
        showComponent(a.dataset.id!);
        break;
      case "comp-open":
        openComponent(a.dataset.id!);
        $(`#comp-${CSS.escape(a.dataset.id!)} [data-act="comp-close"]`)?.focus();
        break;
      case "comp-close": {
        const cid = a.dataset.id!;
        openComponent(null);
        $<HTMLElement>(`#comp-${CSS.escape(cid)}`)?.focus();
        break;
      }
      case "comp-point":
        openComponent(a.dataset.id!, `#b-attention-${Number(a.dataset.i)}`);
        break;
      case "att-pick": {
        const i = Number(a.dataset.i);
        const p = S.data!.manifest?.current.data.attention?.[i];
        const o = p && decisionOptions({ options: p.options ?? [], choice: p.choice ?? null })[Number(a.dataset.o)];
        if (o) await pickChoice(i, o.text);
        break;
      }
      case "att-other": {
        // A click in the field only places the cursor; elsewhere on the row, it picks what is typed, or asks for it.
        if ((e.target as HTMLElement).matches("input")) break;
        const input = a.querySelector<HTMLInputElement>(".dother-in");
        if (!input) break;
        if (input.value.trim()) await pickChoice(Number(a.dataset.i), input.value);
        else input.focus();
        break;
      }
      case "comp-diff":
        // Level 3: the file in the Code tab, with a breadcrumb back to the component.
        S.crumb = { component: a.dataset.id!, file: a.dataset.path! };
        await gotoCode(a.dataset.path!);
        break;
      case "crumb-back": {
        const cid = S.crumb?.component ?? null;
        S.crumb = null;
        if (cid) openComponent(cid, `#comp-${CSS.escape(cid)}`);
        break;
      }
      case "ref-file":
        await gotoCode(a.dataset.path!, a.dataset.line ? Number(a.dataset.line) : undefined);
        break;
      case "goto-proof":
        go("summary");
        render();
        reveal($(`#b-proof-${CSS.escape(a.dataset.id!)}`));
        break;
      case "read-code":
        await readComponent(a.dataset.id || null);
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
        const k = fs ? coverSym(fs, i, S.data!.manifest!) : null;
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
      case "cimg": {
        const src = a.dataset.src;
        if (!src) break;
        S.lightbox = { shots: [{ side: "after", label: "", src, alt: a.dataset.alt || "image" }], i: 0 };
        S.modal = "lightbox";
        renderLayer();
        break;
      }
      case "lb-go":
        showShot(Number(a.dataset.i));
        break;
      case "toggle-state": {
        const closing = S.data!.review.state === "open";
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
      case "raise-rounds":
        await raiseRounds();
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
    const fs = t ? S.files.find((x) => isOnFile(x.f, t)) : undefined;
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
    const above = rr.top - ar.top - fbar.offsetHeight - 6;
    fbar.style.top = (above < 60 * UI_SCALE ? rr.bottom - ar.top + 6 : above) + "px";
  }

  function onScroll() {
    hideFbar();
    if (!diffEl) return;
    const els = diffEl.querySelectorAll<HTMLElement>(".cgroup, .file");
    let cf: number | null = null;
    let first: number | null = null;
    const top = diffEl.scrollTop + 40;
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
    else if (el.matches("input.dother-in")) {
      const i = Number(el.dataset.i);
      const point = S.data?.manifest?.current.data.attention?.[i]?.text;
      if (point !== undefined) S.otherText.set(i, { point, value: el.value });
    }
    else if (el.matches("input[data-cpr]")) {
      // The same choice in the top bar and in the decision card.
      S.createPr = (el as HTMLInputElement).checked;
      app.querySelectorAll<HTMLInputElement>("input[data-cpr]").forEach((x) => (x.checked = S.createPr));
    }
    else if (el.matches("input.mslide")) {
      // Moving the slider repaints its frame only: nothing else on the page depends on it.
      const v = Number(el.value);
      S.media.split.set(el.dataset.media!, v);
      el.closest<HTMLElement>(".mframe")?.style.setProperty("--split", `${v}%`);
      el.setAttribute("aria-valuetext", `${v}% before`);
    } else if (el.id === "tfil") {
      S.filter = el.value;
      renderTree();
      renderDiff();
    }
  };

  let uploads = 0;
  const UPLOADING = /!\[Uploading image \d+…\]\(\)/;
  const uploading = (text: string) => UPLOADING.test(text);
  // setRangeText's "preserve" moves a caret sitting exactly at the end of the replaced text back to its start.
  const caretAtEnd = (ta: HTMLTextAreaElement, end: number) =>
    ta === document.activeElement && ta.selectionStart === end && ta.selectionEnd === end;

  const pastedImage = (e: ClipboardEvent): File | null => {
    const dt = e.clipboardData;
    if (!dt || dt.getData("text/plain")) return null;
    for (const item of dt.items) if (item.kind === "file" && item.type.startsWith("image/")) return item.getAsFile();
    return null;
  };

  const imageField = (el: EventTarget | null): { ta: HTMLTextAreaElement; sel: string } | null => {
    if (!(el instanceof Element) || !app.contains(el)) return null;
    const box = el.closest("[data-composer], .reply");
    const sel = box?.matches("[data-composer]") ? "[data-composer] .main-ta" : box ? ".reply .ta" : null;
    const ta = sel ? $<HTMLTextAreaElement>(sel) : null;
    return ta && sel ? { ta, sel } : null;
  };

  function addImages(ta: HTMLTextAreaElement, sel: string, files: File[]) {
    const marks = files.map(() => `![Uploading image ${++uploads}…]()`);
    let a = ta.selectionStart;
    let b = ta.selectionEnd;
    let lead = "";
    if (document.activeElement !== ta) {
      a = b = ta.value.length;
      if (a && !ta.value.endsWith("\n")) lead = "\n";
    }
    ta.focus({ preventScroll: true });
    ta.setRangeText(lead + marks.join("\n"), a, b, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    const swap = (mark: string, text: string) => {
      const cur = $<HTMLTextAreaElement>(sel);
      if (cur?.value.includes(mark)) {
        const at = cur.value.indexOf(mark);
        cur.setRangeText(text, at, at + mark.length, caretAtEnd(cur, at + mark.length) ? "end" : "preserve");
        cur.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (sel.startsWith("[data-composer]") && S.composer) S.composer.text = S.composer.text.replace(mark, text);
      else if (S.reply) S.reply.text = S.reply.text.replace(mark, text);
    };
    files.forEach((file, k) => {
      const mark = marks[k]!;
      api.uploadImage(id, file).then(
        (r) => swap(mark, imageRef(r.id)),
        (err) => {
          swap(mark, "");
          toast(`${file.name || "Image"} not added: ${(err as Error).message}`, true);
        },
      );
    });
  }

  const onPaste = (e: ClipboardEvent) => {
    const f = e.target instanceof HTMLTextAreaElement ? imageField(e.target) : null;
    if (!f || f.ta !== e.target) return;
    const file = pastedImage(e);
    if (!file) return;
    e.preventDefault();
    addImages(f.ta, f.sel, [file]);
  };

  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  const clearDrop = () => app.querySelectorAll(".dropping").forEach((x) => x.classList.remove("dropping"));

  const onDragOver = (e: DragEvent) => {
    if (!hasFiles(e) || !app.contains(e.target as Node)) return;
    e.preventDefault();
    const f = imageField(e.target);
    e.dataTransfer!.dropEffect = f ? "copy" : "none";
    const box = f?.ta.closest("[data-composer], .reply") ?? null;
    app.querySelectorAll(".dropping").forEach((x) => x !== box && x.classList.remove("dropping"));
    box?.classList.add("dropping");
  };

  const onDragLeave = (e: DragEvent) => {
    if (!e.relatedTarget || !app.contains(e.relatedTarget as Node)) clearDrop();
  };

  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e) || !app.contains(e.target as Node)) return;
    e.preventDefault();
    clearDrop();
    const f = imageField(e.target);
    if (!f) return;
    const all = [...e.dataTransfer!.files];
    const images = all.filter((x) => x.type.startsWith("image/"));
    if (images.length < all.length) toast("Only images can be added to a comment.", true);
    if (images.length) addImages(f.ta, f.sel, images);
  };

  const onKey = (e: KeyboardEvent) => {
    if (trapTab(e)) return;
    const tg = e.target as HTMLElement;
    const field = tg.matches?.("textarea, input, select");
    if (S.menu && !S.modal && S.tab === "code" && tg.closest?.("#top .vm") && menuKey(e)) return;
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
      } else if (e.key === "Enter" && tg instanceof HTMLInputElement && tg.classList.contains("dother-in")) {
        e.preventDefault();
        void pickChoice(Number(tg.dataset.i), tg.value);
      } else if (e.altKey && /^[1-3]$/.test(e.key) && tg.closest("[data-composer]") && S.composer) {
        e.preventDefault();
        S.composer.kind = KIND_ORDER[Number(e.key) - 1]!;
        app.querySelectorAll<HTMLElement>("[data-composer] .kchip").forEach((b) => b.classList.toggle("on", b.dataset.kind === S.composer!.kind));
      }
      return;
    }
    if (S.modal || e.ctrlKey || e.metaKey || e.altKey) return;
    const help = () => {
      if (S.menu) setMenu(false, false);
      S.modal = "help";
      S.hint = false;
      renderLayer();
      renderStatus();
    };
    if (S.tab === "summary" || S.tab === "architecture") {
      if ((e.key === "Enter" || e.key === " ") && (tg.closest?.("svg [data-act]") || tg.matches?.(".comp[data-act], .ccard[data-act]"))) {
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
      u: () => setLayout(toggledLayout(S.drawn)),
      w: toggleWrap,
      "?": help,
    };
    const fn = map[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    if (S.menu && !(e.target as HTMLElement).closest?.("#top .vm")) setMenu(false, false);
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
  // Leaving a decision's "Other…" field with text in it picks that text, as Enter does.
  const onChange = (e: Event) => {
    const el = e.target as HTMLElement;
    if (el instanceof HTMLInputElement && el.classList.contains("dother-in") && app.contains(el) && el.value.trim()) void pickChoice(Number(el.dataset.i), el.value);
  };
  document.addEventListener("change", onChange);
  document.addEventListener("paste", onPaste);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("dragleave", onDragLeave);
  document.addEventListener("drop", onDrop);
  document.addEventListener("keydown", onKey);
  document.addEventListener("focusin", onFocusIn);
  window.addEventListener("resize", onResize);
  // A fold the viewer opened (data-keep) stays open while the page lives: renders and tab switches rebuild it.
  app.addEventListener(
    "toggle",
    (e) => {
      const d = e.target;
      if (d instanceof HTMLDetailsElement && d.dataset.keep) S.folds[d.dataset.keep] = d.open;
    },
    true,
  );
  const unmountTips = mountTips(app);

  void load(true);

  return {
    setRoute(tab: Tab | null, zoom: RouteZoom = {}) {
      // The address leads: the back button collapses a component, returns to the file a breadcrumb was on, or to the
      // place a jump in the code left. The bare review link (no tab) shows the Summary: it reads as the Summary with
      // no component open.
      if (location.hash !== here) {
        leave();
        show(location.hash);
      }
      const comp = (tab ?? DEFAULT_TAB) === "summary" ? (zoom.component ?? null) : S.comp;
      const crumb = tab === "code" && zoom.component && zoom.file ? { component: zoom.component, file: zoom.file } : null;
      const jump = codeJump(tab, zoom);
      const crumbMoved = (crumb?.file ?? null) !== (S.crumb?.file ?? null) || (crumb?.component ?? null) !== (S.crumb?.component ?? null);
      const jumpMoved = reviewHash("", 0, "code", { ...jump }) !== reviewHash("", 0, "code", { ...S.jump });
      const compMoved = comp !== S.comp;
      S.comp = comp;
      S.crumb = crumb;
      S.jump = jump;
      if (!S.data) {
        S.tab = tab;
        return;
      }
      const was = S.tab;
      showTab(tab ?? DEFAULT_TAB);
      if (S.tab !== was || compMoved || crumbMoved || jumpMoved) {
        // An address the page left is read again where it was; one it never showed is gone to.
        if (!renderBack() && S.tab === "code" && (crumbMoved || jumpMoved)) void replayJump();
      }
    },
    onRemoteChange() {
      // A free answer being typed in a decision's "Other…" is kept in S.otherText, but a reload would take the focus.
      const other = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains("dother-in");
      const typing = !!S.composer || !!S.reply || S.modal === "edit" || other;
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
      document.removeEventListener("change", onChange);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("dragleave", onDragLeave);
      document.removeEventListener("drop", onDrop);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocusIn);
      window.removeEventListener("resize", onResize);
      roomObserver?.disconnect();
      unmountTips();
    },
  };
}
