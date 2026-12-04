// The manifest: everything the owner of a branch gives besides the code, to judge the work done.
// Checked and normalised here (every field present, ids filled in); pure, shared with the web UI.

import type {
  ChangeStatus,
  ContextKind,
  Criterion,
  CriterionId,
  DiagramEdge,
  DiagramKind,
  DiagramNode,
  FlowEdgeType,
  FlowNodeType,
  Manifest,
  ManifestChange,
  ManifestCheck,
  ManifestDiagram,
  ManifestFile,
  ManifestMedia,
  ManifestNote,
  ManifestProof,
  ManifestResponse,
  ManifestRisk,
  ManifestTask,
  ProofRun,
  RiskLevel,
} from "./model.ts";
import { FINDING_ID } from "./model.ts";

export const OUTPUT_MAX = 4000;
export const TEXT_MAX = 4000;
/** What the page shows at a glance stays short: a title in a few words, a text in a sentence or two. */
export const TITLE_MAX = 80;
export const SHORT_MAX = 300;
/** The sentences the user reads first: a change, a proof, the task's goal and points. */
export const SENTENCE_MAX = 100;
export const LINE_MAX = 160;
export const POINTS_MAX = 5;
export const LIST_MAX = 30;
export const MEDIA_EXT = ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm"];
export const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp"];

export const extOf = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";

export interface ManifestIssue {
  path: string;
  message: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

class Reader {
  issues: ManifestIssue[] = [];
  fail(path: string, message: string) {
    this.issues.push({ path, message });
  }
  str(o: Obj, key: string, path: string, opts: { required?: boolean; max?: number } = {}): string {
    const v = o[key];
    if (v === undefined || v === null || v === "") {
      if (opts.required) this.fail(`${path}.${key}`, "is required");
      return "";
    }
    if (typeof v !== "string") {
      this.fail(`${path}.${key}`, "must be a string");
      return "";
    }
    const max = opts.max ?? TEXT_MAX;
    if (v.length > max) this.fail(`${path}.${key}`, `is longer than ${max} characters${max <= SHORT_MAX ? ": the page is read at a glance, say it shorter" : ""}`);
    return v.trim();
  }
  /**
   * A sentence the user reads without the code: checked for what such a reader cannot follow.
   * `sentence`: one statement, not a heading followed by a list.
   */
  plain(o: Obj, key: string, path: string, opts: { required?: boolean; max: number; sentence?: boolean }): string {
    const v = this.str(o, key, path, opts);
    const unclear = unclearIn(v, !!opts.sentence);
    if (unclear) this.fail(`${path}.${key}`, `${unclear}. Write it for a user who has not seen the code`);
    return v;
  }
  oneOf<T extends string>(o: Obj, key: string, path: string, allowed: readonly T[], fallback: T | null): T | null {
    const v = o[key];
    if (v === undefined || v === null) {
      if (fallback === null && !allowed.length) return null;
      return fallback;
    }
    if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) {
      this.fail(`${path}.${key}`, `must be one of: ${allowed.join(", ")}`);
      return fallback;
    }
    return v as T;
  }
  bool(o: Obj, key: string): boolean {
    return o[key] === true;
  }
  list(o: Obj, key: string, path = key, max = LIST_MAX): Obj[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      this.fail(path, "must be a list");
      return [];
    }
    if (v.length > max) this.fail(path, `has more than ${max} items`);
    return v.slice(0, max).flatMap((x, i) => {
      if (isObj(x)) return [x];
      this.fail(`${path}[${i}]`, "must be an object");
      return [];
    });
  }
  strings(o: Obj, key: string, path: string): string[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
      this.fail(`${path}.${key}`, "must be a list of strings");
      return [];
    }
    return (v as string[]).map((x) => x.trim()).filter(Boolean);
  }
  /** The ids given so far, by list (each list has its own prefix). */
  private ids = new Map<string, Set<string>>();
  /** The item's id, or `<prefix><n>` when it has none; ids are unique within their list. */
  id(o: Obj, path: string, prefix: string, i: number): string {
    const seen = this.ids.get(prefix) ?? new Set<string>();
    this.ids.set(prefix, seen);
    const raw = o.id;
    let id = typeof raw === "string" && raw.trim() ? raw.trim() : `${prefix}${i + 1}`;
    if (raw !== undefined && (typeof raw !== "string" || !/^[\w.-]+$/.test(id))) this.fail(`${path}.id`, "must be letters, digits, '-', '_' or '.'");
    if (seen.has(id)) this.fail(`${path}.id`, `"${id}" is used twice`);
    seen.add(id);
    return id;
  }
}

/**
 * Why a sentence would lose a reader who has not seen the code, or "". Text in backticks (a
 * command, a field) is left alone. `files`: false where the reader sees the code beside it.
 */
export function unclearIn(text: string, sentence: boolean, files = true): string {
  const t = text.replace(/`[^`]*`/g, "x");
  if (/(^|\s)#\d+\b/.test(t)) return "names a number, such as #12, that the reader cannot open: say what it is";
  if (/\b\d+\.a\d+\.\d+\b/.test(t) || /\bP\d+\b/.test(t) || /\b(task|change|proof|check|risk|media|diagram|note|file):[\w.-]+/.test(t))
    return "names a finding, a part or an item by its id: say what it is";
  if (files && /\b[\w.-]+\/[\w./-]*\.[a-z]{1,5}\b|\b[a-z][\w-]*\.(ts|tsx|js|jsx|mjs|json|md|css|html|py|go|rs|java|rb|php|sql|yml|yaml)\b/.test(t))
    return "names a file: say what the reader sees, and list the files in files";
  if (sentence && /:\s/.test(t)) return "is a heading followed by a list: write one sentence that says what the reader sees";
  return "";
}

/** The first sentence of a text, as its title when it has none. */
export function firstSentence(text: string, max = 120): string {
  const s = /^(.+?[.!?])(\s|$)/.exec(text.trim())?.[1] ?? text.trim().split("\n")[0] ?? "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

const STATUS: ChangeStatus[] = ["added", "modified", "removed", "unchanged"];
const RISK_LEVELS: RiskLevel[] = ["risk", "unsure", "breaking"];
const DIAGRAM_KINDS: DiagramKind[] = ["data", "flow", "states"];
const FLOW_NODES: FlowNodeType[] = ["step", "decision", "external", "human"];
const FLOW_EDGES: FlowEdgeType[] = ["next", "branch", "back"];

function run(r: Reader, o: Obj, key: string, path: string): ProofRun | null {
  const v = o[key];
  if (v === undefined || v === null) return null;
  if (!isObj(v)) {
    r.fail(`${path}.${key}`, "must be an object");
    return null;
  }
  return { result: r.oneOf(v, "result", `${path}.${key}`, ["pass", "fail"], "pass")!, output: r.str(v, "output", `${path}.${key}`, { max: OUTPUT_MAX }) };
}

/** Checks a manifest written by hand or by an agent; returns it normalised, or the list of what is wrong. */
export function validateManifest(raw: unknown): { manifest: Manifest | null; issues: ManifestIssue[] } {
  const r = new Reader();
  if (!isObj(raw)) return { manifest: null, issues: [{ path: "(root)", message: "must be a JSON object" }] };
  if (raw.version !== undefined && raw.version !== 1) r.fail("version", "must be 1");
  const known = new Set(["version", "task", "verification", "components", "ticket", "changes", "proofs", "checks", "media", "diagrams", "notes", "files", "responses", "declined"]);
  for (const k of Object.keys(raw))
    if (k === "decisions") r.fail(k, "are part of changes now: give the change its why, options and choice");
    else if (k === "risks") r.fail(k, "are part of changes now: give the change that runs it a risk { level, text }");
    else if (!known.has(k)) r.fail(k, `unknown field (known: ${[...known].join(", ")})`);

  const changes: ManifestChange[] = r.list(raw, "changes").map((o, i) => {
    const path = `changes[${i}]`;
    const options = r.strings(o, "options", path);
    const choice = r.str(o, "choice", path, { max: TITLE_MAX }) || null;
    if (choice && options.length && !options.includes(choice)) r.fail(`${path}.choice`, "must be one of the options");
    for (const k of ["title", "text"]) if (o[k] !== undefined) r.fail(`${path}.${k}`, "is now: now (what the reader sees now, one sentence), before (what they saw before) and why (for a choice)");
    let risk: ManifestRisk | null = null;
    if (o.risk !== undefined && o.risk !== null)
      if (isObj(o.risk)) risk = { level: r.oneOf(o.risk, "level", `${path}.risk`, RISK_LEVELS, "risk")!, text: r.plain(o.risk, "text", `${path}.risk`, { required: true, max: LINE_MAX }) };
      else r.fail(`${path}.risk`, "must be { level, text }");
    return {
      id: r.id(o, path, "c", i),
      now: r.plain(o, "now", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      before: r.plain(o, "before", path, { max: LINE_MAX }),
      why: r.plain(o, "why", path, { max: LINE_MAX }),
      kind: r.oneOf(o, "kind", path, ["added", "changed", "removed"] as const, "changed")!,
      files: r.strings(o, "files", path),
      options,
      choice,
      risk,
    };
  });
  const media: ManifestMedia[] = r.list(raw, "media").map((o, i) => {
    const path = `media[${i}]`;
    const before = r.str(o, "before", path) || null;
    const after = r.str(o, "after", path) || null;
    if (!before && !after) r.fail(path, "needs before and/or after");
    for (const [k, v] of [["before", before], ["after", after]] as const)
      if (v && !MEDIA_EXT.includes(extOf(v))) r.fail(`${path}.${k}`, `must be one of: ${MEDIA_EXT.join(", ")}`);
    return { id: r.id(o, path, "m", i), title: r.str(o, "title", path, { max: TITLE_MAX }), caption: r.str(o, "caption", path, { max: SHORT_MAX }), before, after };
  });
  const proof = (o: Obj, path: string, id: string): ManifestProof => {
    if (o.title !== undefined) r.fail(`${path}.title`, "is now claim: what works, as the user would say it");
    const kind = r.oneOf(o, "kind", path, ["media", "test", "command"] as const, "command")!;
    const proves = r.strings(o, "proves", path);
    for (const c of proves) if (!changes.some((x) => x.id === c)) r.fail(`${path}.proves`, `no change has the id "${c}"`);
    const base = {
      id,
      claim: r.plain(o, "claim", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      look: r.plain(o, "look", path, { required: kind === "media", max: LINE_MAX }),
      proves,
    };
    if (kind === "media") {
      const m = r.str(o, "media", path, { required: true });
      if (m && !media.some((x) => x.id === m)) r.fail(`${path}.media`, `no media has the id "${m}"`);
      return { ...base, kind, media: m };
    }
    if (kind === "test") {
      const t = o.test;
      const test = isObj(t) ? { path: r.str(t, "path", `${path}.test`, { required: true }), name: r.str(t, "name", `${path}.test`, { required: true }) } : { path: "", name: "" };
      if (!isObj(t)) r.fail(`${path}.test`, "is required: { path, name }");
      return { ...base, kind, test, base: run(r, o, "base", path), head: run(r, o, "head", path) };
    }
    return { ...base, kind, command: r.str(o, "command", path, { required: true }), output: r.str(o, "output", path, { max: OUTPUT_MAX }) };
  };
  if (raw.verification !== undefined) r.fail("verification", "is now the proofs list: move it to proofs");
  if (raw.components !== undefined) r.fail("components", "components were removed: say what the design is in changes and diagrams");
  const proofs: ManifestProof[] = r.list(raw, "proofs").map((o, i) => proof(o, `proofs[${i}]`, r.id(o, `proofs[${i}]`, "p", i)));
  if (!proofs.length && !r.issues.some((i) => i.path === "proofs")) r.fail("proofs", PROOFS_REQUIRED);
  const names = new Set<string>();
  const checks: ManifestCheck[] = r.list(raw, "checks").map((o, i) => {
    const path = `checks[${i}]`;
    const name = r.str(o, "name", path, { required: true, max: 100 });
    if (names.has(name)) r.fail(`${path}.name`, `"${name}" is used twice`);
    names.add(name);
    return { name, command: r.str(o, "command", path), result: r.oneOf(o, "result", path, ["pass", "fail"], "pass")!, summary: r.str(o, "summary", path, { max: TITLE_MAX }), output: r.str(o, "output", path, { max: OUTPUT_MAX }) };
  });
  const diagrams: ManifestDiagram[] = r.list(raw, "diagrams").map((o, i) => {
    const path = `diagrams[${i}]`;
    const kind = r.oneOf(o, "kind", path, DIAGRAM_KINDS, "data")!;
    const ids = new Set<string>();
    const nodes: DiagramNode[] = r.list(o, "nodes", `${path}.nodes`).map((n, j) => {
      const np = `${path}.nodes[${j}]`;
      const id = r.str(n, "id", np, { required: true, max: 100 });
      if (ids.has(id)) r.fail(`${np}.id`, `"${id}" is used twice`);
      ids.add(id);
      return {
        id,
        label: r.str(n, "label", np, { max: 120 }) || id,
        status: r.oneOf(n, "status", np, STATUS, "unchanged")!,
        note: r.str(n, "note", np, { max: 200 }),
        type: kind === "flow" ? r.oneOf(n, "type", np, FLOW_NODES, "step") : null,
        initial: kind === "states" && r.bool(n, "initial"),
        final: kind === "states" && r.bool(n, "final"),
      };
    });
    if (!nodes.length) r.fail(`${path}.nodes`, "needs at least one node");
    const edges: DiagramEdge[] = r.list(o, "edges", `${path}.edges`).map((e, j) => {
      const ep = `${path}.edges[${j}]`;
      const from = r.str(e, "from", ep, { required: true });
      const to = r.str(e, "to", ep, { required: true });
      for (const [k, v] of [["from", from], ["to", to]] as const) if (v && !ids.has(v)) r.fail(`${ep}.${k}`, `no node has the id "${v}"`);
      return { from, to, label: r.str(e, "label", ep, { max: 60 }), status: r.oneOf(e, "status", ep, STATUS, "unchanged")!, type: kind === "flow" ? r.oneOf(e, "type", ep, FLOW_EDGES, "next") : null };
    });
    return { id: r.id(o, path, "g", i), title: r.str(o, "title", path, { required: true, max: TITLE_MAX }), description: r.str(o, "description", path), kind, nodes, edges };
  });
  const notes: ManifestNote[] = r.list(raw, "notes").map((o, i) => {
    const path = `notes[${i}]`;
    const text = r.str(o, "text", path, { required: true });
    return { id: r.id(o, path, "n", i), title: r.str(o, "title", path, { max: TITLE_MAX }) || firstSentence(text, TITLE_MAX), text };
  });
  const files: ManifestFile[] = r.list(raw, "files").map((o, i) => {
    const path = `files[${i}]`;
    const p = r.str(o, "path", path, { required: true });
    return { id: r.id(o, path, "f", i), title: r.str(o, "title", path, { max: TITLE_MAX }) || p.split(/[\\/]/).pop() || p, caption: r.str(o, "caption", path, { max: SHORT_MAX }), path: p };
  });

  // As many responses as the previous round left points: no limit. One response may answer
  // several findings (the same problem found by several reviewers): it stands for one each.
  const answered = new Set<string>();
  const responses: ManifestResponse[] = r.list(raw, "responses", "responses", Infinity).flatMap((o, i) => {
    const path = `responses[${i}]`;
    const ids = Array.isArray(o.finding) ? o.finding : [o.finding];
    if (!ids.length || ids.some((id) => typeof id !== "string" || !FINDING_ID.test(id)))
      r.fail(`${path}.finding`, "must be a finding id, such as 4.a2.3, or a list of them");
    const status = r.oneOf(o, "status", path, ["fixed", "disputed"] as const, null);
    if (!status) r.fail(`${path}.status`, "is required: fixed or disputed");
    const text = r.str(o, "text", path, { required: true });
    return ids.filter((id): id is string => typeof id === "string").map((finding) => {
      if (answered.has(finding)) r.fail(`${path}.finding`, `"${finding}" is answered twice`);
      answered.add(finding);
      return { finding, status: status ?? "fixed", text };
    });
  });
  const declined = r.strings(raw, "declined", "");
  for (const c of declined) if (!/^C\d+$/.test(c)) r.fail("declined", `"${c}" is not a contestation number, such as C2`);
  if (new Set(declined).size !== declined.length) r.fail("declined", "lists a contestation twice");

  let task: ManifestTask | null = null;
  if (typeof raw.task === "string") r.fail("task", "is now { goal, points, media }: the goal in one sentence, a few short points, and a picture when one says it better");
  else if (isObj(raw.task)) {
    const points = r.strings(raw.task, "points", "task");
    if (points.length > POINTS_MAX) r.fail("task.points", `has more than ${POINTS_MAX} points: keep what the user must know`);
    points.forEach((p, i) => {
      if (p.length > SENTENCE_MAX + 20) r.fail(`task.points[${i}]`, `is longer than ${SENTENCE_MAX + 20} characters: the page is read at a glance, say it shorter`);
      const unclear = unclearIn(p, false);
      if (unclear) r.fail(`task.points[${i}]`, `${unclear}. Write it for a user who has not seen the code`);
    });
    const tm = r.str(raw.task, "media", "task") || null;
    if (tm && !media.some((x) => x.id === tm)) r.fail("task.media", `no media has the id "${tm}"`);
    task = { goal: r.plain(raw.task, "goal", "task", { required: true, max: LINE_MAX }), points, media: tm };
  } else if (raw.task !== undefined && raw.task !== null) r.fail("task", "must be { goal, points, media }");
  const ticket = r.str(raw, "ticket", "", { max: 500 }) || null;
  const manifest: Manifest = { version: 1, task, ticket, changes, proofs, checks, media, diagrams, notes, files, responses, declined };
  for (const i of r.issues) i.path = i.path.replace(/^\./, "");
  return { manifest: r.issues.length ? null : manifest, issues: r.issues };
}

export const PROOFS_REQUIRED =
  "needs at least one proof that shows at a glance that the change works (a before/after screenshot, a test red on the base and green on the branch, or a command and its output)";

export const itemKind = (item: string) => item.split(":")[0] as ContextKind;

/** Which of an agent's criteria judge this item: those whose file lists its kind (judges: proof, risk…). */
export function judgingCriteria(item: string, criteria: CriterionId[], defs: Criterion[]): CriterionId[] {
  const kind = itemKind(item);
  return criteria.filter((c) => defs.find((d) => d.id === c)?.judges.includes(kind));
}

export const formatIssues = (issues: ManifestIssue[]) => issues.map((i) => `  - ${i.path || "(root)"}: ${i.message}`).join("\n");

/** The task as items to score: each of its points (task:1…), or its goal when it has none. */
export const taskItems = (m: Manifest) =>
  !m.task ? [] : m.task.points.length ? m.task.points.map((p, i) => ({ item: `task:${i + 1}`, title: p })) : [{ item: "task:goal", title: m.task.goal }];

/** Every item an agent can score, as `<kind>:<id>` with its title; with `by`, those an agent on these criteria judges. */
export function contextItems(m: Manifest, by?: { criteria: CriterionId[]; defs: Criterion[] }): { item: string; title: string }[] {
  const all = [
    ...taskItems(m),
    ...m.proofs.map((p) => ({ item: `proof:${p.id}`, title: p.claim })),
    ...m.checks.map((c) => ({ item: `check:${c.name}`, title: c.name })),
    ...m.changes.map((c) => ({ item: `change:${c.id}`, title: c.now })),
    ...m.changes.flatMap((c) => (c.risk ? [{ item: `risk:${c.id}`, title: firstSentence(c.risk.text, TITLE_MAX) }] : [])),
    ...m.diagrams.map((d) => ({ item: `diagram:${d.id}`, title: d.title })),
    ...m.notes.map((n) => ({ item: `note:${n.id}`, title: n.title })),
    ...m.files.map((f) => ({ item: `file:${f.id}`, title: f.title })),
  ];
  return by ? all.filter((x) => judgingCriteria(x.item, by.criteria, by.defs).length) : all;
}


/** The local files a manifest points at (media and documents), to copy in with it. */
export function manifestPaths(m: Manifest): string[] {
  return [...m.media.flatMap((x) => [x.before, x.after].filter((p): p is string => !!p)), ...m.files.map((f) => f.path)];
}

/** The manifest with each local path replaced (by the stored file's name). */
export function mapPaths(m: Manifest, to: (path: string) => string): Manifest {
  return {
    ...m,
    media: m.media.map((x) => ({ ...x, before: x.before && to(x.before), after: x.after && to(x.after) })),
    files: m.files.map((f) => ({ ...f, path: to(f.path) })),
  };
}

/** The task as one text: what the reviewers read as the intent. */
export const taskText = (t: ManifestTask | null) => (t ? [t.goal, ...t.points.map((p) => `- ${p}`)].join("\n") : "");

type LegacyChange = Partial<ManifestChange> & { title?: string; text?: string };
type LegacyManifest = Omit<Manifest, "changes" | "task" | "proofs"> & {
  task?: string | ManifestTask | null;
  changes?: LegacyChange[];
  proofs?: (ManifestProof & { title?: string })[];
  decisions?: { id: string; title: string; text: string; options?: string[]; choice?: string | null }[];
  risks?: { id: string; title: string; text: string; level: ManifestRisk["level"] }[];
};

/**
 * A manifest as an evaluation stored it, in today's shape: older ones had a task as one text,
 * changes with a title and a text, decisions and risks apart, and proofs with a title.
 */
export function upgradeManifest(stored: Manifest | null | undefined): Manifest | null {
  if (!stored) return null;
  const { decisions = [], changes = [], risks = [], task, proofs = [], ...rest } = stored as LegacyManifest;
  const change = (c: LegacyChange, i: number): ManifestChange => ({
    id: c.id ?? `c${i + 1}`,
    now: c.now ?? c.title ?? "",
    before: c.before ?? "",
    why: c.why ?? c.text ?? "",
    kind: c.kind ?? "changed",
    files: c.files ?? [],
    options: c.options ?? [],
    choice: c.choice ?? null,
    risk: c.risk ?? null,
  });
  return {
    ...rest,
    task: typeof task === "string" ? (task ? { goal: task, points: [], media: null } : null) : (task ?? null),
    proofs: proofs.map((p) => ({ ...p, claim: p.claim ?? p.title ?? "", look: p.look ?? "", proves: p.proves ?? [] })),
    changes: [
      ...changes.map(change),
      ...decisions.map((d) => change({ id: d.id, title: d.title, text: d.text, options: d.options, choice: d.choice }, 0)),
      ...risks.map((x) => change({ id: x.id, title: x.title, risk: { level: x.level, text: x.text } }, 0)),
    ],
  };
}
