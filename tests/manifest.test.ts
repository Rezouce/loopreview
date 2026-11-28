import { existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  componentOf, componentsTouched, formatTarget, globToRegExp, matchGlob, MEDIA_ID, parseTarget, targetExists, targetLabel, targetSection,
  toTarget, validateManifest, type ValidateEnv,
} from "../src/core/manifest.ts";
import { importMedia, inspectMedia, MEDIA_MAX_BYTES, MEDIA_WARN_BYTES, sniff } from "../src/core/media.ts";
import type { Manifest } from "../src/core/model.ts";

const EXAMPLE = {
  version: 1,
  review: "code",
  summary: "Short Markdown: what the PR does, from the user's point of view.",
  attention: [{ level: "risk", text: "The migration drops the legacy_id column.", refs: ["comments", "db/migrations/0042.sql"] }],
  media: [
    { id: "article-page", title: "Article page", caption: "The list of comments.", before: "shots/a.png", after: "shots/b.png" },
    { id: "post-comment", title: "Post a comment", after: "shots/post.webm" },
  ],
  components: [
    {
      id: "comments", name: "Comments", status: "added", description: "Role of the component.",
      files: ["src/comments/**", "src/models/comment.ts"], dependsOn: ["articles", "users"],
    },
  ],
  diagrams: [
    {
      id: "domain", title: "Data model", description: "Optional.",
      nodes: [
        { id: "Comment", label: "Comment", status: "added", component: "comments", note: "text, author, date" },
        { id: "Article", label: "Article", status: "unchanged" },
      ],
      edges: [{ from: "Comment", to: "Article", label: "belongs to" }],
    },
  ],
  symbols: [
    {
      path: "src/comments/service.ts", name: "CommentService.create", line: 12, endLine: 40, summary: "Creates a comment.",
      tests: [{ path: "tests/comments.test.ts", name: "rejects an empty comment", line: 40, explanation: "Error 400." }],
    },
    { path: "src/models/comment.ts", name: "Comment", line: 1 },
  ],
};

const env: ValidateEnv = {
  lineCount: (p) => ({ "src/comments/service.ts": 50, "tests/comments.test.ts": 60, "src/models/comment.ts": 10 })[p] ?? null,
  media: () => null,
  requireReview: false,
};
const errorsOf = (m: unknown, e: ValidateEnv = env) => validateManifest(m, e).errors;
const paths = (m: unknown, e: ValidateEnv = env) => errorsOf(m, e).map((x) => x.path);

describe("manifest validation", () => {
  it("accepts a manifest with only a summary, or only its version", () => {
    expect(validateManifest({ version: 1, review: "code", summary: "Adds the CSV export." })).toEqual({
      manifest: { version: 1, review: "code", summary: "Adds the CSV export." },
      errors: [],
    });
    expect(validateManifest({ version: 1, review: "architecture" }).errors).toEqual([]);
  });

  it("requires the review type and rejects symbols in an architecture review", () => {
    expect(validateManifest({ version: 1 }).errors).toEqual([{ path: "review", message: "expected one of: architecture, code (got: missing)" }]);
    expect(validateManifest({ version: 1, review: "design" }).errors.map((e) => e.path)).toEqual(["review"]);
    const arch = validateManifest({ ...EXAMPLE, review: "architecture" }, env).errors;
    expect(arch.map((e) => e.path)).toEqual(["symbols"]);
    expect(arch[0]!.message).toContain("not allowed in an architecture review");
    expect(validateManifest({ version: 1, summary: "x" }, { requireReview: false }).errors).toEqual([]);
  });

  it("accepts the full example and fills in the defaults", () => {
    const { manifest, errors } = validateManifest(EXAMPLE, env);
    expect(errors).toEqual([]);
    expect(manifest!.diagrams![0]!.edges![0]!.status).toBe("unchanged");
    expect(manifest!.symbols![0]!.tests[0]!.endLine).toBe(40);
    expect(manifest!.symbols![1]).toMatchObject({ endLine: 1, tests: [] });
    expect((EXAMPLE.symbols[1] as { endLine?: number }).endLine).toBeUndefined();
  });

  it("rejects a root that is not an object, a wrong version and unknown fields", () => {
    expect(paths([])).toEqual([""]);
    expect(paths(null)).toEqual([""]);
    expect(paths({ version: 2 })).toEqual(["version"]);
    expect(paths({})).toEqual(["version"]);
    expect(paths({ version: 1, summmary: "x" })).toEqual(["summmary"]);
    expect(paths({ version: 1, summary: 3 })).toEqual(["summary"]);
  });

  it("checks the attention points", () => {
    const e = errorsOf({ version: 1, attention: [{ level: "danger", text: "" }, { level: "risk", text: "ok", refs: [1] }, "x"] });
    expect(e.map((x) => x.path)).toEqual(["attention[2]", "attention[0].level", "attention[0].text", "attention[1].refs[0]"]);
    expect(e[1]!.message).toContain("risk, unsure, breaking");
    expect(paths({ version: 1, attention: {} })).toEqual(["attention"]);
  });

  it("accepts decisions and risks, a risk by default", () => {
    const attention = [
      { kind: "decision", text: "Two columns from 1000px?", options: [" 1000px ", "1200px"], choice: "1000px " },
      { kind: "decision", level: "breaking", text: "Label a 0.x minor bump as minor?" },
      { kind: "risk", level: "risk", text: "composer.lock updates 59 packages." },
      { level: "unsure", text: "Written before kinds existed." },
    ];
    const { manifest, errors } = validateManifest({ version: 1, attention }, { requireReview: false });
    expect(errors).toEqual([]);
    expect(manifest!.attention![0]).toEqual({ kind: "decision", text: "Two columns from 1000px?", options: ["1000px", "1200px"], choice: "1000px" });
    expect(manifest!.attention![3]!.kind).toBeUndefined();
  });

  it("checks each kind's fields, with their JSON paths", () => {
    const e = errorsOf({
      version: 1,
      attention: [
        { kind: "question", level: "risk", text: "x" },
        { kind: "note", level: "risk", text: "Another agent edits web/review.ts." },
        { kind: "risk", text: "No level." },
        { level: "risk", text: "x", options: ["a", "b"], choice: "a" },
        { kind: "decision", text: "x", options: ["a"], choice: "b" },
        { kind: "decision", text: "x", options: ["a", " a", "y".repeat(121)], choice: "" },
        { kind: "decision", level: "high", text: "x", options: "a, b" },
      ],
    });
    expect(e.map((x) => `${x.path}: ${x.message}`)).toEqual([
      "attention[0].kind: expected one of: decision, risk (got: \"question\")",
      "attention[1].kind: the \"note\" kind is retired: write facts about the review itself (other branches, inherited commits, machine load) " +
        "in the \"message\" of your next publication (lr publish --key), or in the \"description\" when creating the review",
      "attention[2].level: expected one of: risk, unsure, breaking (got: missing)",
      "attention[3].options: only a decision has options (add \"kind\": \"decision\")",
      "attention[3].choice: only a decision has choice (add \"kind\": \"decision\")",
      "attention[4].options: expected at least 2 options (got 1): leave options out for an open question",
      "attention[4].choice: expected one of the options: \"a\" (got: \"b\")",
      "attention[5].options[1]: duplicate option:  a",
      "attention[5].options[2]: expected at most 120 characters (got 121): explain the options in text",
      "attention[5].choice: expected a non-empty string: leave choice out when you have no preference",
      "attention[6].level: expected one of: risk, unsure, breaking (got: \"high\")",
      "attention[6].options: expected a list of strings",
    ]);
  });

  it("still reads the retired note kind from a stored manifest, with no level", () => {
    const attention = [{ kind: "note", text: "Commits 3f771a4 and 7465b5b are shared with a sibling branch." }];
    expect(validateManifest({ version: 1, attention }, { requireReview: false, retiredKinds: true })).toEqual({ manifest: { version: 1, attention }, errors: [] });
    expect(paths({ version: 1, attention: [{ kind: "note", level: "risk", text: "x" }] }, { ...env, retiredKinds: true })).toEqual(["attention[0].level"]);
  });

  it("labels a thread on a decision by its kind, and one on an old note as missing", () => {
    const k: Manifest = { version: 1, review: "code", attention: [{ kind: "decision" as const, text: "Which threshold?" }, { kind: "note" as const, text: "Parallel branch." }] };
    expect(targetLabel({ type: "attention", index: 0 }, k)).toBe("Attention point 0 (decision): Which threshold?");
    expect(targetExists(k, { type: "attention", index: 1 })).toBe(false);
    expect(targetLabel({ type: "attention", index: 1, text: "Parallel branch." }, k)).toBe("Attention point 1: Parallel branch. (missing from the current manifest)");
  });

  it("checks the media: before or after, type, readable file, unique ids", () => {
    const media = [
      { id: "a", title: "A" },
      { id: "b", title: "B", after: "x.svg" },
      { id: "b", title: "C", before: "ok.png" },
      { id: "d e", title: "D", after: "bad.png" },
    ];
    const e = errorsOf({ version: 1, review: "code", media }, { media: (ref) => (ref === "bad.png" ? "file not found" : null) });
    expect(e.map((x) => x.path)).toEqual(["media[2].id", "media[0]", "media[1].after", "media[3].id", "media[3].after"]);
    expect(e[2]!.message).toContain("file type not accepted");
    expect(e[4]!.message).toBe("file not found");
  });

  it("checks the components", () => {
    const components = [
      { id: "a", name: "A", status: "added", files: ["src/**", ""] },
      { id: "a", name: "", status: "changed", dependsOn: "b" },
    ];
    expect(paths({ version: 1, components })).toEqual([
      "components[1].id",
      "components[0].files[1]",
      "components[1].name",
      "components[1].status",
      "components[1].dependsOn",
    ]);
  });

  it("accepts a component's sentence, its changes, its key files and the supporting flag", () => {
    const components = [
      {
        id: "ready", name: "Readiness", status: "modified", summary: "The PR waits for the user's approval.",
        changes: ["A review is ready once the user approved."], files: [{ path: ".\\src\\core\\approval.ts", note: "New readiness rule" }, "src/core/**"],
        supporting: false,
      },
      { id: "tests", name: "Tests", status: "modified", files: ["tests/**"], supporting: true },
    ];
    const res = validateManifest({ version: 1, components }, env);
    expect(res.errors).toEqual([]);
    expect(res.manifest!.components![0]!.files![0]).toEqual({ path: "src/core/approval.ts", note: "New readiness rule" });
    // A manifest written before these fields stays valid (ADR 0011).
    expect(errorsOf({ version: 1, components: [{ id: "a", name: "A", status: "added", description: "Old.", files: ["a/**"] }] })).toEqual([]);
  });

  it("checks a component's key files, sentence, changes and supporting flag", () => {
    const components = [
      {
        id: "a", name: "A", status: "added", supporting: "yes", changes: ["ok", ""],
        files: [{ path: "src/*.ts", note: "x" }, { path: "src/a.ts" }, { path: "src/b.ts", note: "x", extra: 1 }, 3],
      },
    ];
    expect(paths({ version: 1, components })).toEqual([
      "components[0].changes[1]",
      "components[0].files[0].path",
      "components[0].files[1].note",
      "components[0].files[2].extra",
      "components[0].files[3]",
      "components[0].supporting",
    ]);
  });

  it("keeps a component short enough to scan, for what is published only", () => {
    const long = {
      id: "a", name: "A", status: "added",
      summary: "x".repeat(161),
      changes: ["a", "b", "c", "d", "e", "f".repeat(201)],
      files: [{ path: "src/a.ts", note: "n".repeat(101) }],
    };
    const e = errorsOf({ version: 1, components: [long] });
    expect(e.map((x) => x.path)).toEqual(["components[0].summary", "components[0].changes", "components[0].changes[5]", "components[0].files[0].note"]);
    expect(e[0]!.message).toContain("one sentence");
    expect(errorsOf({ version: 1, components: [long] }, { ...env, summaryRules: false })).toEqual([]);
  });

  it("checks the diagrams: nodes required, known component and endpoints", () => {
    const diagrams = [
      {
        id: "d", title: "D",
        nodes: [{ id: "A", status: "added", component: "nope" }, { id: "A", status: "gone" }],
        edges: [{ from: "A", to: "Z", status: "added" }],
      },
      { id: "e", title: "E" },
    ];
    const e = errorsOf({ version: 1, diagrams });
    expect(e.map((x) => x.path)).toEqual([
      "diagrams[0].nodes[1].id",
      "diagrams[0].nodes[0].component",
      "diagrams[0].nodes[1].status",
      "diagrams[0].edges[0].to",
      "diagrams[1].nodes",
    ]);
  });

  it("accepts a flow and a states diagram with their node and edge types", () => {
    const diagrams = [
      {
        id: "post", title: "Posting a comment", kind: "flow",
        nodes: [
          { id: "form", status: "unchanged", type: "human" },
          { id: "check", status: "added", type: "decision" },
          { id: "save", status: "added" },
          { id: "db", status: "unchanged", type: "external" },
        ],
        edges: [
          { from: "form", to: "check" },
          { from: "check", to: "save", type: "branch", label: "if valid" },
          { from: "check", to: "form", type: "back", label: "error shown" },
          { from: "save", to: "db", type: "next" },
        ],
      },
      {
        id: "life", title: "Comment states", kind: "states",
        nodes: [{ id: "draft", status: "added", initial: true }, { id: "posted", status: "added", final: true }],
        edges: [{ from: "draft", to: "posted", label: "submitted" }],
      },
    ];
    expect(errorsOf({ version: 1, diagrams })).toEqual([]);
  });

  it("refuses a kind's fields on another kind, and a branch or a transition without its label", () => {
    const diagrams = [
      {
        id: "d", title: "D", kind: "graph",
        nodes: [{ id: "A", status: "added", type: "step", initial: true }],
      },
      {
        id: "f", title: "F", kind: "flow",
        nodes: [{ id: "A", status: "added", type: "loop", final: true }, { id: "B", status: "added" }],
        edges: [{ from: "A", to: "B", type: "branch" }, { from: "B", to: "A", type: "jump" }],
      },
      {
        id: "s", title: "S", kind: "states",
        nodes: [{ id: "A", status: "added", initial: "yes" }, { id: "B", status: "added", type: "step" }],
        edges: [{ from: "A", to: "B", label: " ", type: "next" }],
      },
    ];
    const e = errorsOf({ version: 1, diagrams });
    expect(e.map((x) => x.path)).toEqual([
      "diagrams[0].kind",
      "diagrams[0].nodes[0].type",
      "diagrams[0].nodes[0].initial",
      "diagrams[1].nodes[0].type",
      "diagrams[1].nodes[0].final",
      "diagrams[1].edges[0].label",
      "diagrams[1].edges[1].type",
      "diagrams[2].nodes[0].initial",
      "diagrams[2].nodes[1].type",
      "diagrams[2].edges[0].type",
      "diagrams[2].edges[0].label",
    ]);
    expect(e[1]!.message).toBe('only a flow diagram has type (add "kind": "flow")');
    expect(e[5]!.message).toContain("its condition");
    expect(e[10]!.message).toContain("the event");
  });

  it("checks the evidence of nodes and edges against the proofs and the declared tests", () => {
    const proofs = [{ id: "red-green", kind: "test", title: "An empty comment is refused", test: { path: "tests/comments.test.ts", name: "rejects an empty comment" }, base: { result: "fail" }, head: { result: "pass" } }];
    const diagram = (evidence: object) => ({
      id: "domain", title: "Data model",
      nodes: [{ id: "Comment", status: "added", ...evidence }, { id: "Article", status: "unchanged" }],
      edges: [{ from: "Comment", to: "Article", label: "belongs to", ...evidence }],
    });
    const ok = { proofs: ["red-green"], tests: [{ path: "./tests\\comments.test.ts", name: "rejects an empty comment" }] };
    const { manifest, errors } = validateManifest({ ...EXAMPLE, proofs, diagrams: [diagram(ok)] }, env);
    expect(errors).toEqual([]);
    expect(manifest!.diagrams![0]!.nodes[0]!.tests).toEqual([{ path: "tests/comments.test.ts", name: "rejects an empty comment" }]);

    const bad = { proofs: ["nope", ""], tests: [{ path: "tests/comments.test.ts", name: "other" }, { path: "x", name: "y", line: 3 }] };
    const e = errorsOf({ ...EXAMPLE, proofs, diagrams: [diagram(bad)] });
    expect(e.map((x) => x.path).slice(0, 5)).toEqual([
      "diagrams[0].nodes[0].proofs[1]",
      "diagrams[0].nodes[0].proofs[0]",
      "diagrams[0].nodes[0].tests[0]",
      "diagrams[0].nodes[0].tests[1].line",
      "diagrams[0].nodes[0].tests[1]",
    ]);
    expect(e[1]!.message).toBe('unknown proof: "nope"');
    expect(e[2]!.message).toContain("no symbol declares this test");

    const { symbols: _, ...noSymbols } = EXAMPLE;
    const arch = errorsOf({ ...noSymbols, review: "architecture", proofs, diagrams: [diagram(ok)] });
    expect(arch.map((x) => x.path)).toEqual([
      "diagrams[0].nodes[0].proofs",
      "diagrams[0].nodes[0].tests",
      "diagrams[0].edges[0].proofs",
      "diagrams[0].edges[0].tests",
    ]);
    expect(arch[0]!.message).toContain("not allowed in an architecture review");
  });

  it("checks symbol and test lines at the branch head", () => {
    const symbols = [
      { path: "src/comments/service.ts", name: "A", line: 49, endLine: 51 },
      { path: "src/comments/service.ts", name: "B", line: 10, endLine: 5 },
      { path: "src/absent.ts", name: "C", line: 1 },
      { path: "src/models/comment.ts", name: "D", line: 0, tests: [{ path: "tests/comments.test.ts", name: "t", line: 61 }] },
      { path: "src/comments/service.ts", name: "A", line: 1 },
    ];
    const e = errorsOf({ version: 1, symbols });
    expect(e.map((x) => x.path)).toEqual([
      "symbols[0].endLine",
      "symbols[1].endLine",
      "symbols[2].path",
      "symbols[3].line",
      "symbols[3].tests[0].line",
      "symbols[4].name",
    ]);
    expect(e[0]!.message).toContain("(50 lines)");
    expect(e[2]!.message).toContain("does not exist at the branch head");
    expect(e[5]!.message).toContain("duplicate");
  });

  it("lists every error at once", () => {
    const e = errorsOf({ version: 3, summary: 1, components: [{ id: "x" }] });
    expect(e.length).toBe(4);
  });
});

describe("glob patterns", () => {
  it.each([
    ["src/comments/**", "src/comments/a/b.ts", true],
    ["src/comments/**", "src/commentsx/a.ts", false],
    ["src/*.ts", "src/a.ts", true],
    ["src/*.ts", "src/a/b.ts", false],
    ["**/*.test.ts", "a.test.ts", true],
    ["**/*.test.ts", "x/y/a.test.ts", true],
    ["a/**/b.ts", "a/b.ts", true],
    ["a/**/b.ts", "a/x/y/b.ts", true],
    ["src/?.ts", "src/a.ts", true],
    ["src/?.ts", "src/ab.ts", false],
    ["src/comments/", "src/comments/x.ts", true],
    ["src/(x)+.ts", "src/(x)+.ts", true],
    ["src/a.ts", "src/aats", false],
    ["./src/a.ts", "src/a.ts", true],
  ])("%s on %s: %s", (pattern, path, expected) => {
    expect(matchGlob(pattern, path)).toBe(expected);
  });

  it("puts a file in the first component that covers it", () => {
    const components = [
      { id: "model", name: "M", status: "added" as const, files: ["src/models/**"] },
      { id: "all", name: "A", status: "modified" as const, files: ["src/**"] },
      { id: "none", name: "N", status: "removed" as const },
    ];
    expect(componentOf(components, "src/models/a.ts")).toBe("model");
    expect(componentOf(components, "src/x.ts")).toBe("all");
    expect(componentOf(components, "README.md")).toBeNull();
    expect(componentOf([{ id: "k", name: "K", status: "added", files: [{ path: "README.md", note: "x" }] }], "README.md")).toBe("k");
    expect(componentsTouched(components, ["README.md", "src/x.ts", "src/y.ts"])).toEqual(["all"]);
    expect(globToRegExp("src/**")).toBe(globToRegExp("src/**"));
  });
});

describe("thread targets", () => {
  const m = validateManifest(EXAMPLE, env).manifest as Manifest;

  it("parses and formats CLI targets", () => {
    for (const s of ["@summary", "@attention:0", "@media:article-page", "@component:comments", "@diagram:domain", "@node:domain/Comment"]) {
      expect(formatTarget(parseTarget(s)!)).toBe(s);
    }
    expect(parseTarget("@node:domain/a/b")).toEqual({ type: "node", diagram: "domain", id: "a/b" });
    for (const s of ["@summary:x", "@attention:-1", "@attention", "@diagram", "@node:domain", "@node:/x", "@file:a", "summary"]) {
      expect(parseTarget(s)).toBeNull();
    }
  });

  it("checks the shape received from the API", () => {
    expect(toTarget({ type: "attention", index: 0, extra: 1 })).toEqual({ type: "attention", index: 0 });
    expect(toTarget({ type: "attention", index: "0" })).toBeNull();
    expect(toTarget({ type: "component", id: "" })).toBeNull();
    expect(toTarget({ type: "node", diagram: "d" })).toBeNull();
    expect(toTarget("summary")).toBeNull();
  });

  it("finds the target in the manifest and gives its title", () => {
    expect(targetExists(m, { type: "node", diagram: "domain", id: "Comment" })).toBe(true);
    expect(targetExists(m, { type: "attention", index: 1 })).toBe(false);
    expect(targetExists({ version: 1 }, { type: "summary" })).toBe(false);
    expect(targetExists(null, { type: "summary" })).toBe(false);
    expect(targetLabel({ type: "component", id: "comments" }, m)).toBe('Component "Comments"');
    expect(targetLabel({ type: "node", diagram: "domain", id: "Comment" }, m)).toBe('Diagram "Data model", node "Comment"');
    expect(targetExists(m, { type: "diagram", id: "domain" })).toBe(true);
    expect(targetLabel({ type: "diagram", id: "domain" }, m)).toBe('Diagram "Data model"');
    expect(targetLabel({ type: "diagram", id: "gone" }, m)).toBe("Diagram gone (missing from the current manifest)");
    expect(targetSection({ type: "diagram", id: "domain" })).toBe("Architecture");
    expect(targetLabel({ type: "attention", index: 0 }, m)).toContain("Attention point 0 (risky): The migration");
    expect(targetLabel({ type: "media", id: "gone" }, m)).toBe("Media gone (missing from the current manifest)");
  });

  it("marks a thread on a removed or moved attention point as missing, instead of attaching it to the next point", () => {
    const text = m.attention![0]!.text;
    expect(targetExists(m, { type: "attention", index: 0, text })).toBe(true);
    const moved = { ...m, attention: [{ level: "unsure" as const, text: "Another point" }, m.attention![0]!] };
    expect(targetExists(moved, { type: "attention", index: 0, text })).toBe(false);
  });

  it("normalizes the paths of symbols, tests and refs", () => {
    const { manifest } = validateManifest(
      {
        version: 1,
        review: "code",
        attention: [{ level: "risk", text: "x", refs: ["./src/a.ts#f", "comments"] }],
        symbols: [{ path: "./src/a.ts", name: "f", line: 1, tests: [{ path: ".\\tests\\a.test.ts", name: "t", line: 1 }] }],
      },
      { lineCount: (p) => (p === "src/a.ts" || p === "tests/a.test.ts" ? 10 : null) },
    );
    expect(manifest!.symbols![0]!.path).toBe("src/a.ts");
    expect(manifest!.symbols![0]!.tests[0]!.path).toBe("tests/a.test.ts");
    expect(manifest!.attention![0]!.refs).toEqual(["src/a.ts#f", "comments"]);
    const dup = validateManifest(
      { version: 1, review: "code", symbols: [{ path: "./src/a.ts", name: "f", line: 1 }, { path: "src/a.ts", name: "f", line: 2 }] },
      { lineCount: () => 10 },
    );
    expect(dup.errors.map((e) => e.message)).toEqual(["duplicate symbol: src/a.ts#f"]);
  });

  it("title of a thread on a vanished attention point: the saved text, marked missing", () => {
    const label = targetLabel({ type: "attention", index: 0, text: "Old point" }, m);
    expect(label).toBe("Attention point 0: Old point (missing from the current manifest)");
  });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);

describe("media", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lr-media-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("detects types from the content", () => {
    expect(sniff(PNG)).toBe("png");
    expect(sniff(WEBM)).toBe("webm");
    expect(sniff(Buffer.from("GIF89a....."))).toBe("gif");
    expect(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniff(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(sniff(Buffer.from("\0\0\0\x18ftypmp42"))).toBe("mp4");
    expect(sniff(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  });

  it("rejects a missing, mistyped or too large file, and warns above 10 MB", () => {
    writeFileSync(join(dir, "a.png"), PNG);
    writeFileSync(join(dir, "fake.png"), "<html>");
    writeFileSync(join(dir, "photo.JPG"), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    expect(inspectMedia(join(dir, "a.png"))).toEqual({});
    expect(inspectMedia(join(dir, "photo.JPG"))).toEqual({});
    expect(inspectMedia(join(dir, "nope.png")).error).toContain("file not found");
    expect(inspectMedia(join(dir, "fake.png")).error).toContain("is not a png file");
    writeFileSync(join(dir, "big.png"), PNG);
    truncateSync(join(dir, "big.png"), MEDIA_WARN_BYTES + 1);
    expect(inspectMedia(join(dir, "big.png")).warning).toContain("over 10 MB");
    writeFileSync(join(dir, "huge.png"), PNG);
    truncateSync(join(dir, "huge.png"), MEDIA_MAX_BYTES + 1);
    expect(inspectMedia(join(dir, "huge.png")).error).toContain("over the 100 MB limit");
  });

  it("copies files under their hash and keeps ids already stored", () => {
    writeFileSync(join(dir, "a.png"), PNG);
    writeFileSync(join(dir, "b.webm"), WEBM);
    const store = join(dir, "store");
    const m: Manifest = { version: 1, media: [{ id: "x", title: "X", before: "a.png", after: "b.webm" }] };
    const out = importMedia(m, dir, store);
    const { before, after } = out.media![0]!;
    expect(before).toMatch(MEDIA_ID);
    expect(after).toMatch(/^[0-9a-f]{12}\.webm$/);
    expect(readFileSync(join(store, before!))).toEqual(PNG);
    expect(m.media![0]!.before).toBe("a.png");
    rmSync(join(dir, "a.png"));
    expect(importMedia(out, dir, store).media![0]!.before).toBe(before);
    expect(existsSync(join(store, before!))).toBe(true);
  });
});
