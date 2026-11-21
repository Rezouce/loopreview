import { mapRange } from "./linemap.ts";
import type {
  FileDiff, LinePosition, Manifest, ManifestAttention, ManifestComponent, ReviewType, SymbolPosition, ThreadTarget,
} from "./model.ts";
import { ATTENTION_LEVELS, CHANGE_STATUSES, DIAGRAM_STATUSES, REVIEW_TYPES } from "./model.ts";

/**
 * A review's manifest (lr publish): format validation, component glob patterns, targets of
 * threads not anchored to lines, and mapping of symbol lines. Module without disk access: the
 * UI can import it.
 */

export const MEDIA_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm"] as const;
/** Id of a stored media file: the first 12 characters of its sha256, then the extension. */
export const MEDIA_ID = /^[0-9a-f]{12}\.(png|jpe?g|gif|webp|mp4|webm)$/;
/** Manifest ids: no spaces and no "/" (separator in @node:<diagram>/<node>). */
const ID = /^[^\s/]+$/;

export const extOf = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";

/* ---------- validation ---------- */

export interface ManifestIssue {
  /** JSON path of the faulty value (`components[2].files`), empty for the root. */
  path: string;
  message: string;
}

export interface ValidateEnv {
  /** Line count of a file at the branch head, null if it does not exist there. */
  lineCount?: (path: string) => number | null;
  /** Checks a media file (`before` / `after`): an error message, or null if it is fine. */
  media?: (ref: string, path: string) => string | null;
  /**
   * `review` is required when publishing (the default). Shared snapshots read it without
   * requiring it: a manifest saved before this field existed can still be imported.
   */
  requireReview?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const at = (p: string, key: string) => (p ? `${p}.${key}` : key);
const show = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));

class Check {
  readonly errors: ManifestIssue[] = [];

  add(path: string, message: string) {
    this.errors.push({ path, message });
  }

  keys(o: Obj, p: string, allowed: string[]) {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) this.add(at(p, k), `unknown field (expected: ${allowed.join(", ")})`);
  }

  text(o: Obj, key: string, p: string, required: boolean) {
    const v = o[key];
    if (v === undefined && !required) return;
    if (typeof v !== "string" || (required && !v.trim())) this.add(at(p, key), `expected ${required ? "a non-empty" : "a"} string (got: ${show(v)})`);
  }

  id(o: Obj, key: string, p: string) {
    const v = o[key];
    if (typeof v !== "string" || !ID.test(v)) this.add(at(p, key), `expected an id, without spaces or "/" (got: ${show(v)})`);
  }

  oneOf(o: Obj, key: string, p: string, values: readonly string[], required: boolean) {
    const v = o[key];
    if (v === undefined && !required) return;
    if (typeof v !== "string" || !values.includes(v)) this.add(at(p, key), `expected one of: ${values.join(", ")} (got: ${show(v)})`);
  }

  strings(o: Obj, key: string, p: string) {
    const v = o[key];
    if (v === undefined) return;
    if (!Array.isArray(v)) return this.add(at(p, key), "expected a list of strings");
    v.forEach((x, i) => {
      if (typeof x !== "string" || !x.trim()) this.add(`${at(p, key)}[${i}]`, `expected a non-empty string (got: ${show(x)})`);
    });
  }

  /** Walks a list of objects; returns the items that are objects, with their path. */
  list(o: Obj, key: string, p: string, required = false): [Obj, string][] {
    const v = o[key];
    if (v === undefined && !required) return [];
    if (!Array.isArray(v)) {
      this.add(at(p, key), "expected a list");
      return [];
    }
    const out: [Obj, string][] = [];
    v.forEach((x, i) => {
      const path = `${at(p, key)}[${i}]`;
      if (isObj(x)) out.push([x, path]);
      else this.add(path, "expected an object");
    });
    return out;
  }

  unique(items: [Obj, string][], key: string, what: string) {
    const seen = new Set<string>();
    for (const [o, p] of items) {
      const v = o[key];
      if (typeof v !== "string") continue;
      if (seen.has(v)) this.add(at(p, key), `duplicate ${what}: ${v}`);
      seen.add(v);
    }
  }

  /** `line` and `endLine`: integers, in order, within the bounds of the file at the branch head. */
  lines(o: Obj, p: string, env: ValidateEnv) {
    const line = o.line;
    const end = o.endLine ?? line;
    const intOk = (v: unknown) => Number.isInteger(v) && (v as number) >= 1;
    if (!intOk(line)) this.add(at(p, "line"), `expected a line number, starting at 1 (got: ${show(line)})`);
    if (o.endLine !== undefined && !intOk(o.endLine)) this.add(at(p, "endLine"), `expected a line number, starting at 1 (got: ${show(o.endLine)})`);
    if (!intOk(line) || !intOk(end)) return;
    if ((end as number) < (line as number)) return this.add(at(p, "endLine"), `endLine (${end}) is before line (${line})`);
    if (typeof o.path !== "string" || !env.lineCount) return;
    const count = env.lineCount(o.path);
    if (count === null) return this.add(at(p, "path"), `${o.path} does not exist at the branch head`);
    if ((end as number) > count) this.add(at(p, o.endLine === undefined ? "line" : "endLine"), `past the end of ${o.path} (${count} lines)`);
  }
}

export interface ValidationResult {
  /** The normalized manifest (defaults filled in), or null if there are errors. */
  manifest: Manifest | null;
  errors: ManifestIssue[];
}

/** Validates the manifest's format (not its content) and lists every error at once. */
export function validateManifest(raw: unknown, env: ValidateEnv = {}): ValidationResult {
  const c = new Check();
  if (!isObj(raw)) {
    c.add("", "the manifest must be a JSON object");
    return { manifest: null, errors: c.errors };
  }
  // Paths are cleaned before the checks: git does not find "src\a.ts", and "./a.ts#f" must be
  // recognized as a duplicate of "a.ts#f".
  const input = cleanInputPaths(raw);
  c.keys(input, "", ["version", "review", "summary", "attention", "media", "components", "diagrams", "symbols"]);
  if (input.version !== 1) c.add("version", `expected version: 1 (got: ${show(input.version)})`);
  c.oneOf(input, "review", "", REVIEW_TYPES, env.requireReview !== false);
  // Architecture review: the code is not ready, its symbols have no lines to review yet.
  if (input.review === "architecture" && input.symbols !== undefined) {
    c.add("symbols", "not allowed in an architecture review: publish the symbols with the code review (review: \"code\")");
  }
  c.text(input, "summary", "", false);

  for (const [a, p] of c.list(input, "attention", "")) {
    c.keys(a, p, ["level", "text", "refs"]);
    c.oneOf(a, "level", p, ATTENTION_LEVELS, true);
    c.text(a, "text", p, true);
    c.strings(a, "refs", p);
  }

  const media = c.list(input, "media", "");
  c.unique(media, "id", "id");
  for (const [m, p] of media) {
    c.keys(m, p, ["id", "title", "caption", "before", "after"]);
    c.id(m, "id", p);
    c.text(m, "title", p, true);
    c.text(m, "caption", p, false);
    if (m.before === undefined && m.after === undefined) c.add(p, "before or after is required");
    for (const side of ["before", "after"] as const) {
      const v = m[side];
      if (v === undefined) continue;
      if (typeof v !== "string" || !v.trim()) {
        c.add(at(p, side), `expected a path (got: ${show(v)})`);
        continue;
      }
      if (!(MEDIA_EXTENSIONS as readonly string[]).includes(extOf(v))) {
        c.add(at(p, side), `file type not accepted: ${v} (expected: ${MEDIA_EXTENSIONS.join(", ")})`);
        continue;
      }
      const err = env.media?.(v, at(p, side));
      if (err) c.add(at(p, side), err);
    }
  }

  const components = c.list(input, "components", "");
  c.unique(components, "id", "id");
  for (const [o, p] of components) {
    c.keys(o, p, ["id", "name", "status", "description", "files", "dependsOn"]);
    c.id(o, "id", p);
    c.text(o, "name", p, true);
    c.oneOf(o, "status", p, CHANGE_STATUSES, true);
    c.text(o, "description", p, false);
    c.strings(o, "files", p);
    c.strings(o, "dependsOn", p);
  }
  const componentIds = new Set(components.map(([o]) => o.id).filter((x): x is string => typeof x === "string"));

  const diagrams = c.list(input, "diagrams", "");
  c.unique(diagrams, "id", "id");
  for (const [d, p] of diagrams) {
    c.keys(d, p, ["id", "title", "description", "nodes", "edges"]);
    c.id(d, "id", p);
    c.text(d, "title", p, true);
    c.text(d, "description", p, false);
    const nodes = c.list(d, "nodes", p, true);
    c.unique(nodes, "id", "node id");
    for (const [n, np] of nodes) {
      c.keys(n, np, ["id", "label", "status", "component", "note"]);
      c.id(n, "id", np);
      c.text(n, "label", np, false);
      c.oneOf(n, "status", np, DIAGRAM_STATUSES, true);
      c.text(n, "note", np, false);
      if (n.component !== undefined && !componentIds.has(n.component as string)) {
        c.add(at(np, "component"), `unknown component: ${show(n.component)}`);
      }
    }
    const nodeIds = new Set(nodes.map(([n]) => n.id));
    for (const [e, ep] of c.list(d, "edges", p)) {
      c.keys(e, ep, ["from", "to", "label", "status"]);
      for (const end of ["from", "to"] as const) {
        if (!nodeIds.has(e[end])) c.add(at(ep, end), `unknown node in this diagram: ${show(e[end])}`);
      }
      c.text(e, "label", ep, false);
      c.oneOf(e, "status", ep, DIAGRAM_STATUSES, false);
    }
  }

  const symbols = c.list(input, "symbols", "");
  const seen = new Set<string>();
  for (const [s, p] of symbols) {
    c.keys(s, p, ["path", "name", "line", "endLine", "summary", "tests"]);
    c.text(s, "path", p, true);
    c.text(s, "name", p, true);
    c.text(s, "summary", p, false);
    c.lines(s, p, env);
    const key = `${s.path}#${s.name}`;
    if (seen.has(key)) c.add(at(p, "name"), `duplicate symbol: ${key}`);
    seen.add(key);
    for (const [t, tp] of c.list(s, "tests", p)) {
      c.keys(t, tp, ["path", "name", "line", "endLine", "explanation"]);
      c.text(t, "path", tp, true);
      c.text(t, "name", tp, true);
      c.text(t, "explanation", tp, false);
      c.lines(t, tp, env);
    }
  }

  if (c.errors.length) return { manifest: null, errors: c.errors };
  return { manifest: normalize(input as unknown as Manifest), errors: [] };
}

/** Fills in the defaults: `endLine` = `line`, `tests` = [], `edges[].status` = "unchanged". */
function normalize(input: Manifest): Manifest {
  const m = structuredClone(input);
  for (const d of m.diagrams ?? []) for (const e of d.edges ?? []) e.status ??= "unchanged";
  for (const s of m.symbols ?? []) {
    s.endLine ??= s.line;
    s.tests ??= [];
    for (const t of s.tests) t.endLine ??= t.line;
  }
  return m;
}

/** Copy of the raw input with cleaned paths, assuming nothing about its shape (it is not validated yet). */
function cleanInputPaths(input: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(input);
  const fix = (o: unknown) => {
    if (isObj(o) && typeof o.path === "string") o.path = cleanPath(o.path);
  };
  if (Array.isArray(out.symbols)) {
    for (const s of out.symbols) {
      fix(s);
      if (isObj(s) && Array.isArray(s.tests)) s.tests.forEach(fix);
    }
  }
  if (Array.isArray(out.attention)) {
    for (const a of out.attention) if (isObj(a) && Array.isArray(a.refs)) a.refs = a.refs.map((r) => (typeof r === "string" ? cleanPath(r) : r));
  }
  return out;
}

/** The path as git writes it in a diff ("./a\b" becomes "a/b"): otherwise line mapping and links do not find it. */
function cleanPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

/** A manifest's review type: a manifest saved before the `review` field existed counts as `code`. */
export const reviewTypeOf = (m: Manifest | null | undefined): ReviewType => m?.review ?? "code";

export const formatIssues = (errors: ManifestIssue[]) => errors.map((e) => `  - ${e.path || "(root)"}: ${e.message}`).join("\n");

/* ---------- glob patterns ---------- */

const globCache = new Map<string, RegExp>();

/**
 * Glob pattern to regular expression: `*` and `?` stay within a segment, `**` crosses folders
 * (`a/**\/b` also covers `a/b`). A pattern ending with "/" covers the whole folder.
 */
export function globToRegExp(pattern: string): RegExp {
  const cached = globCache.get(pattern);
  if (cached) return cached;
  let p = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  if (p.endsWith("/")) p += "**";
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i]!;
    if (ch === "*" && p[i + 1] === "*") {
      i++;
      if (p[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  const rx = new RegExp(`^${re}$`);
  globCache.set(pattern, rx);
  return rx;
}

export const matchGlob = (pattern: string, path: string) => globToRegExp(pattern).test(path);

/** A file's component: the first one with a matching pattern. */
export function componentOf(components: ManifestComponent[] | undefined, path: string): string | null {
  for (const c of components ?? []) if ((c.files ?? []).some((f) => matchGlob(f, path))) return c.id;
  return null;
}

/** Components touched by a list of changed files, in manifest order. */
export function componentsTouched(components: ManifestComponent[] | undefined, paths: string[]): string[] {
  const hit = new Set(paths.map((p) => componentOf(components, p)).filter((x): x is string => !!x));
  return (components ?? []).map((c) => c.id).filter((id) => hit.has(id));
}

/* ---------- targets of threads not anchored to lines ---------- */

/** Checks the shape of a received target (API, CLI) and keeps only the useful fields. */
export function toTarget(v: unknown): ThreadTarget | null {
  if (!isObj(v)) return null;
  const s = (x: unknown) => (typeof x === "string" && x.trim() ? x : null);
  switch (v.type) {
    case "review":
      return { type: "review" };
    case "summary":
      return { type: "summary" };
    case "attention":
      return Number.isInteger(v.index) && (v.index as number) >= 0 ? { type: "attention", index: v.index as number } : null;
    case "media":
    case "component":
      return s(v.id) ? { type: v.type, id: s(v.id)! } : null;
    case "node":
      return s(v.diagram) && s(v.id) ? { type: "node", diagram: s(v.diagram)!, id: s(v.id)! } : null;
    default:
      return null;
  }
}

/** The targets an agent can write, for error messages. */
export const TARGET_SYNTAX = "@review (the whole review), @summary, @attention:<i>, @media:<id>, @component:<id> or @node:<diagram>/<node>";

/** Reads a target written for the CLI: @review, @summary, @attention:<i>, @media:<id>, @component:<id>, @node:<diagram>/<node>. */
export function parseTarget(s: string): ThreadTarget | null {
  const m = /^@(review|summary|attention|media|component|node)(?::(.+))?$/.exec(s.trim());
  if (!m) return null;
  const [, type, arg] = m;
  if (type === "review" || type === "summary") return arg === undefined ? { type } : null;
  if (arg === undefined) return null;
  if (type === "attention") return /^\d+$/.test(arg) ? { type: "attention", index: Number(arg) } : null;
  if (type === "node") {
    const i = arg.indexOf("/");
    return i > 0 && i < arg.length - 1 ? { type: "node", diagram: arg.slice(0, i), id: arg.slice(i + 1) } : null;
  }
  return toTarget({ type, id: arg });
}

export function formatTarget(t: ThreadTarget): string {
  switch (t.type) {
    case "review":
      return "@review";
    case "summary":
      return "@summary";
    case "attention":
      return `@attention:${t.index}`;
    case "node":
      return `@node:${t.diagram}/${t.id}`;
    default:
      return `@${t.type}:${t.id}`;
  }
}

function resolveTarget(m: Manifest | null | undefined, t: ThreadTarget) {
  // The whole review does not depend on the manifest: it always exists.
  if (t.type === "review") return { review: true };
  if (!m) return null;
  switch (t.type) {
    case "summary":
      return m.summary?.trim() ? { summary: m.summary } : null;
    case "attention": {
      const a = m.attention?.[t.index];
      return a && (t.text === undefined || a.text === t.text) ? a : null;
    }
    case "media":
      return m.media?.find((x) => x.id === t.id) ?? null;
    case "component":
      return m.components?.find((x) => x.id === t.id) ?? null;
    case "node": {
      const d = m.diagrams?.find((x) => x.id === t.diagram);
      const n = d?.nodes.find((x) => x.id === t.id);
      return d && n ? { diagram: d, node: n } : null;
    }
  }
}

export const targetExists = (m: Manifest | null | undefined, t: ThreadTarget) => resolveTarget(m, t) !== null;

/** Section of the Markdown message where a targeted thread goes ("General": the whole review). */
export type TargetSection = "General" | "Overview" | "Architecture";
export const TARGET_SECTIONS: TargetSection[] = ["General", "Overview", "Architecture"];
export const targetSection = (t: ThreadTarget): TargetSection =>
  t.type === "review" ? "General" : t.type === "component" || t.type === "node" ? "Architecture" : "Overview";

export const ATTENTION_LABEL = { risk: "risky", unsure: "unsure", breaking: "breaking" } as const;
const clip = (s: string, n = 80) => {
  const line = s.split("\n")[0]!.trim();
  return line.length > n ? line.slice(0, n - 1) + "…" : line;
};

/** Readable title of a target, from the current manifest. */
export function targetLabel(t: ThreadTarget, m: Manifest | null | undefined): string {
  const absent = " (missing from the current manifest)";
  switch (t.type) {
    case "review":
      return "Whole review";
    case "summary":
      return "Summary" + (targetExists(m, t) ? "" : absent);
    case "attention": {
      const a = resolveTarget(m, t) as ManifestAttention | null;
      if (a) return `Attention point ${t.index} (${ATTENTION_LABEL[a.level]}): ${clip(a.text)}`;
      return `Attention point ${t.index}${t.text !== undefined ? `: ${clip(t.text)}` : ""}${absent}`;
    }
    case "media": {
      const x = m?.media?.find((y) => y.id === t.id);
      return x ? `Media "${x.title}"` : `Media ${t.id}${absent}`;
    }
    case "component": {
      const x = m?.components?.find((y) => y.id === t.id);
      return x ? `Component "${x.name}"` : `Component ${t.id}${absent}`;
    }
    case "node": {
      const d = m?.diagrams?.find((y) => y.id === t.diagram);
      const n = d?.nodes.find((y) => y.id === t.id);
      return d && n ? `Diagram "${d.title}", node "${n.label ?? n.id}"` : `Node ${t.diagram}/${t.id}${absent}`;
    }
  }
}

/* ---------- line mapping ---------- */

/**
 * Current positions of the symbols and their tests. `changes`: diff -U0 between the head of the
 * described revision and the current head, indexed by old path (empty if nothing moved).
 */
export function mapSymbols(m: Manifest, changes: Map<string, FileDiff>): SymbolPosition[] {
  const place = (path: string, line: number, endLine: number): LinePosition => {
    const change = changes.get(path);
    if (!change) return { path, start: line, end: endLine, outdated: false };
    const r = mapRange(change.hunks, line, endLine);
    // A file deleted since then keeps its path; all its lines then count as "changed".
    return { path: change.status === "deleted" ? path : change.path, start: r.start, end: r.end, outdated: r.outdated };
  };
  return (m.symbols ?? []).map((s) => ({
    ...place(s.path, s.line, s.endLine),
    tests: s.tests.map((t) => place(t.path, t.line, t.endLine)),
  }));
}
