import { splitSentences, SUMMARY_MAX, SUMMARY_SENTENCES } from "./lead.ts";
import { mapRange } from "./linemap.ts";
import type {
  AttentionKind, AttentionLevel, ComponentFile, DiagramKind, FileDiff, LinePosition, Manifest, ManifestAttention, ManifestComponent, ReviewType, SymbolPosition, ThreadTarget,
} from "./model.ts";
import {
  ATTENTION_KINDS, ATTENTION_LEVELS, CHANGE_STATUSES, DIAGRAM_KINDS, DIAGRAM_STATUSES, FLOW_EDGE_TYPES, FLOW_NODE_TYPES, PROOF_KINDS, REVIEW_TYPES, RUN_RESULTS,
} from "./model.ts";
import { PROJECT_CHECKS_MAX, PROOF_OUTPUT_MAX, PROOF_TITLE_MAX, PROOFS_MAX } from "./proofs.ts";
import { isObj, type Obj, show } from "./json.ts";

const MEDIA_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm"] as const;
export const MEDIA_ID = /^[0-9a-f]{12}\.(png|jpe?g|gif|webp|mp4|webm)$/;
const ID = /^[^\s/]+$/;

export const extOf = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";

export interface ManifestIssue {
  path: string;
  message: string;
}

export interface ValidateEnv {
  lineCount?: (path: string) => number | null;
  media?: (ref: string, path: string) => string | null;
  requireReview?: boolean;
  /**
   * The rules that keep a summary readable by a human, and the refusal of the retired `details` (ADR 0024), hold for
   * what is published, not for stored data.
   */
  summaryRules?: boolean;
  /** Stored manifests may hold the retired "note" kind (ADR 0011, ADR 0023); a published one may not. */
  retiredKinds?: boolean;
}

const at = (p: string, key: string) => (p ? `${p}.${key}` : key);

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

  /** A string of at most `max` characters, once trimmed. */
  max(o: Obj, key: string, p: string, max: number, hint: string) {
    const v = o[key];
    if (typeof v === "string" && v.trim().length > max) this.add(at(p, key), `expected at most ${max} characters (got ${v.trim().length}): ${hint}`);
  }

  /** At most `max` entries in a list. */
  count(o: Obj, key: string, max: number, hint: string) {
    const v = o[key];
    if (Array.isArray(v) && v.length > max) this.add(key, `expected at most ${max} entries (got ${v.length}): ${hint}`);
  }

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

const PROOF_FIELDS: Record<string, string[]> = { media: ["media"], test: ["test", "base", "head"], command: ["command", "output"] };
const ONE_LINE = "one line, the details go in the output";
const EXCERPT = "keep the relevant lines";

function run(c: Check, o: Obj, key: string, p: string) {
  const v = o[key];
  if (!isObj(v)) return c.add(at(p, key), `expected {"result": "pass" or "fail", "output": "…"} (got: ${show(v)})`);
  const rp = at(p, key);
  c.keys(v, rp, ["result", "output"]);
  c.oneOf(v, "result", rp, RUN_RESULTS, true);
  c.text(v, "output", rp, false);
  c.max(v, "output", rp, PROOF_OUTPUT_MAX, EXCERPT);
}

// Proofs (ADR 0032): ids unique, a media proof refers to a media item of the manifest (one proof per item), a test
// proof gives the test and how it ran on the base and on the branch, a command proof the command.
function validateProofs(c: Check, input: Obj, mediaIds: string[]) {
  const proofs = c.list(input, "proofs", "");
  c.count(input, "proofs", PROOFS_MAX, "keep the proofs that convince, the rest goes in a comment");
  c.unique(proofs, "id", "id");
  const usedMedia = new Map<string, string>();
  for (const [o, p] of proofs) {
    c.oneOf(o, "kind", p, PROOF_KINDS, true);
    const kind = typeof o.kind === "string" && o.kind in PROOF_FIELDS ? o.kind : null;
    c.keys(o, p, ["id", "kind", "title", ...Object.values(PROOF_FIELDS).flat()]);
    c.id(o, "id", p);
    c.text(o, "title", p, true);
    c.max(o, "title", p, PROOF_TITLE_MAX, "say in one line what it proves");
    if (!kind) continue;
    const own = PROOF_FIELDS[kind]!;
    for (const [k, fields] of Object.entries(PROOF_FIELDS)) {
      if (k === kind) continue;
      for (const f of fields) if (o[f] !== undefined && !own.includes(f)) c.add(at(p, f), `only a ${k} proof has ${f}`);
    }
    // Comments on a media item the block shows on its own go to @media:<id>: a proof may share that id only by being its proof.
    if (typeof o.id === "string" && mediaIds.includes(o.id) && !(kind === "media" && o.media === o.id)) {
      c.add(at(p, "id"), `${o.id} is the id of a media item: give the proof another id`);
    }
    if (kind === "media") {
      const ref = o.media;
      if (typeof ref !== "string" || !mediaIds.includes(ref)) {
        c.add(at(p, "media"), `expected the id of a media item of this manifest${mediaIds.length ? ` (${mediaIds.join(", ")})` : ": add the screenshots to media first"} (got: ${show(ref)})`);
      } else if (usedMedia.has(ref)) c.add(at(p, "media"), `media ${ref} is already the proof ${usedMedia.get(ref)}`);
      else usedMedia.set(ref, String(o.id));
    }
    if (kind === "test") {
      const t = o.test;
      if (!isObj(t)) c.add(at(p, "test"), `expected {"path": "tests/….test.ts", "name": "the test's name"} (got: ${show(t)})`);
      else {
        const tp = at(p, "test");
        c.keys(t, tp, ["path", "name"]);
        c.text(t, "path", tp, true);
        c.text(t, "name", tp, true);
        c.max(t, "name", tp, PROOF_TITLE_MAX, "the test's name as the runner prints it");
      }
      run(c, o, "base", p);
      run(c, o, "head", p);
    }
    if (kind === "command") {
      c.text(o, "command", p, true);
      c.max(o, "command", p, PROOF_OUTPUT_MAX, "a script in the branch is easier to rerun");
      c.text(o, "output", p, false);
      c.max(o, "output", p, PROOF_OUTPUT_MAX, EXCERPT);
    }
  }
}

// The project checks the owner ran: a name, the result, and what the line shows ("604 tests").
function validateChecks(c: Check, input: Obj) {
  const checks = c.list(input, "checks", "");
  c.count(input, "checks", PROJECT_CHECKS_MAX, "group the small ones");
  c.unique(checks, "name", "check");
  for (const [o, p] of checks) {
    c.keys(o, p, ["name", "command", "result", "summary", "output"]);
    c.text(o, "name", p, true);
    c.max(o, "name", p, PROOF_TITLE_MAX, ONE_LINE);
    c.text(o, "command", p, false);
    c.max(o, "command", p, PROOF_TITLE_MAX, ONE_LINE);
    c.oneOf(o, "result", p, RUN_RESULTS, true);
    c.text(o, "summary", p, false);
    c.max(o, "summary", p, PROOF_TITLE_MAX, ONE_LINE);
    c.text(o, "output", p, false);
    c.max(o, "output", p, PROOF_OUTPUT_MAX, EXCERPT);
  }
}

// A decision's options are short distinct answers, and the owner's choice, when given, is one of them.
function decisionChoices(c: Check, a: Obj, p: string) {
  c.strings(a, "options", p);
  c.text(a, "choice", p, false);
  const options = a.options;
  if (Array.isArray(options)) {
    if (options.length < 2) c.add(at(p, "options"), `expected at least 2 options (got ${options.length}): leave options out for an open question`);
    const seen = new Set<string>();
    options.forEach((x, i) => {
      if (typeof x !== "string") return;
      const k = x.trim();
      if (k.length > OPTION_MAX) c.add(`${at(p, "options")}[${i}]`, `expected at most ${OPTION_MAX} characters (got ${k.length}): explain the options in text`);
      if (seen.has(k)) c.add(`${at(p, "options")}[${i}]`, `duplicate option: ${x}`);
      seen.add(k);
    });
  }
  if (typeof a.choice === "string" && a.choice.trim() && Array.isArray(options) && options.every((x) => typeof x === "string")) {
    if (!options.some((x) => (x as string).trim() === (a.choice as string).trim())) {
      c.add(at(p, "choice"), `expected one of the options: ${options.map((x) => JSON.stringify(x)).join(", ")} (got: ${show(a.choice)})`);
    }
  }
  if (typeof a.choice === "string" && !a.choice.trim()) c.add(at(p, "choice"), "expected a non-empty string: leave choice out when you have no preference");
}

const OPTION_MAX = 120;

/** The one sentence of a component's overview card, the bullets of its expanded card, and a key file's note (ADR 0031). */
const COMPONENT_SUMMARY_MAX = 160;
const COMPONENT_CHANGES_MAX = 5;
const COMPONENT_CHANGE_MAX = 200;
const FILE_NOTE_MAX = 100;

// A component's files: glob patterns (follow-on edits), or key files, one path each with a note.
function componentFiles(c: Check, o: Obj, p: string) {
  const v = o.files;
  if (v === undefined) return;
  if (!Array.isArray(v)) return c.add(at(p, "files"), 'expected a list of patterns or { "path", "note" } objects');
  v.forEach((x, i) => {
    const fp = `${at(p, "files")}[${i}]`;
    if (typeof x === "string") {
      if (!x.trim()) c.add(fp, `expected a non-empty pattern (got: ${show(x)})`);
      return;
    }
    if (!isObj(x)) return c.add(fp, `expected a pattern or { "path", "note" } (got: ${show(x)})`);
    c.keys(x, fp, ["path", "note"]);
    c.text(x, "path", fp, true);
    c.text(x, "note", fp, true);
    if (typeof x.path === "string" && /[*?]/.test(x.path)) {
      c.add(at(fp, "path"), `a key file is one path, not a pattern (got: ${x.path}): put the pattern as a plain string`);
    }
  });
}

/**
 * Why a component is not short enough to scan (ADR 0031), if it is not: like the summary's rules, they hold for what
 * is published, not for stored data.
 */
function componentIssues(o: Record<string, unknown>, p: string): ManifestIssue[] {
  const out: ManifestIssue[] = [];
  const len = (v: unknown) => (typeof v === "string" ? v.trim().length : 0);
  if (len(o.summary) > COMPONENT_SUMMARY_MAX) {
    out.push({ path: at(p, "summary"), message: `expected at most ${COMPONENT_SUMMARY_MAX} characters (got ${len(o.summary)}): say what the component does in one sentence, and put the rest in changes` });
  }
  if (Array.isArray(o.changes)) {
    if (o.changes.length > COMPONENT_CHANGES_MAX) {
      out.push({ path: at(p, "changes"), message: `expected at most ${COMPONENT_CHANGES_MAX} bullets (got ${o.changes.length}): keep the main changes, the code tells the rest` });
    }
    o.changes.forEach((x, i) => {
      if (len(x) > COMPONENT_CHANGE_MAX) out.push({ path: `${at(p, "changes")}[${i}]`, message: `expected at most ${COMPONENT_CHANGE_MAX} characters (got ${len(x)}): one change per bullet` });
    });
  }
  if (Array.isArray(o.files)) {
    o.files.forEach((x, i) => {
      if (isObj(x) && len(x.note) > FILE_NOTE_MAX) {
        out.push({ path: `${at(p, "files")}[${i}].note`, message: `expected at most ${FILE_NOTE_MAX} characters (got ${len(x.note)}): say what changed in the file in one line` });
      }
    });
  }
  return out;
}

const MOVE = "put how it is built in the components' changes";
const PATH = /(?:^|[\s("'])((?:\.{1,2}\/)?[\w.-]+\/[\w./-]*\.[A-Za-z]\w{0,5})(?=$|[\s),.;:!?"'])/;
const LR_COMMAND = /(?:^|[\s("'])(lr\s+[a-z][\w-]*)/;
const SHA = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/;

/**
 * Why a summary is not for a human, if it is not (ADR 0024). The summary is the lead of the review, read before
 * the code: what changes for the user, in at most 2 sentences. Code, lr commands, file paths and how it is built
 * belong in the components.
 */
export function summaryIssues(summary: string): string[] {
  const s = summary.trim();
  const out: string[] = [];
  if (s.length > SUMMARY_MAX) {
    out.push(`expected at most ${SUMMARY_MAX} characters (got ${s.length}): say what changes for the user in ${SUMMARY_SENTENCES} sentences, and ${MOVE}`);
  }
  const sentences = countSentences(s);
  if (sentences > SUMMARY_SENTENCES) {
    out.push(`expected at most ${SUMMARY_SENTENCES} sentences (got ${sentences}): say what changes for the user, and ${MOVE}`);
  }
  const code = /```|`[^`\n]+`/.exec(s)?.[0];
  if (code) out.push(`no code in the summary (found ${code === "```" ? "a code block" : code}): say it in words, and ${MOVE}`);
  const command = LR_COMMAND.exec(s)?.[1];
  if (command) out.push(`no lr command in the summary (found ${command}): describe the effect for the user, and ${MOVE}`);
  const path = PATH.exec(s)?.[1];
  if (path) out.push(`no file path in the summary (found ${path}): say which screen or behaviour changes, and ${MOVE}`);
  const sha = SHA.exec(s)?.[0];
  if (sha) out.push(`no commit in the summary (found ${sha}): say what it changes for the user, and mention a commit inherited from another branch in the review's description or the publication's message`);
  return out;
}

// A list item at any depth: a nested item is one more thing said.
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/;

/**
 * The sentences of a summary. Each paragraph, list item and line counts as at least one, so that a list or lines with
 * no full stop do not slip past the limit. A line that is indented, or whose first letter or digit is not a
 * capital, continues the line before (a sentence wrapped by hand). A code block is left out: it has its own error.
 */
function countSentences(s: string): number {
  const units: string[] = [];
  let joinable = false;
  for (const raw of s.replace(/```[\s\S]*?(?:```|$)/g, "").split("\n")) {
    if (!raw.trim()) {
      joinable = false;
      continue;
    }
    const item = LIST_ITEM.test(raw);
    const line = raw.replace(LIST_ITEM, "").trim();
    const capital = /^\p{Lu}/u.test(/[\p{L}\p{N}]/u.exec(line)?.[0] ?? "");
    if (joinable && !item && (/^\s/.test(raw) || !capital)) units[units.length - 1] += " " + line;
    else units.push(line);
    joinable = true;
  }
  return units.reduce((n, u) => n + Math.max(1, splitSentences(u).length), 0);
}

export interface ValidationResult {
  manifest: Manifest | null;
  errors: ManifestIssue[];
}

const RETIRED_NOTE =
  'the "note" kind is retired: write facts about the review itself (other branches, inherited commits, machine load) ' +
  'in the "message" of your next publication (lr publish --key), or in the "description" when creating the review';

export function validateManifest(raw: unknown, env: ValidateEnv = {}): ValidationResult {
  const c = new Check();
  if (!isObj(raw)) {
    c.add("", "the manifest must be a JSON object");
    return { manifest: null, errors: c.errors };
  }
  const input = cleanInputPaths(raw);
  c.keys(input, "", ["version", "review", "summary", "details", "attention", "media", "proofs", "checks", "components", "diagrams", "symbols"]);
  if (input.version !== 1) c.add("version", `expected version: 1 (got: ${show(input.version)})`);
  c.oneOf(input, "review", "", REVIEW_TYPES, env.requireReview !== false);
  if (input.review === "architecture" && input.symbols !== undefined) {
    c.add("symbols", "not allowed in an architecture review: publish the symbols with the code review (review: \"code\")");
  }
  c.text(input, "summary", "", false);
  // `details` is retired: a stored manifest may still carry it (ADR 0011), a new one says how it is built in its components.
  if (input.details !== undefined) {
    if (env.summaryRules !== false) c.add("details", "details is retired: put how it is built in the components' changes, and leave details out");
    else c.text(input, "details", "", false);
  }
  if (env.summaryRules !== false && typeof input.summary === "string") for (const message of summaryIssues(input.summary)) c.add("summary", message);

  for (const [a, p] of c.list(input, "attention", "")) {
    // An owner's note asked nothing of anyone: what it said goes in the publication message (ADR 0023).
    if (a.kind === "note" && !env.retiredKinds) c.add(at(p, "kind"), RETIRED_NOTE);
    else if (a.kind !== "note") c.oneOf(a, "kind", p, ATTENTION_KINDS, false);
    const kind: AttentionKind | null =
      a.kind === "note" ? (env.retiredKinds ? "note" : null) : (ATTENTION_KINDS as unknown[]).includes(a.kind) ? (a.kind as AttentionKind) : a.kind === undefined ? "risk" : null;
    c.keys(a, p, ["kind", "level", "text", "refs", "options", "choice"]);
    if (kind === "note" && a.level !== undefined) c.add(at(p, "level"), 'a note has no level: it asks nothing of the reviewers (use "kind": "risk" for something to check)');
    if (kind && kind !== "decision") {
      for (const k of ["options", "choice"]) if (a[k] !== undefined) c.add(at(p, k), `only a decision has ${k} (add "kind": "decision")`);
    }
    if (kind !== "note") c.oneOf(a, "level", p, ATTENTION_LEVELS, kind === "risk");
    c.text(a, "text", p, true);
    c.strings(a, "refs", p);
    if (kind === "decision") decisionChoices(c, a, p);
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

  validateProofs(c, input, media.map(([m]) => m.id).filter((x): x is string => typeof x === "string"));
  validateChecks(c, input);

  const components = c.list(input, "components", "");
  c.unique(components, "id", "id");
  for (const [o, p] of components) {
    c.keys(o, p, ["id", "name", "status", "description", "summary", "changes", "files", "dependsOn", "supporting"]);
    c.id(o, "id", p);
    c.text(o, "name", p, true);
    c.oneOf(o, "status", p, CHANGE_STATUSES, true);
    c.text(o, "description", p, false);
    c.text(o, "summary", p, false);
    c.strings(o, "changes", p);
    componentFiles(c, o, p);
    c.strings(o, "dependsOn", p);
    if (o.supporting !== undefined && typeof o.supporting !== "boolean") c.add(at(p, "supporting"), `expected true or false (got: ${show(o.supporting)})`);
    if (env.summaryRules !== false) for (const e of componentIssues(o, p)) c.add(e.path, e.message);
  }
  const componentIds = new Set(components.map(([o]) => o.id).filter((x): x is string => typeof x === "string"));

  validateDiagrams(c, input, componentIds);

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

/** The diagrams, their kinds and their evidence (ADR 0033). */
function validateDiagrams(c: Check, input: Obj, componentIds: Set<string>) {
  const proofIds = new Set(listOf(input.proofs).map((x) => x.id).filter((x): x is string => typeof x === "string"));
  const testKey = (t: Obj) => `${t.path}\u0000${t.name}`;
  const tests = new Set(listOf(input.symbols).flatMap((s) => listOf(s.tests)).map(testKey));
  const architecture = input.review === "architecture";

  const evidence = (o: Obj, p: string) => {
    if (architecture) {
      for (const k of ["proofs", "tests"]) {
        if (o[k] !== undefined) c.add(at(p, k), "not allowed in an architecture review: the evidence comes with the code review (review: \"code\")");
      }
      return;
    }
    c.strings(o, "proofs", p);
    if (Array.isArray(o.proofs)) {
      o.proofs.forEach((id, i) => {
        if (typeof id === "string" && id.trim() && !proofIds.has(id)) c.add(`${at(p, "proofs")}[${i}]`, `unknown proof: ${show(id)}`);
      });
    }
    for (const [t, tp] of c.list(o, "tests", p)) {
      c.keys(t, tp, ["path", "name"]);
      c.text(t, "path", tp, true);
      c.text(t, "name", tp, true);
      if (typeof t.path === "string" && typeof t.name === "string" && !tests.has(testKey(t))) {
        c.add(tp, `no symbol declares this test: ${t.path} "${t.name}" (declare it under the symbol it tests)`);
      }
    }
  };
  /** A field of one kind, refused on a diagram of another kind. */
  const only = (o: Obj, keys: string[], p: string, kind: DiagramKind, own: DiagramKind) => {
    if (kind === own) return false;
    for (const k of keys) if (o[k] !== undefined) c.add(at(p, k), `only a ${own} diagram has ${k} (add "kind": "${own}")`);
    return true;
  };
  const flag = (o: Obj, key: string, p: string) => {
    if (o[key] !== undefined && typeof o[key] !== "boolean") c.add(at(p, key), `expected true or false (got: ${show(o[key])})`);
  };

  const diagrams = c.list(input, "diagrams", "");
  c.unique(diagrams, "id", "id");
  for (const [d, p] of diagrams) {
    c.keys(d, p, ["id", "title", "description", "kind", "nodes", "edges"]);
    c.id(d, "id", p);
    c.text(d, "title", p, true);
    c.text(d, "description", p, false);
    c.oneOf(d, "kind", p, DIAGRAM_KINDS, false);
    // An unknown kind is already refused: its parts are checked as a data diagram, which takes none of the kind fields.
    const kind: DiagramKind = (DIAGRAM_KINDS as unknown[]).includes(d.kind) ? (d.kind as DiagramKind) : "data";
    const nodes = c.list(d, "nodes", p, true);
    c.unique(nodes, "id", "node id");
    for (const [n, np] of nodes) {
      c.keys(n, np, ["id", "label", "status", "component", "note", "type", "initial", "final", "proofs", "tests"]);
      c.id(n, "id", np);
      c.text(n, "label", np, false);
      c.oneOf(n, "status", np, DIAGRAM_STATUSES, true);
      c.text(n, "note", np, false);
      if (n.component !== undefined && !componentIds.has(n.component as string)) {
        c.add(at(np, "component"), `unknown component: ${show(n.component)}`);
      }
      if (!only(n, ["type"], np, kind, "flow")) c.oneOf(n, "type", np, FLOW_NODE_TYPES, false);
      if (!only(n, ["initial", "final"], np, kind, "states")) for (const k of ["initial", "final"]) flag(n, k, np);
      evidence(n, np);
    }
    const nodeIds = new Set(nodes.map(([n]) => n.id));
    for (const [e, ep] of c.list(d, "edges", p)) {
      c.keys(e, ep, ["from", "to", "label", "status", "type", "proofs", "tests"]);
      for (const end of ["from", "to"] as const) {
        if (!nodeIds.has(e[end])) c.add(at(ep, end), `unknown node in this diagram: ${show(e[end])}`);
      }
      if (!only(e, ["type"], ep, kind, "flow")) c.oneOf(e, "type", ep, FLOW_EDGE_TYPES, false);
      // A branch says its condition and a transition its event: without the label the arrow says nothing.
      const labelRequired = (kind === "flow" && e.type === "branch") || kind === "states";
      if (labelRequired && (typeof e.label !== "string" || !e.label.trim())) {
        c.add(at(ep, "label"), kind === "states" ? "a transition needs a label: the event that moves to the next state" : 'a branch needs a label: its condition ("if invalid")');
      } else c.text(e, "label", ep, false);
      c.oneOf(e, "status", ep, DIAGRAM_STATUSES, false);
      evidence(e, ep);
    }
  }
}

const listOf = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);

function normalize(input: Manifest): Manifest {
  const m = structuredClone(input);
  for (const a of m.attention ?? []) {
    if (a.options) a.options = a.options.map((x) => x.trim());
    if (a.choice !== undefined) a.choice = a.choice.trim();
  }
  for (const d of m.diagrams ?? []) for (const e of d.edges ?? []) e.status ??= "unchanged";
  for (const s of m.symbols ?? []) {
    s.endLine ??= s.line;
    s.tests ??= [];
    for (const t of s.tests) t.endLine ??= t.line;
  }
  return m;
}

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
  if (Array.isArray(out.proofs)) for (const p of out.proofs) if (isObj(p)) fix(p.test);
  for (const d of listOf(out.diagrams)) {
    for (const part of [...listOf(d.nodes), ...listOf(d.edges)]) if (Array.isArray(part.tests)) part.tests.forEach(fix);
  }
  if (Array.isArray(out.components)) {
    for (const c of out.components) if (isObj(c) && Array.isArray(c.files)) c.files.forEach(fix);
  }
  if (Array.isArray(out.attention)) {
    for (const a of out.attention) if (isObj(a) && Array.isArray(a.refs)) a.refs = a.refs.map((r) => (typeof r === "string" ? cleanPath(r) : r));
  }
  return out;
}

function cleanPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

export const reviewTypeOf = (m: Manifest | null | undefined): ReviewType => m?.review ?? "code";

export const formatIssues = (errors: ManifestIssue[]) => errors.map((e) => `  - ${e.path || "(root)"}: ${e.message}`).join("\n");

const globCache = new Map<string, RegExp>();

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

/** The path or pattern of one of a component's files. */
export const filePattern = (f: ComponentFile) => (typeof f === "string" ? f : f.path);

/** A component's key files (the ones with a note), by path, in the manifest's order. */
export function keyFiles(c: Pick<ManifestComponent, "files">): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of c.files ?? []) if (typeof f !== "string" && !out.has(f.path)) out.set(f.path, f.note);
  return out;
}

/** The one sentence of a component's card: its summary, or the description of a manifest written before summaries. */
export const componentSentence = (c: Pick<ManifestComponent, "summary" | "description">): string => (c.summary?.trim() || c.description?.trim() || "");

export function componentOf(components: ManifestComponent[] | undefined, path: string): string | null {
  for (const c of components ?? []) if ((c.files ?? []).some((f) => matchGlob(filePattern(f), path))) return c.id;
  return null;
}

export function componentsTouched(components: ManifestComponent[] | undefined, paths: string[]): string[] {
  const hit = new Set(paths.map((p) => componentOf(components, p)).filter((x): x is string => !!x));
  return (components ?? []).map((c) => c.id).filter((id) => hit.has(id));
}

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
    case "proof":
    case "component":
    case "diagram":
      return s(v.id) ? { type: v.type, id: s(v.id)! } : null;
    case "node":
      return s(v.diagram) && s(v.id) ? { type: "node", diagram: s(v.diagram)!, id: s(v.id)! } : null;
    default:
      return null;
  }
}

export const TARGET_SYNTAX = "@review (the whole review), @summary, @attention:<i>, @media:<id>, @proof:<id>, @component:<id>, @diagram:<id> or @node:<diagram>/<node>";

export function parseTarget(s: string): ThreadTarget | null {
  const m = /^@(review|summary|attention|media|proof|component|diagram|node)(?::(.+))?$/.exec(s.trim());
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
  if (t.type === "review") return { review: true };
  if (!m) return null;
  switch (t.type) {
    case "summary":
      return m.summary?.trim() ? { summary: m.summary } : null;
    case "attention": {
      const a = m.attention?.[t.index];
      // An old note is shown nowhere (ADR 0023): a thread on it lists with the threads on missing blocks, so it stays reachable.
      return a && kindOf(a) !== "note" && (t.text === undefined || a.text === t.text) ? a : null;
    }
    case "media":
      return m.media?.find((x) => x.id === t.id) ?? null;
    case "proof":
      return m.proofs?.find((x) => x.id === t.id) ?? null;
    case "component":
      return m.components?.find((x) => x.id === t.id) ?? null;
    case "diagram":
      return m.diagrams?.find((x) => x.id === t.id) ?? null;
    case "node": {
      const d = m.diagrams?.find((x) => x.id === t.diagram);
      const n = d?.nodes.find((x) => x.id === t.id);
      return d && n ? { diagram: d, node: n } : null;
    }
  }
}

export const targetExists = (m: Manifest | null | undefined, t: ThreadTarget) => resolveTarget(m, t) !== null;

export type TargetSection = "General" | "Overview" | "Architecture";
export const TARGET_SECTIONS: TargetSection[] = ["General", "Overview", "Architecture"];
export const targetSection = (t: ThreadTarget): TargetSection =>
  t.type === "review" ? "General" : t.type === "component" || t.type === "diagram" || t.type === "node" ? "Architecture" : "Overview";

export const ATTENTION_LABEL = { risk: "risky", unsure: "unsure", breaking: "breaking" } as const;

/** A point written before kinds existed is a risk. */
export const kindOf = (a: { kind?: AttentionKind }): AttentionKind => a.kind ?? "risk";

/** "risky", "decision", "decision, breaking" or "note": what a point is, in one label for text output. */
export function pointLabel(a: { kind?: AttentionKind; level?: AttentionLevel | null }): string {
  const kind = kindOf(a);
  if (kind === "note") return "note";
  if (kind === "decision") return a.level ? `decision, ${ATTENTION_LABEL[a.level]}` : "decision";
  return ATTENTION_LABEL[a.level ?? "risk"];
}
const clip = (s: string, n = 80) => {
  const line = s.split("\n")[0]!.trim();
  return line.length > n ? line.slice(0, n - 1) + "…" : line;
};

export function targetLabel(t: ThreadTarget, m: Manifest | null | undefined): string {
  const absent = " (missing from the current manifest)";
  switch (t.type) {
    case "review":
      return "Whole review";
    case "summary":
      return "Summary" + (targetExists(m, t) ? "" : absent);
    case "attention": {
      const a = resolveTarget(m, t) as ManifestAttention | null;
      if (a) return `Attention point ${t.index} (${pointLabel(a)}): ${clip(a.text)}`;
      return `Attention point ${t.index}${t.text !== undefined ? `: ${clip(t.text)}` : ""}${absent}`;
    }
    case "media": {
      const x = m?.media?.find((y) => y.id === t.id);
      return x ? `Media "${x.title}"` : `Media ${t.id}${absent}`;
    }
    case "proof": {
      const x = m?.proofs?.find((y) => y.id === t.id);
      return x ? `Proof "${x.title}"` : `Proof ${t.id}${absent}`;
    }
    case "component": {
      const x = m?.components?.find((y) => y.id === t.id);
      return x ? `Component "${x.name}"` : `Component ${t.id}${absent}`;
    }
    case "diagram": {
      const x = m?.diagrams?.find((y) => y.id === t.id);
      return x ? `Diagram "${x.title}"` : `Diagram ${t.id}${absent}`;
    }
    case "node": {
      const d = m?.diagrams?.find((y) => y.id === t.diagram);
      const n = d?.nodes.find((y) => y.id === t.id);
      return d && n ? `Diagram "${d.title}", node "${n.label ?? n.id}"` : `Node ${t.diagram}/${t.id}${absent}`;
    }
  }
}

/** Where a line of the manifest's revision is at the current head, through the diff between them. */
function placer(changes: Map<string, FileDiff>) {
  return (path: string, line: number, endLine: number): LinePosition => {
    const change = changes.get(path);
    if (!change) return { path, start: line, end: endLine, outdated: false };
    const r = mapRange(change.hunks, line, endLine);
    return { path: change.status === "deleted" ? path : change.path, start: r.start, end: r.end, outdated: r.outdated };
  };
}

/** A ref that cites one line of a file: "path:42". */
export const LINE_REF = /^(.+):(\d+)$/;

/**
 * The "path:42" refs of the attention points, by ref, at their place in the current head: like the symbols, they
 * follow the code when commits came after the manifest (ADR 0031).
 */
export function mapLineRefs(m: Manifest, changes: Map<string, FileDiff>): Record<string, LinePosition> {
  const place = placer(changes);
  const out: Record<string, LinePosition> = {};
  for (const a of m.attention ?? []) {
    for (const ref of a.refs ?? []) {
      const x = LINE_REF.exec(ref);
      if (!x || out[ref]) continue;
      const line = Number(x[2]);
      if (line >= 1) out[ref] = place(x[1]!, line, line);
    }
  }
  return out;
}

export function mapSymbols(m: Manifest, changes: Map<string, FileDiff>): SymbolPosition[] {
  const place = placer(changes);
  return (m.symbols ?? []).map((s) => ({
    ...place(s.path, s.line, s.endLine),
    tests: s.tests.map((t) => place(t.path, t.line, t.endLine)),
  }));
}
