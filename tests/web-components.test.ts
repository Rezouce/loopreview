import { describe, expect, it } from "vitest";
import type { FileView, Manifest, ManifestView } from "../src/core/model.ts";
import { componentCards, componentFileLines, componentsHTML, type ComponentsCtx, followOnKey, pointHome, pointHomes } from "../web/components.ts";

const data: Manifest = {
  version: 1,
  review: "code",
  components: [
    {
      id: "ready",
      name: "Readiness",
      status: "modified",
      summary: "The PR waits for the user's approval.",
      changes: ["A review is ready only once the user approved.", "`lr resume` says nothing new."],
      files: [{ path: "src/core/approval.ts", note: "New readiness rule" }, "src/core/**", { path: "src/core/keys.ts", note: "Stores the fingerprint" }],
    },
    { id: "web", name: "Web UI", status: "modified", description: "Old manifest: a description, no summary.", files: ["web/**"] },
    { id: "tests", name: "Tests", status: "modified", summary: "Covers the readiness rule.", files: ["tests/**"], supporting: true },
  ],
  attention: [
    { kind: "decision", text: "Owner's agent may switch auto-approval on? Longer reasons.", options: ["Yes", "No"], choice: "Yes", refs: ["ready"] },
    { level: "breaking", text: "Open reviews wait for the user's approval.", refs: ["src/core/approval.ts:42"] },
    { level: "unsure", text: "Cites nothing in a component.", refs: ["README.md"] },
    { kind: "note", text: "A note never lives in a component.", refs: ["ready"] },
    { level: "risk", text: "A web risk.", refs: ["nope", "web/a.ts"] },
  ],
};

const mv = (over: Partial<ManifestView> = {}): ManifestView => ({
  current: { n: 1, uid: "mmmmmmmmmm", revision: 1, at: "2026-11-20T10:00:00Z", author: { name: "codex", agent: true }, data },
  versions: 1,
  behind: 0,
  newFiles: [],
  symbols: [],
  changedComponents: ["web"],
  ...over,
});

const file = (path: string, o: Partial<FileView> = {}) => ({ path, additions: 3, deletions: 1, viewed: false, ...o }) as FileView;
const files = [
  file("src/core/agents.ts"),
  file("src/core/approval.ts", { additions: 48, deletions: 12 }),
  file("src/core/keys.ts", { viewed: true }),
  file("web/a.ts"),
  file("tests/a.test.ts"),
  file("README.md"),
];
const view = { files, manifest: mv(), threads: [], codeGroups: null };

describe("UI: components, where a point lives", () => {
  it("puts a decision or a risk in the first component its refs cite, directly or through a file", () => {
    expect(pointHome(data.attention![0]!, view)).toBe("ready");
    expect(pointHome(data.attention![1]!, view)).toBe("ready");
    expect(pointHome(data.attention![4]!, view)).toBe("web");
  });

  it("leaves a point outside every component, and every note, in the Summary's own cards", () => {
    expect(pointHome(data.attention![2]!, view)).toBeNull();
    expect(pointHome(data.attention![3]!, view)).toBeNull();
    expect([...pointHomes(view)]).toEqual([
      [0, "ready"],
      [1, "ready"],
      [4, "web"],
    ]);
  });

  it("reads a line ref where the code moved it, a renamed file included", () => {
    const moved = { ...view, files: [...files, file("src/core/rules.ts")], manifest: mv({ lines: { "src/core/approval.ts:42": { path: "web/a.ts", start: 50, end: 50, outdated: false } } }) };
    expect(pointHome(data.attention![1]!, moved)).toBe("web");
  });

  it("follows the server's grouping when there is one", () => {
    const grouped = { ...view, codeGroups: [{ id: "web", files: ["src/core/approval.ts"] }] };
    expect(pointHome(data.attention![1]!, grouped)).toBe("web");
  });
});

describe("UI: components overview (level 1)", () => {
  it("lists the main components, then the supporting ones, with their sentence, files and points", () => {
    const { main, supporting, outside } = componentCards(view);
    expect(main.map((c) => [c.id, c.paths.length, c.points.map((p) => p.index)])).toEqual([
      ["ready", 3, [0, 1]],
      ["web", 1, [4]],
    ]);
    expect(supporting.map((c) => c.id)).toEqual(["tests"]);
    expect(outside).toEqual(["README.md"]);
    expect(main[0]!.points[0]).toEqual({ index: 0, kind: "decision", level: null, title: "Owner's agent may switch auto-approval on?" });
  });

  it("shows an old manifest's description as the sentence", () => {
    const { main } = componentCards(view);
    expect(main[0]!.sentence).toBe("The PR waits for the user's approval.");
    expect(main[1]!.sentence).toBe("Old manifest: a description, no summary.");
    expect(main[1]!.changed).toBe(true);
  });

  it("has no outside files without components", () => {
    const none = { ...view, manifest: mv({ current: { ...mv().current, data: { version: 1 } } }) };
    expect(componentCards(none)).toEqual({ main: [], supporting: [], outside: [] });
  });
});

describe("UI: a component's files (level 2)", () => {
  it("lists the key files in the manifest's order, then the follow-on edits", () => {
    const { key, followOn } = componentFileLines(view, "ready");
    expect(key.map((f) => [f.path, f.note, f.additions, f.deletions, f.viewed])).toEqual([
      ["src/core/approval.ts", "New readiness rule", 48, 12, false],
      ["src/core/keys.ts", "Stores the fingerprint", 3, 1, true],
    ]);
    expect(followOn.map((f) => f.path)).toEqual(["src/core/agents.ts"]);
  });

  it("marks a file that a decision or a risk cites", () => {
    const { key } = componentFileLines(view, "ready");
    expect(key[0]!.points).toEqual({ decision: 0, risk: 1 });
    expect(key[1]!.points).toEqual({ decision: 0, risk: 0 });
  });

  it("has only follow-on edits for a manifest without notes", () => {
    const { key, followOn } = componentFileLines(view, "web");
    expect(key).toEqual([]);
    expect(followOn.map((f) => f.path)).toEqual(["web/a.ts"]);
  });
});

describe("UI: components block", () => {
  const ctx = (o: Partial<ComponentsCtx> = {}): ComponentsCtx => ({
    view,
    expanded: null,
    folds: {},
    point: (i) => `<div class="POINT-${i}"></div>`,
    block: () => "",
    hasDiagrams: false,
    ...o,
  });

  it("renders level 1 cards: name, file count, sentence, point titles with their kind, supporting apart", () => {
    const html = componentsHTML(ctx());
    expect(html).toContain('data-act="comp-open" data-id="ready"');
    expect(html).toContain("3 files");
    expect(html).toContain("The PR waits for the user&#39;s approval.");
    expect(html).toContain('data-act="comp-point" data-id="ready" data-i="0"');
    expect(html).toContain(">decision<");
    expect(html).toContain(">breaking<");
    expect(html.indexOf("Supporting")).toBeGreaterThan(html.indexOf("Web UI"));
    expect(html.indexOf("Tests")).toBeGreaterThan(html.indexOf("Supporting"));
    expect(html).toContain("1 file outside components");
    expect(html).not.toContain("POINT-");
    expect(html).not.toContain("viewed");
  });

  it("expands one card in place with its changes, its points, its key files and the follow-on edits folded", () => {
    const html = componentsHTML(ctx({ expanded: "ready" }));
    expect(html).toContain('class="ccard open" id="comp-ready"');
    expect(html).toContain('data-act="comp-close"');
    expect(html).toContain("<code>lr resume</code> says nothing new.");
    expect(html).toContain('class="POINT-0"');
    expect(html).toContain('class="POINT-1"');
    expect(html).not.toContain('class="POINT-4"');
    expect(html).toContain('data-act="comp-diff" data-id="ready" data-path="src/core/approval.ts"');
    expect(html).toContain("New readiness rule");
    expect(html).toContain("● 1 risk");
    expect(html).toContain("+ 1 follow-on edit ▾");
    expect(html).not.toContain('data-path="src/core/agents.ts"');
    const open = componentsHTML(ctx({ expanded: "ready", folds: { [followOnKey("ready")]: true } }));
    expect(open).toContain('data-path="src/core/agents.ts"');
    expect(open).toContain("▴");
  });

  it("offers a comment on the component only when its threads live in the Summary", () => {
    expect(componentsHTML(ctx({ expanded: "web" }))).toContain('data-act="t-comment"');
    const arch = componentsHTML(ctx({ expanded: "web", hasDiagrams: true }));
    expect(arch).not.toContain('data-act="t-comment"');
    // No sentence pointing at the Architecture tab: the tab sits next to the Summary.
    expect(arch).not.toContain('data-tab="architecture"');
  });

  it("tells there are no components, or no files", () => {
    const none = { ...view, manifest: mv({ current: { ...mv().current, data: { version: 1 } } }) };
    expect(componentsHTML(ctx({ view: none }))).toContain("No components described");
    expect(componentsHTML(ctx({ view: { ...none, files: [] } }))).toContain("The branch changes no file.");
  });
});
