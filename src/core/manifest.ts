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
  ManifestCriterion,
  ManifestDecision,
  ManifestDiagram,
  ManifestEvidence,
  ManifestFile,
  ManifestIntent,
  ManifestInvariant,
  ManifestMedia,
  ManifestResponse,
  Location,
  ResponseStatus,
} from "./model.ts";
import { ACCEPTANCE_POINT, CONTEXT_KINDS, FINDING_ID } from "./model.ts";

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
  bool(o: Obj, key: string, path: string): boolean {
    if (o[key] !== undefined && typeof o[key] !== "boolean") this.fail(`${path}.${key}`, "must be true or false");
    return o[key] === true;
  }
  /** Refuses the fields an object may not have; `checked` are refused elsewhere, with their own reason. */
  known(o: Obj, path: string, fields: readonly string[], checked: readonly string[] = []): void {
    for (const k of Object.keys(o)) if (!fields.includes(k) && !checked.includes(k)) this.fail(`${path}.${k}`, `unknown field (known: ${fields.join(", ")})`);
  }
  /** A list the owner states even when it is empty. */
  requiredList(o: Obj, key: string, what: string): Obj[] {
    if (o[key] === undefined || o[key] === null) this.fail(key, `is required: ${what}`);
    return this.list(o, key);
  }
  list(o: Obj, key: string, path = key, max = LIST_MAX): Obj[] {
    const v = o[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      this.fail(path, "must be a list");
      return [];
    }
    if (v.length > max) this.fail(path, `has more than ${max} items`);
    const items = v.slice(0, max).flatMap((x, i) => {
      if (isObj(x)) return [x];
      this.fail(`${path}[${i}]`, "must be an object");
      return [];
    });
    this.written.set(path, writtenIds(items));
    return items;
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
  /** The ids the owner wrote in each list read, by its path: a default id takes none of them. */
  private written = new Map<string, Set<string>>();
  /**
   * The id of item `i` of `list` (read with `list`), or `<prefix><n>` when it has none. A default id
   * takes no id written anywhere in that list and none given so far.
   */
  id(o: Obj, list: string, i: number, prefix: string): string {
    const path = `${list}[${i}]`;
    const seen = this.ids.get(prefix) ?? new Set<string>();
    this.ids.set(prefix, seen);
    const written = this.written.get(list) ?? new Set<string>();
    const raw = o.id;
    let n = i + 1;
    while (written.has(`${prefix}${n}`) || seen.has(`${prefix}${n}`)) n++;
    let id = typeof raw === "string" && raw.trim() ? raw.trim() : `${prefix}${n}`;
    if (raw !== undefined && (typeof raw !== "string" || !/^[\w.-]+$/.test(id))) this.fail(`${path}.id`, "must be letters, digits, '-', '_' or '.'");
    if (seen.has(id)) this.fail(`${path}.id`, `"${id}" is used twice`);
    seen.add(id);
    return id;
  }
}

/** An item's id written in a sentence, as agents name them (`decision:order`). */
const ITEM_IN_TEXT = new RegExp(`\\b(${[...CONTEXT_KINDS, "media"].join("|")}):[\\w.-]+`);

/**
 * Why a sentence would lose a reader who has not seen the code, or "". Text in backticks (a
 * command, a field) is left alone. `files`: false where the reader sees the code beside it.
 */
export function unclearIn(text: string, sentence: boolean, files = true): string {
  const t = text.replace(/`[^`]*`/g, "x");
  if (/(^|\s)#\d+\b/.test(t)) return "names a number, such as #12, that the reader cannot open: say what it is";
  if (/\b\d+\.a\d+\.\d+\b/.test(t) || /\bP\d+\b/.test(t) || ITEM_IN_TEXT.test(t))
    return "names a finding, a part or an item by its id: say what it is";
  if (files && /\b[\w.-]+\/[\w./-]*\.[a-z]{1,5}\b|\b[a-z][\w-]*\.(ts|tsx|js|jsx|mjs|json|md|css|html|py|go|rs|java|rb|php|sql|yml|yaml)\b/.test(t))
    return "names a file: say what the reader sees, and list the files in files";
  if (sentence && /:\s/.test(t)) return "is a heading followed by a list: write one sentence that says what the reader sees";
  return "";
}

const LOCATION_FIELDS = ["path", "line_start", "line_end", "note"];

/**
 * The lines of the new head an owner's response points at: where the fix is, or the code that
 * backs a dispute. lr reads their code at the head when it prepares the round.
 */
function readResponseLocations(r: Reader, o: Obj, path: string, status: ResponseStatus): Location[] {
  return r.list(o, "locations", `${path}.locations`, Infinity).map((x, j) => {
    const at = `${path}.locations[${j}]`;
    r.known(x, at, LOCATION_FIELDS);
    const line = (key: string) => {
      const v = x[key];
      if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
      r.fail(`${at}.${key}`, "is required: a line number of the new head, from 1");
      return 1;
    };
    const [start, end] = [line("line_start"), line("line_end")];
    return {
      path: r.str(x, "path", at, { required: true, max: 500 }),
      lineStart: Math.min(start, end),
      lineEnd: Math.max(start, end),
      side: "head",
      role: status === "disputed" ? "context" : "change",
      note: r.str(x, "note", at, { required: true, max: LINE_MAX }),
    };
  });
}

const STATUS: ChangeStatus[] = ["added", "modified", "removed", "unchanged"];
const DIAGRAM_KINDS: DiagramKind[] = ["data", "flow", "states"];
const FLOW_NODES: FlowNodeType[] = ["step", "decision", "external", "human"];
const FLOW_EDGES: FlowEdgeType[] = ["next", "branch", "back"];

/** The ids the owner wrote in a list. */
function writtenIds(list: unknown): Set<string> {
  return new Set((Array.isArray(list) ? list : []).flatMap((o) => (isObj(o) && typeof o.id === "string" && o.id.trim() ? [o.id.trim()] : [])));
}

const INTENT_FIELDS = ["request", "link", "media", "why", "context"];

/** Why the change exists: the request as it was made, the problem it solves, and its context. */
function readIntent(r: Reader, raw: Obj, media: ManifestMedia[]): ManifestIntent {
  const o = raw.intent;
  if (!isObj(o)) {
    if (o === undefined || o === null) r.fail("intent", "is required: { request, why }, the request the change answers, as it was made, and the problem it solves");
    else r.fail("intent", `must be { ${INTENT_FIELDS.join(", ")} }`);
    return { request: "", link: null, media: null, why: "", context: "" };
  }
  r.known(o, "intent", INTENT_FIELDS);
  const im = r.str(o, "media", "intent") || null;
  if (im && !media.some((x) => x.id === im)) r.fail("intent.media", `no media has the id "${im}"`);
  return {
    // Quoted as it was asked, like agreed: not checked for plain English.
    request: r.str(o, "request", "intent", { required: true, max: REQUEST_MAX }),
    link: r.str(o, "link", "intent", { max: 500 }) || null,
    media: im,
    why: r.plain(o, "why", "intent", { required: true, max: SHORT_MAX }),
    context: r.str(o, "context", "intent", { max: CONTEXT_MAX }),
  };
}

/** Evidence names criteria and invariants in `proves`: the owner gives each one its id. */
function provableId(r: Reader, o: Obj, list: string, i: number, prefix: string): string {
  if (o.id === undefined || o.id === null || (typeof o.id === "string" && !o.id.trim())) r.fail(`${list}[${i}].id`, "is required: evidence names it in proves");
  return r.id(o, list, i, prefix);
}

function readCriteria(r: Reader, raw: Obj): ManifestCriterion[] {
  const criteria = r.list(raw, "acceptance_criteria").map((o, i) => {
    const path = `acceptance_criteria[${i}]`;
    r.known(o, path, ["id", "what"]);
    return { id: provableId(r, o, "acceptance_criteria", i, "c"), what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }) };
  });
  if (!criteria.length && !r.issues.some((i) => i.path === "acceptance_criteria"))
    r.fail("acceptance_criteria", "needs at least one acceptance criterion: one checkable thing the user sees or can do once the change is done");
  return criteria;
}

/** What must keep working. Its ids must differ from the criteria's, as evidence names both. */
function readInvariants(r: Reader, raw: Obj, criteria: ManifestCriterion[]): ManifestInvariant[] {
  const criterionIds = new Set(criteria.map((c) => c.id));
  const invariants = r.requiredList(raw, "invariants", "each behaviour the change must not break, or an empty list when there is none").map((o, i) => {
    const path = `invariants[${i}]`;
    r.known(o, path, ["id", "what", "why"]);
    return {
      id: provableId(r, o, "invariants", i, "i"),
      what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      why: r.plain(o, "why", path, { max: LINE_MAX }) || null,
    };
  });
  invariants.forEach((x, i) => {
    if (criterionIds.has(x.id)) r.fail(`invariants[${i}].id`, `"${x.id}" is also an acceptance criterion's id: evidence names them in proves`);
  });
  return invariants;
}

function readDecisions(r: Reader, raw: Obj): ManifestDecision[] {
  return r.requiredList(raw, "decisions", "each choice that shaped the change, with why, or an empty list when there is none").map((o, i) => {
    const path = `decisions[${i}]`;
    r.known(o, path, ["id", "what", "why", "agreed", "departs"]);
    return {
      id: r.id(o, "decisions", i, "d"),
      what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      why: r.plain(o, "why", path, { required: true, max: LINE_MAX }),
      // The requester's words or a link, quoted as they are: not checked for plain English.
      agreed: r.str(o, "agreed", path, { max: AGREED_MAX }) || null,
      departs: r.bool(o, "departs", path),
    };
  });
}

/** Acceptance records these from its runs: the owner gives none of them. */
const RUN_FIELDS = ["output", "result", "media"];

/** What proves it works; each acceptance criterion and invariant needs evidence that names it. */
function readEvidence(r: Reader, raw: Obj, criteria: ManifestCriterion[], invariants: ManifestInvariant[]): ManifestEvidence[] {
  const provable = new Set([...criteria, ...invariants].map((x) => x.id));
  const evidence = r.list(raw, "evidence").map((o, i) => {
    const path = `evidence[${i}]`;
    for (const k of RUN_FIELDS) if (o[k] !== undefined) r.fail(`${path}.${k}`, "is not the owner's to give: Acceptance runs the evidence and records what it shows");
    r.known(o, path, ["id", "proves", "how", "expect", "files"], RUN_FIELDS);
    const proves = [...new Set(r.strings(o, "proves", path))];
    if (!proves.length && !r.issues.some((x) => x.path === `${path}.proves`)) r.fail(`${path}.proves`, "is required: the ids of the acceptance criteria and invariants it proves");
    for (const id of proves) if (!provable.has(id)) r.fail(`${path}.proves`, `no acceptance criterion or invariant has the id "${id}"`);
    return {
      id: r.id(o, "evidence", i, "e"),
      proves,
      how: r.str(o, "how", path, { required: true, max: HOW_MAX }),
      expect: r.plain(o, "expect", path, { required: true, max: LINE_MAX, files: false }),
      files: r.strings(o, "files", path),
    };
  });
  const proven = new Set(evidence.flatMap((x) => x.proves));
  criteria.forEach((c, i) => {
    if (!proven.has(c.id)) r.fail(`acceptance_criteria[${i}]`, `"${c.id}" is proved by no evidence: add evidence whose proves names it`);
  });
  invariants.forEach((x, i) => {
    if (!proven.has(x.id)) r.fail(`invariants[${i}]`, `"${x.id}" is proved by no evidence: add evidence whose proves names it, an existing test will do`);
  });
  return evidence;
}

/** Checks a manifest written by hand or by an agent; returns it normalised, or the list of what is wrong. */
export function validateManifest(raw: unknown): { manifest: Manifest | null; issues: ManifestIssue[] } {
  const r = new Reader();
  if (!isObj(raw)) return { manifest: null, issues: [{ path: "(root)", message: "must be a JSON object" }] };
  if (raw.version !== undefined && raw.version !== 1) r.fail("version", "must be 1");
  r.known(raw, "", ["version", "intent", "acceptance_criteria", "invariants", "decisions", "evidence", "media", "diagrams", "files", "responses", "declined", "accepted", "language"]);

  const media: ManifestMedia[] = r.list(raw, "media").map((o, i) => {
    const path = `media[${i}]`;
    const before = r.str(o, "before", path) || null;
    const after = r.str(o, "after", path) || null;
    if (!before && !after) r.fail(path, "needs before and/or after");
    for (const [k, v] of [["before", before], ["after", after]] as const)
      if (v && !MEDIA_EXT.includes(extOf(v))) r.fail(`${path}.${k}`, `must be one of: ${MEDIA_EXT.join(", ")}`);
    return { id: r.id(o, "media", i, "m"), title: r.str(o, "title", path, { max: TITLE_MAX }), caption: r.str(o, "caption", path, { max: SHORT_MAX }), before, after };
  });
  const intent = readIntent(r, raw, media);
  const acceptanceCriteria = readCriteria(r, raw);
  const invariants = readInvariants(r, raw, acceptanceCriteria);
  const decisions = readDecisions(r, raw);
  const evidence = readEvidence(r, raw, acceptanceCriteria, invariants);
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
        initial: kind === "states" && r.bool(n, "initial", np),
        final: kind === "states" && r.bool(n, "final", np),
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
    return { id: r.id(o, "diagrams", i, "g"), title: r.str(o, "title", path, { required: true, max: TITLE_MAX }), description: r.str(o, "description", path), kind, nodes, edges };
  });
  const files: ManifestFile[] = r.list(raw, "files").map((o, i) => {
    const path = `files[${i}]`;
    const p = r.str(o, "path", path, { required: true });
    return { id: r.id(o, "files", i, "f"), title: r.str(o, "title", path, { max: TITLE_MAX }) || p.split(/[\\/]/).pop() || p, caption: r.str(o, "caption", path, { max: SHORT_MAX }), path: p };
  });

  // As many responses as the previous round left points: no limit. One response may answer
  // several findings (the same problem found by several reviewers): it stands for one each.
  const answered = new Set<string>();
  const responses: ManifestResponse[] = r.list(raw, "responses", "responses", Infinity).flatMap((o, i) => {
    const path = `responses[${i}]`;
    r.known(o, path, ["finding", "status", "text", "locations"]);
    const ids = Array.isArray(o.finding) ? o.finding : [o.finding];
    if (!ids.length || ids.some((id) => typeof id !== "string" || !(FINDING_ID.test(id) || ACCEPTANCE_POINT.test(id))))
      r.fail(`${path}.finding`, "must be a finding id, such as 4.a2.3, an Acceptance item, such as coverage:intent, or a list of them");
    const status = r.oneOf(o, "status", path, ["fixed", "other_fix", "disputed"] as const, null);
    if (!status) r.fail(`${path}.status`, "is required: fixed, other_fix or disputed");
    const text = r.str(o, "text", path, { required: true });
    const locations = readResponseLocations(r, o, path, status ?? "fixed");
    const ofCode = ids.some((id) => typeof id === "string" && FINDING_ID.test(id));
    if (ofCode && status !== "disputed" && !locations.length && !r.issues.some((x) => x.path.startsWith(`${path}.locations`)))
      r.fail(`${path}.locations`, "is required for a fix: the lines of the new head where the fix is");
    return ids.filter((id): id is string => typeof id === "string").map((finding) => {
      if (answered.has(finding)) r.fail(`${path}.finding`, `"${finding}" is answered twice`);
      answered.add(finding);
      return { finding, status: status ?? "fixed", text, locations };
    });
  });
  const contests = (key: "declined" | "accepted") => {
    const v = raw[key];
    if (v === undefined || v === null) return [];
    const list = Array.isArray(v) ? v : [v];
    const numbers = list.filter((x): x is number => Number.isInteger(x) && (x as number) > 0);
    if (numbers.length !== list.length) r.fail(key, "must be a list of point numbers, as the previous round's page numbers its points, such as [3, 7]");
    if (new Set(numbers).size !== numbers.length) r.fail(key, "lists a point twice");
    return numbers;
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

/** The acceptance criteria then the invariants, each with its item: what evidence proves. */
export const provables = (m: Manifest) => [
  ...m.acceptance_criteria.map((x) => ({ id: x.id, item: `acceptance_criterion:${x.id}`, what: x.what })),
  ...m.invariants.map((x) => ({ id: x.id, item: `invariant:${x.id}`, what: x.what })),
];

/** What an evidence item proves, in the owner's words: the text of each criterion and invariant it names. */
export const provedTexts = (m: Manifest, x: ManifestEvidence): string[] => x.proves.map((id) => provables(m).find((p) => p.id === id)?.what ?? id);

/** The evidence items that prove an acceptance criterion or an invariant. */
export const evidenceFor = (m: Manifest, id: string): ManifestEvidence[] => m.evidence.filter((x) => x.proves.includes(id));

/** What Acceptance scores: each decision, whether the criteria cover the intent, each criterion, invariant and evidence item. */
export const acceptanceItems = (m: Manifest) => [
  ...m.decisions.map((d) => ({ item: `decision:${d.id}`, title: d.what })),
  { item: "coverage:intent", title: "The acceptance criteria cover the intent" },
  ...provables(m).map((x) => ({ item: x.item, title: x.what })),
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
export const requestText = (intent: ManifestIntent) => [intent.request, intent.link ? `(${intent.link})` : ""].filter(Boolean).join(" ");
