// The manifest: everything the owner of a branch gives besides the code, to judge the work done.
// Checked and normalised here (every field present, ids filled in); pure, shared with the web UI.

import type {
  AcceptanceCriterion,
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
  ManifestDecision,
  ManifestDiagram,
  ManifestEvidence,
  ManifestFile,
  ManifestIntent,
  ManifestInvariant,
  ManifestMedia,
  ManifestResponse,
} from "./model.ts";
import { ACCEPTANCE_POINT, FINDING_ID } from "./model.ts";

export const OUTPUT_MAX = 4000;
export const TEXT_MAX = 4000;
/** What the page shows at a glance stays short: a title in a few words, a text in a sentence or two. */
export const TITLE_MAX = 80;
export const SHORT_MAX = 300;
/** The sentences the user reads first: an acceptance criterion, an invariant, a decision. */
export const SENTENCE_MAX = 100;
export const LINE_MAX = 160;
/** The request, as it was made: a few sentences; a longer one links to where it was made. */
export const REQUEST_MAX = 400;
/** What helps to judge the change but cannot be checked in the branch: a short paragraph. */
export const CONTEXT_MAX = 1000;
/** Where the requester agreed to a decision: a link, or their words. */
export const AGREED_MAX = 600;
/** An evidence item's steps: enough to run it without guessing. */
export const HOW_MAX = 600;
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
  plain(o: Obj, key: string, path: string, opts: { required?: boolean; max: number; sentence?: boolean; files?: boolean }): string {
    const v = this.str(o, key, path, opts);
    const unclear = unclearIn(v, !!opts.sentence, opts.files ?? true);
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
  /** True only for true; with a path, a value that is neither true nor false is refused. */
  bool(o: Obj, key: string, path?: string): boolean {
    if (path !== undefined && o[key] !== undefined && typeof o[key] !== "boolean") this.fail(`${path}.${key}`, "must be true or false");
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
  if (/\b\d+\.a\d+\.\d+\b/.test(t) || /\bP\d+\b/.test(t) || /\b(decision|coverage|acceptance_criterion|invariant|evidence|media|diagram|file):[\w.-]+/.test(t))
    return "names a finding, a part or an item by its id: say what it is";
  if (files && /\b[\w.-]+\/[\w./-]*\.[a-z]{1,5}\b|\b[a-z][\w-]*\.(ts|tsx|js|jsx|mjs|json|md|css|html|py|go|rs|java|rb|php|sql|yml|yaml)\b/.test(t))
    return "names a file: say what the reader sees, and list the files in files";
  if (sentence && /:\s/.test(t)) return "is a heading followed by a list: write one sentence that says what the reader sees";
  return "";
}

const STATUS: ChangeStatus[] = ["added", "modified", "removed", "unchanged"];
const DIAGRAM_KINDS: DiagramKind[] = ["data", "flow", "states"];
const FLOW_NODES: FlowNodeType[] = ["step", "decision", "external", "human"];
const FLOW_EDGES: FlowEdgeType[] = ["next", "branch", "back"];

/** Checks a manifest written by hand or by an agent; returns it normalised, or the list of what is wrong. */
export function validateManifest(raw: unknown): { manifest: Manifest | null; issues: ManifestIssue[] } {
  const r = new Reader();
  if (!isObj(raw)) return { manifest: null, issues: [{ path: "(root)", message: "must be a JSON object" }] };
  if (raw.version !== undefined && raw.version !== 1) r.fail("version", "must be 1");
  const known = new Set(["version", "intent", "acceptance_criteria", "invariants", "decisions", "evidence", "media", "diagrams", "files", "responses", "declined", "accepted", "language"]);
  for (const k of Object.keys(raw)) if (!known.has(k)) r.fail(k, `unknown field (known: ${[...known].join(", ")})`);

  const media: ManifestMedia[] = r.list(raw, "media").map((o, i) => {
    const path = `media[${i}]`;
    const before = r.str(o, "before", path) || null;
    const after = r.str(o, "after", path) || null;
    if (!before && !after) r.fail(path, "needs before and/or after");
    for (const [k, v] of [["before", before], ["after", after]] as const)
      if (v && !MEDIA_EXT.includes(extOf(v))) r.fail(`${path}.${k}`, `must be one of: ${MEDIA_EXT.join(", ")}`);
    return { id: r.id(o, path, "m", i), title: r.str(o, "title", path, { max: TITLE_MAX }), caption: r.str(o, "caption", path, { max: SHORT_MAX }), before, after };
  });
  let intent: ManifestIntent = { request: "", link: null, media: null, why: "", context: "" };
  const intentFields = Object.keys(intent);
  if (isObj(raw.intent)) {
    const o = raw.intent;
    for (const k of Object.keys(o)) if (!intentFields.includes(k)) r.fail(`intent.${k}`, `unknown field (known: ${intentFields.join(", ")})`);
    const im = r.str(o, "media", "intent") || null;
    if (im && !media.some((x) => x.id === im)) r.fail("intent.media", `no media has the id "${im}"`);
    intent = {
      // Quoted as it was asked, like agreed: not checked for plain English.
      request: r.str(o, "request", "intent", { required: true, max: REQUEST_MAX }),
      link: r.str(o, "link", "intent", { max: 500 }) || null,
      media: im,
      why: r.plain(o, "why", "intent", { required: true, max: SHORT_MAX }),
      context: r.str(o, "context", "intent", { max: CONTEXT_MAX }),
    };
  } else if (raw.intent !== undefined && raw.intent !== null) r.fail("intent", `must be { ${intentFields.join(", ")} }`);
  else r.fail("intent", "is required: { request, why }, the request the change answers, as it was made, and the problem it solves");

  const acceptanceCriteria: AcceptanceCriterion[] = r.list(raw, "acceptance_criteria").map((o, i) => {
    const path = `acceptance_criteria[${i}]`;
    return { id: r.id(o, path, "c", i), what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }) };
  });
  if (!acceptanceCriteria.length && !r.issues.some((i) => i.path === "acceptance_criteria"))
    r.fail("acceptance_criteria", "needs at least one acceptance criterion: one checkable thing the user sees or can do once the change is done");

  // Stated even when empty, like the decisions: the owner says what must keep working.
  if (raw.invariants === undefined || raw.invariants === null) r.fail("invariants", "is required: each behaviour the change must not break, or an empty list when there is none");
  const invariants: ManifestInvariant[] = r.list(raw, "invariants").map((o, i) => {
    const path = `invariants[${i}]`;
    return {
      id: r.id(o, path, "i", i),
      what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      why: r.plain(o, "why", path, { max: LINE_MAX }) || null,
    };
  });
  invariants.forEach((x, i) => {
    if (acceptanceCriteria.some((c) => c.id === x.id)) r.fail(`invariants[${i}].id`, `"${x.id}" is also an acceptance criterion's id: evidence names them in proves`);
  });

  // Stated even when empty: the owner says the change does what was asked as asked, or how not.
  if (raw.decisions === undefined || raw.decisions === null) r.fail("decisions", "is required: each choice that shaped the change, with why, or an empty list when there is none");
  const decisions: ManifestDecision[] = r.list(raw, "decisions").map((o, i) => {
    const path = `decisions[${i}]`;
    return {
      id: r.id(o, path, "d", i),
      what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      why: r.plain(o, "why", path, { required: true, max: LINE_MAX }),
      // The requester's words or a link, quoted as they are: not checked for plain English.
      agreed: r.str(o, "agreed", path, { max: AGREED_MAX }) || null,
      departs: r.bool(o, "departs", path),
    };
  });

  // What proves it works: Acceptance runs each item, the owner gives no output.
  const provable = new Set([...acceptanceCriteria, ...invariants].map((x) => x.id));
  const evidence: ManifestEvidence[] = r.list(raw, "evidence").map((o, i) => {
    const path = `evidence[${i}]`;
    for (const k of ["output", "result", "media"]) if (o[k] !== undefined) r.fail(`${path}.${k}`, "is not the owner's to give: Acceptance runs the evidence and records what it shows");
    const proves = [...new Set(r.strings(o, "proves", path))];
    if (!proves.length && !r.issues.some((x) => x.path === `${path}.proves`)) r.fail(`${path}.proves`, "is required: the ids of the acceptance criteria and invariants it proves");
    for (const id of proves) if (!provable.has(id)) r.fail(`${path}.proves`, `no acceptance criterion or invariant has the id "${id}"`);
    return {
      id: r.id(o, path, "e", i),
      proves,
      how: r.str(o, "how", path, { required: true, max: HOW_MAX }),
      expect: r.plain(o, "expect", path, { required: true, max: LINE_MAX, files: false }),
      files: r.strings(o, "files", path),
    };
  });
  const proven = new Set(evidence.flatMap((x) => x.proves));
  acceptanceCriteria.forEach((c, i) => {
    if (!proven.has(c.id)) r.fail(`acceptance_criteria[${i}]`, `"${c.id}" is proved by no evidence: add evidence whose proves names it`);
  });
  invariants.forEach((x, i) => {
    if (!proven.has(x.id)) r.fail(`invariants[${i}]`, `"${x.id}" is proved by no evidence: add evidence whose proves names it, an existing test will do`);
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
    if (!ids.length || ids.some((id) => typeof id !== "string" || !(FINDING_ID.test(id) || ACCEPTANCE_POINT.test(id))))
      r.fail(`${path}.finding`, "must be a finding id, such as 4.a2.3, an Acceptance item, such as coverage:intent, or a list of them");
    const status = r.oneOf(o, "status", path, ["fixed", "other_fix", "disputed"] as const, null);
    if (!status) r.fail(`${path}.status`, "is required: fixed, other_fix or disputed");
    const text = r.str(o, "text", path, { required: true });
    return ids.filter((id): id is string => typeof id === "string").map((finding) => {
      if (answered.has(finding)) r.fail(`${path}.finding`, `"${finding}" is answered twice`);
      answered.add(finding);
      return { finding, status: status ?? "fixed", text };
    });
  });
  const contests = (key: "declined" | "accepted") => {
    const list = r.strings(raw, key, "");
    for (const c of list) if (!/^C\d+$/.test(c)) r.fail(key, `"${c}" is not a contestation number, such as C2`);
    if (new Set(list).size !== list.length) r.fail(key, "lists a contestation twice");
    return list;
  };
  const declined = contests("declined");
  const accepted = contests("accepted");
  for (const c of declined.filter((x) => accepted.includes(x))) r.fail("accepted", `${c} is both declined and accepted`);

  const language = r.str(raw, "language", "", { max: 40 }) || "English";
  const manifest: Manifest = { version: 1, intent, acceptance_criteria: acceptanceCriteria, invariants, decisions, evidence, media, diagrams, files, responses, declined, accepted, language };
  for (const i of r.issues) i.path = i.path.replace(/^\./, "");
  return { manifest: r.issues.length ? null : manifest, issues: r.issues };
}

export const itemKind = (item: string) => item.split(":")[0] as ContextKind;

/** Which of an agent's criteria judge this item: those whose file lists its kind (judges: decision, file…). */
export function judgingCriteria(item: string, criteria: CriterionId[], defs: Criterion[]): CriterionId[] {
  const kind = itemKind(item);
  return criteria.filter((c) => defs.find((d) => d.id === c)?.judges.includes(kind));
}

export const formatIssues = (issues: ManifestIssue[]) => issues.map((i) => `  - ${i.path || "(root)"}: ${i.message}`).join("\n");

/** What Acceptance scores: each decision, whether the criteria cover the intent, each criterion, invariant and evidence item. */
export const acceptanceItems = (m: Manifest) => [
  ...m.decisions.map((d) => ({ item: `decision:${d.id}`, title: d.what })),
  { item: "coverage:intent", title: "The acceptance criteria cover the intent" },
  ...m.acceptance_criteria.map((c) => ({ item: `acceptance_criterion:${c.id}`, title: c.what })),
  ...m.invariants.map((x) => ({ item: `invariant:${x.id}`, title: x.what })),
  ...m.evidence.map((x) => ({ item: `evidence:${x.id}`, title: x.expect })),
];

/** Every item an agent can score, as `<kind>:<id>` with its title; with `by`, those an agent on these criteria judges. */
export function contextItems(m: Manifest, by?: { criteria: CriterionId[]; defs: Criterion[] }): { item: string; title: string }[] {
  const all = [
    ...acceptanceItems(m),
    ...m.diagrams.map((d) => ({ item: `diagram:${d.id}`, title: d.title })),
    ...m.files.map((f) => ({ item: `file:${f.id}`, title: f.title })),
  ];
  return by ? all.filter((x) => judgingCriteria(x.item, by.criteria, by.defs).length) : all;
}


/** The local files a manifest points at (media and documents), to copy in with it. */
export function manifestPaths(m: Manifest): string[] {
  return [...m.media.flatMap((x) => [x.before, x.after].filter((p): p is string => !!p)), ...m.files.map((f) => f.path), ...m.evidence.flatMap((x) => x.files)];
}

/** The manifest with each local path replaced (by the stored file's name). */
export function mapPaths(m: Manifest, to: (path: string) => string): Manifest {
  return {
    ...m,
    media: m.media.map((x) => ({ ...x, before: x.before && to(x.before), after: x.after && to(x.after) })),
    files: m.files.map((f) => ({ ...f, path: to(f.path) })),
    evidence: m.evidence.map((x) => ({ ...x, files: x.files.map(to) })),
  };
}

/** The request as one text: what the reviewers read as the intent. */
export const requestText = (i: ManifestIntent) => [i.request, i.link ? `(${i.link})` : ""].filter(Boolean).join(" ");
