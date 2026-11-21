import { describe, expect, it } from "vitest";
import type { FileView, ManifestDiagram, ManifestView, ThreadView } from "../src/core/model.ts";
import { componentFiles, diagramLayout, nodeBadge } from "../web/architecture.ts";
import { diagramSVG, edgePath, filterDiagram, layoutDiagram, layoutInput, nodeBox } from "../web/diagram.ts";
import { classifyRef, lightboxShots } from "../web/overview.ts";
import { defaultTab, parseReviewHash, reviewHash } from "../web/route.ts";
import { sameTarget, targetKey, targetOrder, targetTab } from "../web/targets.ts";

const diagram: ManifestDiagram = {
  id: "domain",
  title: "Modèle",
  nodes: [
    { id: "Comment", label: "Comment", status: "added", component: "comments", note: "texte, auteur" },
    { id: "Article", status: "modified" },
    { id: "User", status: "unchanged" },
    { id: "Legacy", label: "<b>Legacy</b>", status: "removed" },
  ],
  edges: [
    { from: "Comment", to: "Article", label: "appartient à", status: "added" },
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
        { id: "comments", name: "Commentaires", status: "added", files: ["src/comments/**"] },
        { id: "articles", name: "Articles", status: "modified", files: ["src/**/*.ts"] },
      ],
      diagrams: [diagram],
      symbols: [{ path: "src/comments/service.ts", name: "CommentService.create", line: 3, endLine: 9, tests: [] }],
    },
  },
  versions: 2,
  behind: 0,
  symbols: [{ path: "src/comments/service.ts", start: 5, end: 11, outdated: false, tests: [] }],
  changedComponents: [],
};

const files = ["src/comments/service.ts", "src/comments/model.ts", "src/articles/page.ts", "README.md"].map((path) => ({ path }) as FileView);

const thread = (target: ThreadView["target"], status: ThreadView["status"] = "open") => ({ target, status }) as ThreadView;

describe("interface : adresses de la revue", () => {
  it("lit l'onglet dans l'adresse", () => {
    expect(parseReviewHash("#/p/ab12/r/3")).toEqual({ pid: "ab12", id: 3, tab: null });
    expect(parseReviewHash("#/p/ab12/r/3/overview")?.tab).toBe("overview");
    expect(parseReviewHash("#/p/ab12/r/3/architecture")?.tab).toBe("architecture");
    expect(parseReviewHash("#/p/ab12/r/3/code")?.tab).toBe("code");
    expect(parseReviewHash("#/p/ab12/r/3/activity")?.tab).toBe("activity");
    // Ancien nom de l'onglet Code.
    expect(parseReviewHash("#/p/ab12/r/3/files")?.tab).toBe("code");
    expect(parseReviewHash("#/p/ab12/r/3/nope")).toBeNull();
    expect(parseReviewHash("#/p/ab12")).toBeNull();
  });

  it("écrit l'adresse et choisit l'onglet par défaut", () => {
    expect(reviewHash("ab12", 3, "architecture")).toBe("#/p/ab12/r/3/architecture");
    expect(reviewHash("ab12", 3, null)).toBe("#/p/ab12/r/3");
    expect(defaultTab(true)).toBe("overview");
    expect(defaultTab(false)).toBe("code");
  });
});

describe("interface : schémas", () => {
  it("ne mélange pas les placements de deux revues qui ont un schéma de même id", () => {
    const other: ManifestDiagram = { id: diagram.id, title: "Autre", nodes: [{ id: "Seul", status: "added" }], edges: [] };
    const a = diagramLayout({ version: 1, diagrams: [diagram] }, 1, diagram.id, "changes")!;
    const b = diagramLayout({ version: 1, diagrams: [other] }, 1, diagram.id, "changes")!;
    expect(a).not.toBe(b);
    expect(JSON.stringify(b)).toContain("Seul");
    expect(JSON.stringify(b)).not.toContain("Comment");
  });

  it("filtre les nœuds et les arêtes selon le mode", () => {
    const ids = (mode: "changes" | "before" | "after") => filterDiagram(diagram, mode).nodes.map((n) => n.id);
    expect(ids("changes")).toEqual(["Comment", "Article", "User", "Legacy"]);
    expect(ids("before")).toEqual(["Article", "User", "Legacy"]);
    expect(ids("after")).toEqual(["Comment", "Article", "User"]);
    // Une arête disparaît avec son statut ou avec l'une de ses extrémités.
    const edges = (mode: "changes" | "before" | "after") => filterDiagram(diagram, mode).edges.map((e) => `${e.from}>${e.to}`);
    expect(edges("before")).toEqual(["Article>User", "Legacy>Article", "Article>Legacy"]);
    expect(edges("after")).toEqual(["Comment>Article", "Article>User"]);
  });

  it("dimensionne les nœuds d'après leurs textes, dans des bornes", () => {
    expect(nodeBox({ id: "a", status: "added" }).width).toBe(96);
    const long = nodeBox({ id: "x", label: "Un libellé vraiment très long pour une seule boîte de schéma", status: "added" });
    expect(long.width).toBe(220);
    expect(long.label.endsWith("…")).toBe(true);
    expect(nodeBox({ id: "a", status: "added", note: "n" }).height).toBeGreaterThan(nodeBox({ id: "a", status: "added" }).height);
  });

  it("prépare l'entrée du placement : tailles, libellés et statuts par défaut", () => {
    const input = layoutInput({ ...diagram, edges: [{ from: "Comment", to: "Article", label: "appartient à" } as never] }, "changes");
    expect(input.nodes.map((n) => n.fullLabel)).toEqual(["Comment", "Article", "User", "<b>Legacy</b>"]);
    expect(input.edges[0]).toMatchObject({ status: "unchanged", labelText: "appartient à", key: "e0", height: 16 });
    expect(input.edges[0]!.width).toBeGreaterThan(0);
  });

  it("place les nœuds sans chevauchement et dans les bornes", () => {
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

  it("dessine le SVG : statuts, pointillés en mode Changements, badges, échappement", () => {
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

  it("trace une courbe par les points de dagre", () => {
    expect(edgePath([])).toBe("");
    expect(edgePath([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toBe("M0 0 L10 10");
    expect(edgePath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }])).toBe("M0 0 Q10 10 15 5 L20 0");
  });
});

describe("interface : références et cibles", () => {
  it("relie une référence à un composant, un fichier ou un symbole", () => {
    expect(classifyRef("comments", manifest, files)).toEqual({ kind: "component", id: "comments", name: "Commentaires" });
    expect(classifyRef("README.md", manifest, files)).toEqual({ kind: "file", path: "README.md" });
    expect(classifyRef("src/comments/service.ts#CommentService.create", manifest, files)).toEqual({
      kind: "file",
      path: "src/comments/service.ts",
      line: 5,
      symbol: "CommentService.create",
    });
    // Symbole inconnu : le fichier seul.
    expect(classifyRef("src/comments/service.ts#Autre", manifest, files)).toEqual({ kind: "file", path: "src/comments/service.ts", symbol: "Autre" });
    expect(classifyRef("db/absent.sql", manifest, files)).toEqual({ kind: "text" });
  });

  it("identifie les cibles et leur onglet", () => {
    expect(targetKey({ type: "node", diagram: "d", id: "n" })).toBe("node:d/n");
    expect(sameTarget({ type: "attention", index: 1 }, { type: "attention", index: 1 })).toBe(true);
    expect(sameTarget({ type: "media", id: "a" }, { type: "component", id: "a" })).toBe(false);
    expect(targetTab({ type: "summary" })).toBe("overview");
    expect(targetTab({ type: "media", id: "x" })).toBe("overview");
    expect(targetTab({ type: "component", id: "x" })).toBe("architecture");
    expect(targetTab({ type: "node", diagram: "d", id: "n" })).toBe("architecture");
    const m = manifest.current.data;
    expect(targetOrder({ type: "summary" }, m)).toBeLessThan(targetOrder({ type: "attention", index: 0 }, m));
    expect(targetOrder({ type: "component", id: "comments" }, m)).toBeLessThan(targetOrder({ type: "component", id: "articles" }, m));
  });

  it("range les fichiers du diff dans le premier composant qui correspond", () => {
    const comps = manifest.current.data.components;
    expect(componentFiles(comps, files, "comments").map((f) => f.path)).toEqual(["src/comments/service.ts", "src/comments/model.ts"]);
    expect(componentFiles(comps, files, "articles").map((f) => f.path)).toEqual(["src/articles/page.ts"]);
  });

  it("compte les fils ouverts d'un nœud et de son composant", () => {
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

describe("interface : zoom sur les captures", () => {
  const url = (mid: string) => `/media/${mid}`;

  it("propose l'avant puis l'après quand la capture a les deux images", () => {
    const shots = lightboxShots({ id: "code", title: "Onglet Code", before: "a1.png", after: "b2.png" }, url);
    expect(shots).toEqual([
      { side: "before", label: "Avant", src: "/media/a1.png", alt: "Onglet Code (avant)" },
      { side: "after", label: "Après", src: "/media/b2.png", alt: "Onglet Code (après)" },
    ]);
  });

  it("n'a qu'une image quand la capture n'a qu'un côté", () => {
    expect(lightboxShots({ id: "x", title: "X", after: "b2.png" }, url).map((s) => s.side)).toEqual(["after"]);
  });

  it("laisse les vidéos hors du zoom", () => {
    expect(lightboxShots({ id: "x", title: "X", before: "a1.png", after: "b2.mp4" }, url).map((s) => s.side)).toEqual(["before"]);
  });
});
