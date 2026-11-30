import { describe, expect, it } from "vitest";
import type { FileView, ManifestDiagram, ManifestView, ThreadView } from "../src/core/model.ts";
import { evidenceCount, isUnproven } from "../src/core/diagrams.ts";
import { componentFiles, diagramLayout, evidenceChip, evidenceHTML, kindLegend, nodeBadge } from "../web/architecture.ts";
import { diagramSVG, edgePath, evidenceText, filterDiagram, layoutDiagram, layoutInput, nodeBox, nodeTypeText } from "../web/diagram.ts";
import { canSlide, classifyRef, fingerprint, frameWidth, lightboxShots, mediaBodyBox, mediaBodyHTML, type MediaInfo, mediaLayout, NO_MEDIA_STATE } from "../web/overview.ts";
import { canonicalHash, codeJump, DEFAULT_TAB, parseReviewHash, reviewHash, shownTab } from "../web/route.ts";
import { REVIEW_TARGET, sameTarget, targetKey, targetShort, targetTab, unresolvedOn } from "../web/targets.ts";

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

  it("carries a jump inside the Code tab, so that Back returns before it", () => {
    const line = reviewHash("ab12", 3, "code", { file: "tests/cli.test.ts", line: 198 });
    expect(line).toBe("#/p/ab12/r/3/code/f/tests%2Fcli.test.ts/l/198");
    expect(parseReviewHash(line)).toEqual({ pid: "ab12", id: 3, tab: "code", file: "tests/cli.test.ts", line: 198 });
    expect(canonicalHash(line)).toBeNull();
    const thread = reviewHash("ab12", 3, "code", { thread: 12 });
    expect(thread).toBe("#/p/ab12/r/3/code/t/12");
    expect(parseReviewHash(thread)).toEqual({ pid: "ab12", id: 3, tab: "code", thread: 12 });
    // A thread jump keeps the breadcrumb it was made under.
    const both = reviewHash("ab12", 3, "code", { component: "ready", file: "a.ts", thread: 4 });
    expect(parseReviewHash(both)).toEqual({ pid: "ab12", id: 3, tab: "code", component: "ready", file: "a.ts", thread: 4 });
    // A line needs its file, and a jump belongs to the Code tab.
    expect(reviewHash("ab12", 3, "code", { line: 5 })).toBe("#/p/ab12/r/3/code");
    expect(reviewHash("ab12", 3, "summary", { file: "a.ts", line: 5, thread: 2 })).toBe("#/p/ab12/r/3/summary");
    expect(parseReviewHash("#/p/ab12/r/3/history/t/2")).toEqual({ pid: "ab12", id: 3, tab: "history" });
    expect(canonicalHash("#/p/ab12/r/3/code/f/a.ts/l/0")).toBe("#/p/ab12/r/3/code/f/a.ts");
  });

  it("tells a jump from a breadcrumb", () => {
    expect(codeJump("code", { file: "a.ts", line: 9 })).toEqual({ file: "a.ts", line: 9 });
    expect(codeJump("code", { file: "a.ts" })).toEqual({ file: "a.ts" });
    expect(codeJump("code", { thread: 7, component: "ready", file: "a.ts" })).toEqual({ thread: 7 });
    // The breadcrumb's file alone is the breadcrumb; a line in it is a jump.
    expect(codeJump("code", { component: "ready", file: "a.ts" })).toBeNull();
    expect(codeJump("code", { component: "ready", file: "a.ts", line: 3 })).toEqual({ file: "a.ts", line: 3 });
    expect(codeJump("code", {})).toBeNull();
    expect(codeJump("summary", { file: "a.ts", line: 9 })).toBeNull();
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
    expect(layoutDiagram({ kind: "data", nodes: [], edges: [] })).toEqual({ kind: "data", width: 0, height: 0, nodes: [], edges: [] });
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

  const flow: ManifestDiagram = {
    id: "post",
    title: "Posting",
    kind: "flow",
    nodes: [
      { id: "form", status: "unchanged", type: "human" },
      { id: "check", status: "added", type: "decision", tests: [{ path: "tests/c.test.ts", name: "refuses empty" }] },
      { id: "save", status: "added", proofs: ["red-green"] },
      { id: "db", status: "modified", type: "external" },
    ],
    edges: [
      { from: "form", to: "check", status: "unchanged" },
      { from: "check", to: "save", type: "branch", label: "if valid", status: "added" },
      { from: "check", to: "form", type: "back", label: "error", status: "added", proofs: ["red-green"] },
      { from: "save", to: "db", status: "added" },
    ],
  };

  it("counts the changed parts nothing proves, only in a code review", () => {
    expect(evidenceCount({}, flow)).toEqual({ changed: 6, unproven: 3 });
    expect(evidenceCount({ review: "architecture" }, flow)).toEqual({ changed: 6, unproven: 0 });
    expect(isUnproven({ review: "code" }, flow.nodes[3]!)).toBe(true);
    expect(isUnproven({ review: "code" }, flow.nodes[0]!)).toBe(false);
    expect(evidenceText({ proofs: ["a"], tests: [{ path: "p", name: "n" }, { path: "p", name: "m" }] }, false)).toBe("Covered by 1 proof and 2 tests");
    expect(evidenceText({}, true)).toBe("No proof or test");
    expect(evidenceText({}, false)).toBe("");
  });

  it("lays a flow out left to right, with its shapes, dotted back edges and unproven marks", () => {
    const L = layoutDiagram(layoutInput(flow, "after", {}));
    const x = (id: string) => L.nodes.find((n) => n.id === id)!.x;
    expect(x("form")).toBeLessThan(x("check"));
    expect(x("check")).toBeLessThan(x("save"));
    const ask = { id: "q", label: "Is the comment valid?", status: "added" as const, type: "decision" as const };
    expect(nodeBox(ask, "flow").width).toBe(nodeBox(ask, "data").width + 24);
    const svg = diagramSVG(L, { uid: "f", diagramId: "post", mode: "after", badge: () => 0, selected: {}, zoom: null });
    expect(svg).toMatch(/data-node="check"[\s\S]*?<path class="nshape" d="M12 0H/);
    expect(svg).toMatch(/data-node="form"[\s\S]*?<rect class="nshape" width="\d+" height="36" rx="18"/);
    expect(svg).toMatch(/data-node="db"[\s\S]*?class="nside"/);
    expect(svg).toContain('class="de s-added back"');
    expect(svg).toContain('class="el s-added br"');
    // db (modified, no evidence), the branch and the save → db edge carry a mark; nothing else does.
    expect(svg.match(/class="unp"/g)).toHaveLength(3);
    expect(svg).toContain("Covered by 1 proof");
    const arch = diagramSVG(layoutDiagram(layoutInput(flow, "after", { review: "architecture" })), { uid: "f", diagramId: "post", mode: "after", badge: () => 0, selected: {}, zoom: null });
    expect(arch).not.toContain('class="unp"');
    // The Before drawing shows the old code: the modified, unproven db node carries no mark there.
    const before = diagramSVG(layoutDiagram(layoutInput(flow, "before", {})), { uid: "f", diagramId: "post", mode: "before", badge: () => 0, selected: {}, zoom: null });
    expect(before).toContain('data-node="db"');
    expect(before).not.toContain('class="unp"');
    // A data diagram still reads top to bottom.
    const D = layoutDiagram(layoutInput(diagram, "after"));
    expect(D.nodes.find((n) => n.id === "Comment")!.y).toBeLessThan(D.nodes.find((n) => n.id === "Article")!.y);
  });

  it("draws the initial and final marks of a states diagram", () => {
    const states: ManifestDiagram = {
      id: "life", title: "States", kind: "states",
      nodes: [{ id: "draft", status: "added", initial: true }, { id: "posted", status: "added", final: true }],
      edges: [{ from: "draft", to: "posted", label: "submitted", status: "added" }],
    };
    const svg = diagramSVG(layoutDiagram(layoutInput(states, "after", { review: "architecture" })), { uid: "s", diagramId: "life", mode: "after", badge: () => 0, selected: {}, zoom: null });
    expect(svg).toContain('class="ninit"');
    expect(svg).toContain('class="nfinal"');
    expect(nodeTypeText("states", { initial: true })).toBe("initial state");
    expect(nodeTypeText("flow", { type: "step" })).toBe("");
    expect(nodeTypeText("data", { type: "decision" })).toBe("");
  });

  it("shows the evidence in the diagram header, the legend and the node panel", () => {
    const m = {
      version: 1 as const,
      review: "code" as const,
      proofs: [{ id: "red-green", kind: "command" as const, title: "Posting saves the comment", command: "npm test" }],
      symbols: [{ path: "src/c.ts", name: "check", line: 1, endLine: 2, tests: [{ path: "tests/c.test.ts", name: "refuses empty", line: 12, endLine: 14 }] }],
      diagrams: [flow],
    };
    expect(evidenceChip(m, flow)).toContain("3 of 6 changes unproven");
    expect(evidenceChip({ ...m, review: "architecture" }, flow)).toBe("");
    const proven = { ...flow, nodes: flow.nodes.map((n) => ({ ...n, proofs: ["red-green"] })), edges: flow.edges!.map((e) => ({ ...e, proofs: ["red-green"] })) };
    expect(evidenceChip(m, proven)).toContain("all changes proven");
    const legend = kindLegend(m, flow);
    for (const s of ["decision", "external system", "a person acts", "goes back", "no proof or test"]) expect(legend).toContain(s);
    expect(kindLegend(m, diagram)).toContain("no proof or test");
    expect(kindLegend({ ...m, review: "architecture" }, diagram)).toBe("");
    expect(evidenceHTML(m, flow.nodes[1]!)).toContain('data-act="ref-file" data-path="tests/c.test.ts" data-line="12"');
    expect(evidenceHTML(m, flow.nodes[2]!)).toContain('data-act="goto-proof" data-id="red-green"');
    expect(evidenceHTML(m, flow.nodes[2]!)).toContain("Posting saves the comment");
    expect(evidenceHTML(m, flow.nodes[3]!)).toContain("No proof or test covers this change.");
    expect(evidenceHTML(m, flow.nodes[0]!)).toBe("");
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
    expect(targetTab({ type: "diagram", id: "d" }, true)).toBe("architecture");
    expect(targetKey({ type: "diagram", id: "d" })).toBe("diagram:d");
  });

  it("puts the whole review first in the summary", () => {
    expect(targetKey(REVIEW_TARGET)).toBe("review");
    expect(sameTarget(REVIEW_TARGET, { type: "review" })).toBe(true);
    expect(sameTarget(REVIEW_TARGET, { type: "summary" })).toBe(false);
    expect(targetShort(REVIEW_TARGET, null)).toBe("Whole review");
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

describe("UI: before and after side by side, or one slider", () => {
  const url = (mid: string) => `/media/${mid}`;
  const desktop: MediaInfo = { w: 1400, h: 900, blank: false };
  const phone: MediaInfo = { w: 390, h: 844, blank: false };
  const empty: MediaInfo = { w: 1400, h: 900, blank: true };
  const pair = { id: "page", title: "Page", before: "a1.png", after: "b2.png" };
  const state = (infos: Record<string, MediaInfo>) => ({ ...NO_MEDIA_STATE, info: (u: string) => infos[u] });

  it("compares two images, keeps a pair with a video side by side", () => {
    expect(mediaLayout(pair)).toBe("compare");
    expect(mediaLayout({ ...pair, after: "b2.webm" })).toBe("sides");
    expect(mediaLayout({ id: "x", title: "X", after: "b2.png" })).toBe("single");
  });

  it("slides only two non-empty images of the same size", () => {
    expect(canSlide(desktop, { ...desktop, w: 1401 })).toBe(true);
    expect(canSlide(desktop, phone)).toBe(false);
    expect(canSlide(desktop, empty)).toBe(false);
    expect(canSlide(desktop, undefined)).toBe(false);
  });

  it("never grows the view past the widest natural width", () => {
    expect(frameWidth([phone])).toBe(390);
    expect(frameWidth([phone, desktop])).toBe(1400);
    expect(frameWidth([undefined, undefined])).toBeNull();
  });

  it("shows images of different sizes side by side, labelled, with no buttons but the zoom, and a click enlarges each", () => {
    const html = mediaBodyHTML(pair, url, state({ "/media/a1.png": desktop, "/media/b2.png": phone }));
    expect(html).toContain("mpair two");
    expect(html).toContain('<div class="mlab">Before</div>');
    expect(html).toContain('<div class="mlab">After</div>');
    expect(html).not.toContain('type="range"');
    expect(html).not.toContain("Full size");
    expect(html).not.toContain("Slide");
    expect(html).not.toContain('class="seg"');
    expect(html.match(/<div class="mframe" data-act="lightbox"/g)).toHaveLength(2);
    expect(html).toMatch(/<div class="mframe" data-act="lightbox" data-media="page" data-side="before"/);
    expect(html.match(/<button class="mzbadge" data-act="lightbox"/g)).toHaveLength(2);
  });

  it("shows the side-by-side view before the images load", () => {
    expect(mediaBodyHTML(pair, url, NO_MEDIA_STATE)).toContain("mpair two");
  });

  it("shows the slider directly for two images of the same size, the zoom button above it", () => {
    const html = mediaBodyHTML(pair, url, { ...state({ "/media/a1.png": desktop, "/media/b2.png": desktop }), split: () => 30 });
    expect(html).not.toContain("mpair");
    expect(html.match(/class="mframe/g)).toHaveLength(1);
    expect(html).toContain('<div class="mframe mode-slide"');
    expect(html).toContain('type="range"');
    expect(html).toContain("--split:30%");
    // The frame's 1px border on each side is added, so the image itself stays 1400px wide.
    expect(html).toContain("width:min(100%,1402px)");
    // A click on the frame moves the split: only the zoom button opens the lightbox.
    expect(html).not.toMatch(/<div class="mframe[^>]*data-act/);
    expect(html).toMatch(/<button class="mzbadge" data-act="lightbox" data-media="page" data-side="after"/);
    expect(html).not.toMatch(/aria-hidden="true"[^>]*src=/);
  });

  it("says a screenshot is empty instead of showing it, and offers to show it anyway", () => {
    const html = mediaBodyHTML(pair, url, state({ "/media/a1.png": empty, "/media/b2.png": desktop }));
    expect(html).toContain("mpair two");
    expect(html).toContain("Empty screenshot");
    expect(html).toContain("Show it anyway");
    expect(html).not.toContain('src="/media/a1.png"');
    expect(html).not.toContain('type="range"');
    expect(html).toContain('<div class="mframe"><div class="mshot mblank" data-side="before"');
  });

  it("caps a single screenshot at its natural width", () => {
    const html = mediaBodyHTML({ id: "x", title: "X", after: "b2.png" }, url, state({ "/media/b2.png": phone }));
    expect(html).toContain("width:min(100%,392px)");
    expect(html).toContain('data-act="lightbox"');
  });

  it("wraps each item's body with a fingerprint that changes only when its view changes", () => {
    const loaded = state({ "/media/a1.png": phone, "/media/b2.png": phone });
    const box = mediaBodyBox(pair, url, loaded);
    expect(box).toContain('data-mbody="page"');
    expect(box).toContain(`data-fp="${fingerprint(mediaBodyHTML(pair, url, loaded))}"`);
    expect(fingerprint(mediaBodyHTML(pair, url, loaded))).toBe(fingerprint(mediaBodyHTML(pair, url, state({ "/media/a1.png": phone, "/media/b2.png": phone }))));
    expect(fingerprint(mediaBodyHTML(pair, url, loaded))).not.toBe(fingerprint(mediaBodyHTML(pair, url, NO_MEDIA_STATE)));
    // Side by side does not depend on the images' size: one loading redraws nothing.
    expect(mediaBodyHTML(pair, url, state({ "/media/a1.png": desktop, "/media/b2.png": phone }))).toBe(mediaBodyHTML(pair, url, NO_MEDIA_STATE));
    // A pair with a video does not either, so the video keeps playing.
    const withVideo = { ...pair, after: "b2.webm" };
    expect(mediaBodyHTML(withVideo, url, state({ "/media/a1.png": phone }))).toBe(mediaBodyHTML(withVideo, url, NO_MEDIA_STATE));
  });
});
