// The manifest: everything the owner of a branch gives besides the code, to judge the work done.
// Checked and normalised here (every field present, ids filled in); pure, shared with the web UI.

import type {
  ChangeStatus,
  ContextKind,
  DiagramEdge,
  DiagramKind,
  DiagramNode,
  FlowEdgeType,
  FlowNodeType,
  Manifest,
  ManifestAssumption,
  ManifestCriterion,
  ManifestDecision,
  ManifestDiagram,
  ManifestEvidence,
  ManifestFile,
  ManifestIntent,
  ManifestInvariant,
  ManifestMedia,
} from "./model.ts";

import { isObj, Reader, SHORT_MAX, type ManifestIssue, type Obj } from "./reader.ts";

export { LIST_MAX, SHORT_MAX, TEXT_MAX, unclearIn, withoutCode, type ManifestIssue } from "./reader.ts";

export const OUTPUT_MAX = 4000;
/** What the page shows at a glance stays short: a title in a few words, a text in a sentence or two. */
export const TITLE_MAX = 80;
/** The sentences the user reads first: an acceptance criterion, an invariant, a decision. */
export const SENTENCE_MAX = 100;
export const LINE_MAX = 160;
/** The request, as it was made: a few sentences; a longer one links to where it was made. */
export const REQUEST_MAX = 400;
/** What helps to judge the change but cannot be checked in the branch: a short paragraph. */
export const CONTEXT_MAX = 1000;
/** Someone's words or a link, quoted as given: where the requester agreed to a decision, what backs an assumption. */
export const QUOTE_MAX = 600;
/** An evidence item's steps: enough to run it without guessing. */
export const HOW_MAX = 600;
export const MEDIA_EXT = ["png", "jpg", "jpeg", "gif", "webp", "mp4", "webm"];
export const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp"];

export const extOf = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";






const STATUS: ChangeStatus[] = ["added", "modified", "removed", "unchanged"];
const DIAGRAM_KINDS: DiagramKind[] = ["data", "flow", "states"];
const FLOW_NODES: FlowNodeType[] = ["step", "decision", "external", "human"];
const FLOW_EDGES: FlowEdgeType[] = ["next", "branch", "back"];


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

function readAssumptions(r: Reader, raw: Obj): ManifestAssumption[] {
  return r.requiredList(raw, "assumptions", "each thing the change takes for true about the users or the domain, or an empty list when there is none").map((o, i) => {
    const path = `assumptions[${i}]`;
    r.known(o, path, ["id", "what", "source"]);
    return {
      id: r.id(o, "assumptions", i, "a"),
      what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      // A link or someone's words, quoted as they are, like agreed: not checked for plain English.
      source: r.str(o, "source", path, { max: QUOTE_MAX }) || null,
    };
  });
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
      agreed: r.str(o, "agreed", path, { max: QUOTE_MAX }) || null,
      departs: r.bool(o, "departs", path),
    };
  });
}

/** Verify records these from its runs: the owner gives none of them. */
const RUN_FIELDS = ["output", "result", "media", "script"];

/** What proves it works; each acceptance criterion and invariant needs evidence that names it. */
function readEvidence(r: Reader, raw: Obj, criteria: ManifestCriterion[], invariants: ManifestInvariant[]): ManifestEvidence[] {
  const provable = new Set([...criteria, ...invariants].map((x) => x.id));
  const evidence = r.list(raw, "evidence").map((o, i) => {
    const path = `evidence[${i}]`;
    for (const k of RUN_FIELDS) if (o[k] !== undefined) r.fail(`${path}.${k}`, "is not the owner's to give: verify runs the evidence and records what it shows");
    r.known(o, path, ["id", "proves", "how", "expect", "shows", "files"], RUN_FIELDS);
    const proves = [...new Set(r.strings(o, "proves", path))];
    if (!proves.length && !r.issues.some((x) => x.path === `${path}.proves`)) r.fail(`${path}.proves`, "is required: the ids of the acceptance criteria and invariants it proves");
    for (const id of proves) if (!provable.has(id)) r.fail(`${path}.proves`, `no acceptance criterion or invariant has the id "${id}"`);
    return {
      id: r.id(o, "evidence", i, "e"),
      proves,
      how: r.str(o, "how", path, { required: true, max: HOW_MAX }),
      expect: r.plain(o, "expect", path, { required: true, max: LINE_MAX, files: false }),
      shows: r.plain(o, "shows", path, { max: LINE_MAX, files: false }) || null,
      files: r.strings(o, "files", path),
    };
  });
  const proven = new Set(evidence.flatMap((x) => x.proves));
  const shown = new Set(evidence.filter((x) => x.shows).flatMap((x) => x.proves));
  criteria.forEach((c, i) => {
    if (!proven.has(c.id)) r.fail(`acceptance_criteria[${i}]`, `"${c.id}" is proved by no evidence: add evidence whose proves names it`);
    else if (!shown.has(c.id))
      r.fail(`acceptance_criteria[${i}]`, `"${c.id}" has no human proof: add a \`shows\` to the evidence that proves it, saying what a reader will see on the page (screenshots, a video, a command's output…)`);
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
  r.known(raw, "", ["version", "intent", "acceptance_criteria", "invariants", "assumptions", "decisions", "evidence", "media", "diagrams", "files", "language"]);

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
  const assumptions = readAssumptions(r, raw);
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

  const language = r.str(raw, "language", "", { max: 40 }) || "English";
  const manifest: Manifest = { version: 1, intent, acceptance_criteria: acceptanceCriteria, invariants, assumptions, decisions, evidence, media, diagrams, files, language };
  for (const i of r.issues) i.path = i.path.replace(/^\./, "");
  return { manifest: r.issues.length ? null : manifest, issues: r.issues };
}

export const itemKind = (item: string) => item.split(":")[0] as ContextKind;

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

/**
 * What a verify item says in a manifest, to tell whether it changed: the owner's words, with the
 * evidence that proves a criterion or an invariant: what it proves, and its files by the paths the
 * owner gave, not where lr stored them. An item the user
 * accepted unproved stays accepted while it says the same.
 */
export function itemDefinition(m: Manifest, item: string): string {
  const [kind, id] = [item.slice(0, item.indexOf(":")), item.slice(item.indexOf(":") + 1)];
  const of = (list: { id: string }[]) => list.find((x) => x.id === id) ?? null;
  const steps = (list: ManifestEvidence[]) => list.map((x) => ({ how: x.how, expect: x.expect, shows: x.shows, proves: x.proves, files: x.givenPaths ?? x.files }));
  switch (kind) {
    case "assumption":
      return JSON.stringify(of(m.assumptions));
    case "decision":
      return JSON.stringify(of(m.decisions));
    case "coverage":
      return JSON.stringify({ intent: m.intent, criteria: m.acceptance_criteria });
    case "acceptance_criterion":
      return JSON.stringify({ criterion: of(m.acceptance_criteria), evidence: steps(evidenceFor(m, id)) });
    case "invariant":
      return JSON.stringify({ invariant: of(m.invariants), evidence: steps(evidenceFor(m, id)) });
    case "proof":
      return JSON.stringify({ criterion: of(m.acceptance_criteria), shows: steps(showingFor(m, id)) });
    case "evidence":
      return JSON.stringify(steps(m.evidence.filter((x) => x.id === id)));
    default:
      return item;
  }
}

/** The evidence that makes an acceptance criterion's human proof: what proves it and says what it shows. */
export const showingFor = (m: Manifest, id: string): ManifestEvidence[] => evidenceFor(m, id).filter((x) => x.shows);

/**
 * What verify checks, ✓ or ✗: each assumption and decision, whether the criteria cover the intent, each criterion,
 * invariant and evidence item, and each criterion's human proof.
 */
export const verifyItems = (m: Manifest) => [
  ...m.assumptions.map((x) => ({ item: `assumption:${x.id}`, title: x.what })),
  ...m.decisions.map((d) => ({ item: `decision:${d.id}`, title: d.what })),
  { item: "coverage:intent", title: "The acceptance criteria cover the intent" },
  ...provables(m).map((x) => ({ item: x.item, title: x.what })),
  ...m.acceptance_criteria.map((c) => ({ item: `proof:${c.id}`, title: `Human proof: ${c.what}` })),
  ...m.evidence.map((x) => ({ item: `evidence:${x.id}`, title: x.expect })),
];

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
