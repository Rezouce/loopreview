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
  ManifestDeviation,
  ManifestDiagram,
  ManifestFile,
  ManifestMedia,
  ManifestNote,
  ManifestRequest,
  ManifestResponse,
  ManifestVerification,
} from "./model.ts";
import { ACCEPTANCE_POINT, FINDING_ID } from "./model.ts";

export const OUTPUT_MAX = 4000;
export const TEXT_MAX = 4000;
/** What the page shows at a glance stays short: a title in a few words, a text in a sentence or two. */
export const TITLE_MAX = 80;
export const SHORT_MAX = 300;
/** The sentences the user reads first: a deviation, what a verification shows. */
export const SENTENCE_MAX = 100;
export const LINE_MAX = 160;
/** The request, as it was made: a few sentences; a longer one links to where it was made. */
export const REQUEST_MAX = 400;
/** Where the requester agreed to a deviation: a link, or their words. */
export const AGREED_MAX = 600;
/** A verification's steps: enough to run it without guessing. */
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
  if (/\b\d+\.a\d+\.\d+\b/.test(t) || /\bP\d+\b/.test(t) || /\b(deviation|coverage|verification|media|diagram|note|file):[\w.-]+/.test(t))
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
const DIAGRAM_KINDS: DiagramKind[] = ["data", "flow", "states"];
const FLOW_NODES: FlowNodeType[] = ["step", "decision", "external", "human"];
const FLOW_EDGES: FlowEdgeType[] = ["next", "branch", "back"];

/** Checks a manifest written by hand or by an agent; returns it normalised, or the list of what is wrong. */
export function validateManifest(raw: unknown): { manifest: Manifest | null; issues: ManifestIssue[] } {
  const r = new Reader();
  if (!isObj(raw)) return { manifest: null, issues: [{ path: "(root)", message: "must be a JSON object" }] };
  if (raw.version !== undefined && raw.version !== 1) r.fail("version", "must be 1");
  const known = new Set(["version", "request", "deviations", "verifications", "media", "diagrams", "notes", "files", "responses", "declined", "accepted", "language"]);
  const moved: Record<string, string> = {
    task: "is now request: { text, link }, the request as it was made (an issue, a ticket, the first prompt), not what the branch does",
    ticket: "is now request.link",
    changes: "were removed: say where the change departs from the request in deviations, with why",
    proofs: "are now verifications: how to check that the change works, which Acceptance runs",
    checks: "are now verifications: give the command in how",
  };
  for (const k of Object.keys(raw))
    if (moved[k]) r.fail(k, moved[k]);
    else if (!known.has(k)) r.fail(k, `unknown field (known: ${[...known].join(", ")})`);

  const media: ManifestMedia[] = r.list(raw, "media").map((o, i) => {
    const path = `media[${i}]`;
    const before = r.str(o, "before", path) || null;
    const after = r.str(o, "after", path) || null;
    if (!before && !after) r.fail(path, "needs before and/or after");
    for (const [k, v] of [["before", before], ["after", after]] as const)
      if (v && !MEDIA_EXT.includes(extOf(v))) r.fail(`${path}.${k}`, `must be one of: ${MEDIA_EXT.join(", ")}`);
    return { id: r.id(o, path, "m", i), title: r.str(o, "title", path, { max: TITLE_MAX }), caption: r.str(o, "caption", path, { max: SHORT_MAX }), before, after };
  });
  // The request as it was made: what the change answers, whatever the branch ended up doing.
  let request: ManifestRequest = { text: "", link: null, media: null };
  if (isObj(raw.request)) {
    const rm = r.str(raw.request, "media", "request") || null;
    if (rm && !media.some((x) => x.id === rm)) r.fail("request.media", `no media has the id "${rm}"`);
    // Quoted as it was asked, like agreed: not checked for plain English.
    request = { text: r.str(raw.request, "text", "request", { required: true, max: REQUEST_MAX }), link: r.str(raw.request, "link", "request", { max: 500 }) || null, media: rm };
  } else if (raw.request !== undefined && raw.request !== null) r.fail("request", "must be { text, link, media }");
  // A manifest with a task already hears that it is now the request.
  else if (raw.task === undefined) r.fail("request", "is required: { text, link }, the request the change answers, as it was made");

  // Stated even when empty: the owner says the change does what was asked, or where it does not.
  if (raw.deviations === undefined) r.fail("deviations", "is required: an empty list when the change does what the request asks, or each place it does not, with why");
  const deviations: ManifestDeviation[] = r.list(raw, "deviations").map((o, i) => {
    const path = `deviations[${i}]`;
    return {
      id: r.id(o, path, "d", i),
      what: r.plain(o, "what", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      why: r.plain(o, "why", path, { required: true, max: LINE_MAX }),
      // The requester's words or a link, quoted as they are: not checked for plain English.
      agreed: r.str(o, "agreed", path, { max: AGREED_MAX }) || null,
    };
  });

  // How to check that it works: Acceptance runs each one, the owner gives no output.
  const verifications: ManifestVerification[] = r.list(raw, "verifications").map((o, i) => {
    const path = `verifications[${i}]`;
    for (const k of ["output", "result", "media"]) if (o[k] !== undefined) r.fail(`${path}.${k}`, "is not the owner's to give: Acceptance runs the verification and records what it shows");
    return {
      id: r.id(o, path, "v", i),
      shows: r.plain(o, "shows", path, { required: true, max: SENTENCE_MAX, sentence: true }),
      how: r.str(o, "how", path, { required: true, max: HOW_MAX }),
      expect: r.plain(o, "expect", path, { required: true, max: LINE_MAX, files: false }),
      files: r.strings(o, "files", path),
    };
  });
  if (!verifications.length && !r.issues.some((i) => i.path === "verifications")) r.fail("verifications", VERIFICATIONS_REQUIRED);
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
    if (!ids.length || ids.some((id) => typeof id !== "string" || !(FINDING_ID.test(id) || ACCEPTANCE_POINT.test(id))))
      r.fail(`${path}.finding`, "must be a finding id, such as 4.a2.3, an Acceptance item, such as coverage:request, or a list of them");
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
  const manifest: Manifest = { version: 1, request, deviations, verifications, media, diagrams, notes, files, responses, declined, accepted, language };
  for (const i of r.issues) i.path = i.path.replace(/^\./, "");
  return { manifest: r.issues.length ? null : manifest, issues: r.issues };
}

export const VERIFICATIONS_REQUIRED =
  "needs at least one verification: what it shows, how to run it (a command, a test, steps in the app with a screenshot), and what one should see";

export const itemKind = (item: string) => item.split(":")[0] as ContextKind;

/** Which of an agent's criteria judge this item: those whose file lists its kind (judges: note, file…). */
export function judgingCriteria(item: string, criteria: CriterionId[], defs: Criterion[]): CriterionId[] {
  const kind = itemKind(item);
  return criteria.filter((c) => defs.find((d) => d.id === c)?.judges.includes(kind));
}

export const formatIssues = (issues: ManifestIssue[]) => issues.map((i) => `  - ${i.path || "(root)"}: ${i.message}`).join("\n");

/** What Acceptance scores: each deviation, whether the verifications cover the request, and each verification. */
export const acceptanceItems = (m: Manifest) => [
  ...m.deviations.map((d) => ({ item: `deviation:${d.id}`, title: d.what })),
  { item: "coverage:request", title: "The verifications cover the request" },
  ...m.verifications.map((v) => ({ item: `verification:${v.id}`, title: v.shows })),
];

/** Every item an agent can score, as `<kind>:<id>` with its title; with `by`, those an agent on these criteria judges. */
export function contextItems(m: Manifest, by?: { criteria: CriterionId[]; defs: Criterion[] }): { item: string; title: string }[] {
  const all = [
    ...acceptanceItems(m),
    ...m.diagrams.map((d) => ({ item: `diagram:${d.id}`, title: d.title })),
    ...m.notes.map((n) => ({ item: `note:${n.id}`, title: n.title })),
    ...m.files.map((f) => ({ item: `file:${f.id}`, title: f.title })),
  ];
  return by ? all.filter((x) => judgingCriteria(x.item, by.criteria, by.defs).length) : all;
}


/** The local files a manifest points at (media and documents), to copy in with it. */
export function manifestPaths(m: Manifest): string[] {
  return [...m.media.flatMap((x) => [x.before, x.after].filter((p): p is string => !!p)), ...m.files.map((f) => f.path), ...m.verifications.flatMap((v) => v.files)];
}

/** The manifest with each local path replaced (by the stored file's name). */
export function mapPaths(m: Manifest, to: (path: string) => string): Manifest {
  return {
    ...m,
    media: m.media.map((x) => ({ ...x, before: x.before && to(x.before), after: x.after && to(x.after) })),
    files: m.files.map((f) => ({ ...f, path: to(f.path) })),
    verifications: m.verifications.map((v) => ({ ...v, files: v.files.map(to) })),
  };
}

/** The request as one text: what the reviewers read as the intent. */
export const requestText = (r: ManifestRequest) => [r.text, r.link ? `(${r.link})` : ""].filter(Boolean).join(" ");

type LegacyManifest = Partial<Manifest> & {
  task?: string | { goal: string; points: string[]; media?: string | null } | null;
  ticket?: string | null;
  proofs?: { id: string; claim?: string; title?: string; look?: string; kind: string; command?: string; test?: { path: string; name: string } }[];
};

/**
 * A manifest as an evaluation stored it, in today's shape: older ones had a task, changes, proofs
 * and checks. The task becomes the request and the proofs the verifications; the rest is dropped.
 */
export function upgradeManifest(stored: Manifest | null | undefined): Manifest | null {
  if (!stored) return null;
  if (stored.request) return { ...stored, deviations: (stored.deviations ?? []).map((d) => ({ ...d, agreed: d.agreed ?? null })), verifications: (stored.verifications ?? []).map((v) => ({ ...v, files: v.files ?? [] })), accepted: stored.accepted ?? [], language: stored.language ?? "English" };
  const { task, ticket, proofs, media, diagrams, notes, files, responses, declined } = stored as LegacyManifest;
  const text = typeof task === "string" ? task : task ? [task.goal, ...task.points.map((p) => `- ${p}`)].join("\n") : "";
  return {
    version: 1,
    request: { text, link: ticket ?? null, media: typeof task === "object" && task ? (task.media ?? null) : null },
    deviations: [],
    verifications: (proofs ?? []).map((p) => ({
      id: p.id,
      shows: p.claim ?? p.title ?? "",
      how: p.kind === "command" ? (p.command ?? "") : p.kind === "test" && p.test ? `${p.test.path} › ${p.test.name}` : "",
      expect: p.look ?? "",
      files: [],
    })),
    media: media ?? [],
    diagrams: diagrams ?? [],
    notes: notes ?? [],
    files: files ?? [],
    responses: responses ?? [],
    declined: declined ?? [],
    accepted: [],
    language: "English",
  };
}
