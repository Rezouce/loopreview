import { describe, expect, it } from "vitest";
import type { FileView, ManifestDiagram, ManifestView, ThreadView } from "../src/core/model.ts";
import { componentFiles, diagramLayout, nodeBadge } from "../web/architecture.ts";
import { diagramSVG, edgePath, filterDiagram, layoutDiagram, layoutInput, nodeBox } from "../web/diagram.ts";
import { canSlide, classifyRef, compareModes, fingerprint, frameWidth, lightboxShots, mediaBodyBox, mediaBodyHTML, type MediaInfo, mediaCardHTML, mediaLayout, NO_MEDIA_STATE, shownMode } from "../web/overview.ts";
import { canonicalHash, DEFAULT_TAB, parseReviewHash, reviewHash, shownTab } from "../web/route.ts";
import { panelSection, REVIEW_TARGET, sameTarget, targetKey, targetOrder, targetShort, targetTab, unresolvedOn } from "../web/targets.ts";

const diagram: ManifestDiagram = {
  id: "domain",
  title: "Model",
  nodes: [
    { id: "Comment", label: "Comment", status: "added", component: "comments", note: "text, author" },
    { id: "Article", status: "modified" },
    { id: "User", status: "unchanged" },
    { id: "Legacy", label: "<b>Legacy</b>", status: "removed" },
  ],
  edges: [
    { from: "Comment", to: "Article", label: "belongs to", status: "added" },
    { from: "Article", to: "User", status: "unchanged" },
    { from: "Legacy", to: "Article", status: "removed" },
    { from: "Article", to: "Legacy", status: "unchanged" },
  ],
};

const manifest: ManifestView = {
  current: {
    n: 2,
    uid: "mmmmmmmmmm",
    revision: 1,
    at: "2026-11-20T10:00:00Z",
    author: { name: "codex", agent: true },
    data: {
      version: 1,
      components: [
        { id: "comments", name: "Comments", status: "added", files: ["src/comments/**"] },
        { id: "articles", name: "Articles", status: "modified", files: ["src/**/*.ts"] },
      ],
      diagrams: [diagram],
      symbols: [{ path: "src/comments/service.ts", name: "CommentService.create", line: 3, endLine: 9, tests: [] }],
    },
  },
  versions: 2,
  behind: 0,
  newFiles: [],
  symbols: [{ path: "src/comments/service.ts", start: 5, end: 11, outdated: false, tests: [] }],
  changedComponents: [],
};

const files = ["src/comments/service.ts", "src/comments/model.ts", "src/articles/page.ts", "README.md"].map((path) => ({ path }) as FileView);

const thread = (target: ThreadView["target"], status: ThreadView["status"] = "open") => ({ target, status }) as ThreadView;

describe("UI: review URLs", () => {
  it("reads the tab from the URL", () => {
    expect(parseReviewHash("#/p/ab12/r/3")).toEqual({ pid: "ab12", id: 3, tab: null });
    expect(parseReviewHash("#/p/ab12/r/3/summary")?.tab).toBe("summary");
    expect(parseReviewHash("#/p/ab12/r/3/architecture")?.tab).toBe("architecture");
    expect(parseReviewHash("#/p/ab12/r/3/code")?.tab).toBe("code");
    expect(parseReviewHash("#/p/ab12/r/3/history")?.tab).toBe("history");
    expect(parseReviewHash("#/p/ab12/r/3/overview")?.tab).toBe("summary");
    expect(parseReviewHash("#/p/ab12/r/3/activity")?.tab).toBe("history");
    expect(parseReviewHash("#/p/ab12/r/3/files")?.tab).toBe("code");
    expect(parseReviewHash("#/p/ab12/r/3/nope")).toBeNull();
    expect(parseReviewHash("#/p/ab12")).toBeNull();
  });

  it("keeps the zoomed component and the file opened from it, both ways", () => {
    const comp = reviewHash("ab12", 3, "summary", { component: "ready" });
    expect(comp).toBe("#/p/ab12/r/3/summary/c/ready");
    expect(parseReviewHash(comp)).toEqual({ pid: "ab12", id: 3, tab: "summary", component: "ready" });
    const code = reviewHash("ab12", 3, "code", { component: "ready", file: "src/core/approval.ts" });
    expect(code).toBe("#/p/ab12/r/3/code/c/ready/f/src%2Fcore%2Fapproval.ts");
    expect(parseReviewHash(code)).toEqual({ pid: "ab12", id: 3, tab: "code", component: "ready", file: "src/core/approval.ts" });
    expect(canonicalHash(code)).toBeNull();
    // A zoom belongs to its tab: elsewhere it is dropped.
    expect(reviewHash("ab12", 3, "history", { component: "ready" })).toBe("#/p/ab12/r/3/history");
    expect(parseReviewHash("#/p/ab12/r/3/history/c/ready")).toEqual({ pid: "ab12", id: 3, tab: "history" });
    expect(canonicalHash("#/p/ab12/r/3/history/c/ready")).toBe("#/p/ab12/r/3/history");
    expect(parseReviewHash("#/p/ab12/r/3/summary/c/%E0")).toEqual({ pid: "ab12", id: 3, tab: "summary" });
  });

  it("writes the URL and picks the default tab", () => {
    expect(reviewHash("ab12", 3, "architecture")).toBe("#/p/ab12/r/3/architecture");
    expect(reviewHash("ab12", 3, null)).toBe("#/p/ab12/r/3");
    expect(DEFAULT_TAB).toBe("summary");
  });

  it("redirects the old tab names to the tabs that replaced them", () => {
    expect(canonicalHash("#/p/ab12/r/3/overview")).toBe("#/p/ab12/r/3/summary");
    expect(canonicalHash("#/p/ab12/r/3/activity")).toBe("#/p/ab12/r/3/history");
    expect(canonicalHash("#/p/ab12/r/3/files")).toBe("#/p/ab12/r/3/code");
    expect(canonicalHash("#/p/ab12/r/3/code")).toBeNull();
    expect(canonicalHash("#/p/ab12/r/3")).toBeNull();
    expect(canonicalHash("#/p/ab12")).toBeNull();
  });

  it("shows the Architecture tab only when the manifest has diagrams", () => {
    expect(shownTab("architecture", true)).toBe("architecture");
    expect(shownTab("architecture", false)).toBe("summary");
    expect(shownTab("code", false)).toBe("code");
  });
});

describe("UI: diagrams", () => {
  it("does not mix up the layouts of two reviews that have a diagram with the same id", () => {
    const other: ManifestDiagram = { id: diagram.id, title: "Other", nodes: [{ id: "Alone", status: "added" }], edges: [] };
    const a = diagramLayout({ version: 1, diagrams: [diagram] }, 1, diagram.id, "changes")!;
    const b = diagramLayout({ version: 1, diagrams: [other] }, 1, diagram.id, "changes")!;
    expect(a).not.toBe(b);
    expect(JSON.stringify(b)).toContain("Alone");
    expect(JSON.stringify(b)).not.toContain("Comment");
  });

  it("filters nodes and edges by mode", () => {
    const ids = (mode: "changes" | "before" | "after") => filterDiagram(diagram, mode).nodes.map((n) => n.id);
    expect(ids("changes")).toEqual(["Comment", "Article", "User", "Legacy"]);
    expect(ids("before")).toEqual(["Article", "User", "Legacy"]);
    expect(ids("after")).toEqual(["Comment", "Article", "User"]);
    const edges = (mode: "changes" | "before" | "after") => filterDiagram(diagram, mode).edges.map((e) => `${e.from}>${e.to}`);
    expect(edges("before")).toEqual(["Article>User", "Legacy>Article", "Article>Legacy"]);
    expect(edges("after")).toEqual(["Comment>Article", "Article>User"]);
  });

  it("sizes nodes from their texts, within bounds", () => {
    expect(nodeBox({ id: "a", status: "added" }).width).toBe(96);
    const long = nodeBox({ id: "x", label: "A really very long label for a single diagram box", status: "added" });
    expect(long.width).toBe(220);
    expect(long.label.endsWith("…")).toBe(true);
    expect(nodeBox({ id: "a", status: "added", note: "n" }).height).toBeGreaterThan(nodeBox({ id: "a", status: "added" }).height);
  });

  it("prepares the layout input: sizes, labels and default statuses", () => {
    const input = layoutInput({ ...diagram, edges: [{ from: "Comment", to: "Article", label: "belongs to" } as never] }, "changes");
    expect(input.nodes.map((n) => n.fullLabel)).toEqual(["Comment", "Article", "User", "<b>Legacy</b>"]);
    expect(input.edges[0]).toMatchObject({ status: "unchanged", labelText: "belongs to", key: "e0", height: 16 });
    expect(input.edges[0]!.width).toBeGreaterThan(0);
  });

  it("places nodes without overlap and within bounds", () => {
    const L = layoutDiagram(layoutInput(diagram, "changes"));
    expect(L.nodes).toHaveLength(4);
    for (const n of L.nodes) {
      expect(n.x - n.width / 2).toBeGreaterThanOrEqual(0);
      expect(n.y + n.height / 2).toBeLessThanOrEqual(L.height);
    }
    for (const a of L.nodes)
      for (const b of L.nodes) {
        if (a === b) continue;
        const apart = Math.abs(a.x - b.x) >= (a.width + b.width) / 2 || Math.abs(a.y - b.y) >= (a.height + b.height) / 2;
        expect(apart).toBe(true);
      }
    expect(L.edges.every((e) => e.points.length >= 2)).toBe(true);
    expect(L.edges[0]!.at).toBeDefined();
    expect(layoutDiagram({ nodes: [], edges: [] })).toEqual({ width: 0, height: 0, nodes: [], edges: [] });
  });

  it("draws the SVG: statuses, dashes in Changes mode, badges, escaping", () => {
    const L = layoutDiagram(layoutInput(diagram, "changes"));
    const svg = diagramSVG(L, { uid: "dg0", diagramId: "domain", mode: "changes", badge: (n) => (n.id === "Comment" ? 3 : 0), selected: { node: "Article" }, zoom: null });
    expect(svg).toContain('class="dn s-removed dash"');
    expect(svg).toContain('class="dn s-modified on"');
    expect(svg).toMatch(/class="nb"[^>]*><circle r="9"\/><text dy="3.5">3<\/text>/);
    expect(svg).toContain("&lt;b&gt;Legacy&lt;/b&gt;");
    expect(svg).not.toContain("<b>Legacy");
    expect(svg).toContain('marker-end="url(#dg0-added)"');
    const before = diagramSVG(layoutDiagram(layoutInput(diagram, "before")), { uid: "dg0", diagramId: "domain", mode: "before", badge: () => 0, selected: {}, zoom: 500 });
    expect(before).not.toContain("dash");
    expect(before).not.toContain('data-node="Comment"');
    expect(before).toContain("width:500px");
  });

  it("draws a curve through the dagre points", () => {
    expect(edgePath([])).toBe("");
    expect(edgePath([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toBe("M0 0 L10 10");
    expect(edgePath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }])).toBe("M0 0 Q10 10 15 5 L20 0");
  });
});

describe("UI: references and targets", () => {
  it("links a reference to a component, a file or a symbol", () => {
    expect(classifyRef("comments", manifest, files)).toEqual({ kind: "component", id: "comments", name: "Comments" });
    expect(classifyRef("README.md", manifest, files)).toEqual({ kind: "file", path: "README.md" });
    expect(classifyRef("src/comments/service.ts#CommentService.create", manifest, files)).toEqual({
      kind: "file",
      path: "src/comments/service.ts",
      line: 5,
      symbol: "CommentService.create",
    });
    expect(classifyRef("src/comments/service.ts#Other", manifest, files)).toEqual({ kind: "file", path: "src/comments/service.ts", symbol: "Other" });
    expect(classifyRef("db/absent.sql", manifest, files)).toEqual({ kind: "text" });
  });

  it("links a line reference to its line, moved with the code when the server says so", () => {
    expect(classifyRef("README.md:3", manifest, files)).toEqual({ kind: "file", path: "README.md", line: 3 });
    const moved = { ...manifest, lines: { "src/old.ts:3": { path: "README.md", start: 7, end: 7, outdated: false }, "README.md:9": { path: "README.md", start: 9, end: 9, outdated: true } } };
    expect(classifyRef("src/old.ts:3", moved, files)).toEqual({ kind: "file", path: "README.md", line: 7 });
    // A line the commits since removed: the file is still cited, without a line.
    expect(classifyRef("README.md:9", moved, files)).toEqual({ kind: "file", path: "README.md" });
    expect(classifyRef("db/absent.sql:3", manifest, files)).toEqual({ kind: "text" });
  });

  it("identifies targets and their tab", () => {
    expect(targetKey({ type: "node", diagram: "d", id: "n" })).toBe("node:d/n");
    expect(sameTarget({ type: "attention", index: 1 }, { type: "attention", index: 1 })).toBe(true);
    expect(sameTarget({ type: "media", id: "a" }, { type: "component", id: "a" })).toBe(false);
    expect(targetTab({ type: "summary" }, true)).toBe("summary");
    expect(targetTab(REVIEW_TARGET, false)).toBe("history");
    expect(targetTab(REVIEW_TARGET, true)).toBe("history");
    expect(targetTab({ type: "media", id: "x" }, true)).toBe("summary");
    expect(targetTab({ type: "component", id: "x" }, true)).toBe("architecture");
    expect(targetTab({ type: "component", id: "x" }, false)).toBe("summary");
    expect(targetTab({ type: "node", diagram: "d", id: "n" }, true)).toBe("architecture");
    expect(targetTab({ type: "node", diagram: "d", id: "n" }, false)).toBe("summary");
    expect(panelSection(REVIEW_TARGET, true)).toBe("General");
    expect(panelSection({ type: "attention", index: 0 }, true)).toBe("Summary");
    expect(panelSection({ type: "component", id: "x" }, true)).toBe("Architecture");
    expect(panelSection({ type: "component", id: "x" }, false)).toBe("Summary");
    expect(panelSection({ type: "node", diagram: "d", id: "n" }, false)).toBe("Summary");
    const m = manifest.current.data;
    expect(targetOrder({ type: "summary" }, m)).toBeLessThan(targetOrder({ type: "attention", index: 0 }, m));
    expect(targetOrder({ type: "component", id: "comments" }, m)).toBeLessThan(targetOrder({ type: "component", id: "articles" }, m));
  });

  it("puts the whole review first in the summary", () => {
    expect(targetKey(REVIEW_TARGET)).toBe("review");
    expect(sameTarget(REVIEW_TARGET, { type: "review" })).toBe(true);
    expect(sameTarget(REVIEW_TARGET, { type: "summary" })).toBe(false);
    expect(targetShort(REVIEW_TARGET, null)).toBe("Whole review");
    expect(targetOrder(REVIEW_TARGET, null)).toBeLessThan(targetOrder({ type: "summary" }, null));
    const threads = [thread({ type: "review" }), thread({ type: "review" }, "resolved"), thread({ type: "summary" }), thread(undefined)];
    expect(unresolvedOn(threads, REVIEW_TARGET)).toBe(1);
  });

  it("puts the diff files in the first matching component", () => {
    const comps = manifest.current.data.components;
    expect(componentFiles(comps, files, "comments").map((f) => f.path)).toEqual(["src/comments/service.ts", "src/comments/model.ts"]);
    expect(componentFiles(comps, files, "articles").map((f) => f.path)).toEqual(["src/articles/page.ts"]);
  });

  it("counts the open threads of a node and of its component", () => {
    const threads = [
      thread({ type: "node", diagram: "domain", id: "Comment" }),
      thread({ type: "component", id: "comments" }),
      thread({ type: "component", id: "comments" }, "resolved"),
      thread({ type: "node", diagram: "other", id: "Comment" }),
      thread(undefined),
    ];
    expect(nodeBadge(threads, "domain", diagram.nodes[0]!)).toBe(2);
    expect(nodeBadge(threads, "domain", diagram.nodes[1]!)).toBe(0);
  });
});

describe("UI: screenshot zoom", () => {
  const url = (mid: string) => `/media/${mid}`;

  it("offers before then after when the screenshot has both images", () => {
    const shots = lightboxShots({ id: "code", title: "Code tab", before: "a1.png", after: "b2.png" }, url);
    expect(shots).toEqual([
      { side: "before", label: "Before", src: "/media/a1.png", alt: "Code tab (before)" },
      { side: "after", label: "After", src: "/media/b2.png", alt: "Code tab (after)" },
    ]);
  });

  it("has a single image when the screenshot has a single side", () => {
    expect(lightboxShots({ id: "x", title: "X", after: "b2.png" }, url).map((s) => s.side)).toEqual(["after"]);
  });

  it("leaves videos out of the zoom", () => {
    expect(lightboxShots({ id: "x", title: "X", before: "a1.png", after: "b2.mp4" }, url).map((s) => s.side)).toEqual(["before"]);
  });
});

describe("UI: screenshots in one large view", () => {
  const url = (mid: string) => `/media/${mid}`;
  const desktop: MediaInfo = { w: 1400, h: 900, blank: false };
  const phone: MediaInfo = { w: 390, h: 844, blank: false };
  const empty: MediaInfo = { w: 1400, h: 900, blank: true };
  const pair = { id: "page", title: "Page", before: "a1.png", after: "b2.png" };
  const state = (infos: Record<string, MediaInfo>, mode?: "before" | "after" | "slide") => ({
    ...NO_MEDIA_STATE,
    info: (u: string) => infos[u],
    mode: () => mode,
  });

  it("compares two images in one view, keeps a pair with a video side by side", () => {
    expect(mediaLayout(pair)).toBe("compare");
    expect(mediaLayout({ ...pair, after: "b2.webm" })).toBe("sides");
    expect(mediaLayout({ id: "x", title: "X", after: "b2.png" })).toBe("single");
  });

  it("offers the slider only for two non-empty images of the same size", () => {
    expect(canSlide(desktop, { ...desktop, w: 1401 })).toBe(true);
    expect(canSlide(desktop, phone)).toBe(false);
    expect(canSlide(desktop, empty)).toBe(false);
    expect(canSlide(desktop, undefined)).toBe(false);
    expect(compareModes(phone, phone)).toEqual(["before", "after", "slide"]);
    expect(compareModes(desktop, phone)).toEqual(["before", "after"]);
  });

  it("shows the after side unless the viewer picked one that is still offered", () => {
    expect(shownMode(undefined, ["before", "after"])).toBe("after");
    expect(shownMode("before", ["before", "after"])).toBe("before");
    expect(shownMode("slide", ["before", "after"])).toBe("after");
  });

  it("never grows the view past the widest natural width", () => {
    expect(frameWidth([phone])).toBe(390);
    expect(frameWidth([phone, desktop])).toBe(1400);
    expect(frameWidth([undefined, undefined])).toBeNull();
  });

  it("renders one view with a toggle and a visible full-size button, not two thumbnails", () => {
    const html = mediaCardHTML([pair], () => "", url, state({ "/media/a1.png": phone, "/media/b2.png": phone }));
    expect(html.match(/class="mframe/g)).toHaveLength(1);
    expect(html).not.toContain("mpair");
    expect(html).toContain('data-mode="slide"');
    expect(html).toContain('aria-pressed="true">After</button>');
    // The frame's 1px border on each side is added, so the image itself stays 390px wide.
    expect(html).toContain("width:min(100%,392px)");
    expect(html).toContain("Full size");
    expect(html).toMatch(/<img class="mshot" data-side="before" aria-hidden="true"/);
  });

  it("says a screenshot is empty instead of showing it", () => {
    const html = mediaCardHTML([pair], () => "", url, state({ "/media/a1.png": empty, "/media/b2.png": desktop }, "before"));
    expect(html).toContain("Before (empty)");
    expect(html).toContain("Empty screenshot");
    expect(html).not.toContain('src="/media/a1.png"');
    expect(html).not.toContain('data-mode="slide"');
  });

  it("wraps each item's body with a fingerprint that changes only when its view changes", () => {
    const loaded = state({ "/media/a1.png": phone, "/media/b2.png": phone });
    const box = mediaBodyBox(pair, url, loaded);
    expect(box).toContain('data-mbody="page"');
    expect(box).toContain(`data-fp="${fingerprint(mediaBodyHTML(pair, url, loaded))}"`);
    expect(fingerprint(mediaBodyHTML(pair, url, loaded))).toBe(fingerprint(mediaBodyHTML(pair, url, state({ "/media/a1.png": phone, "/media/b2.png": phone }))));
    expect(fingerprint(mediaBodyHTML(pair, url, loaded))).not.toBe(fingerprint(mediaBodyHTML(pair, url, NO_MEDIA_STATE)));
    // A pair with a video does not depend on the image's size: loading it redraws nothing, so the video keeps playing.
    const withVideo = { ...pair, after: "b2.webm" };
    expect(mediaBodyHTML(withVideo, url, state({ "/media/a1.png": phone }))).toBe(mediaBodyHTML(withVideo, url, NO_MEDIA_STATE));
    expect(mediaCardHTML([pair], () => "<i>threads</i>", url, loaded)).toContain(`${box}`);
  });

  it("puts the slider on the frame in slide mode", () => {
    const html = mediaCardHTML([pair], () => "", url, { ...state({ "/media/a1.png": desktop, "/media/b2.png": desktop }, "slide"), split: () => 30 });
    expect(html).toContain('type="range"');
    expect(html).toContain("--split:30%");
    expect(html).not.toMatch(/<img[^>]*aria-hidden/);
  });
});
