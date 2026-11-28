import { actorKey } from "./approval.ts";
import type {
  Actor, Manifest, ManifestCheck, ManifestMedia, ManifestProof, Participant, ProofKind, ProofReproduction, ProofRun, ReproductionResult, Round, Thread, ThreadTarget,
} from "./model.ts";
import { REPRODUCTION_RESULTS } from "./model.ts";

// The Summary's Verification block (ADR 0032): the owner's proofs that the change works, first, then the project
// checks on one line. The owner provides both in the manifest; reviewers reproduce the proofs and say so in their
// round (`reproduced`). Pure: used by the CLI, the snapshots and the web UI (ADR 0013).

export const PROOFS_MAX = 12;
export const PROJECT_CHECKS_MAX = 12;
/** A proof's title or a check's name: one line. */
export const PROOF_TITLE_MAX = 200;
/** An output excerpt: the relevant lines, not the whole log. */
export const PROOF_OUTPUT_MAX = 2000;
export const REPRODUCTION_NOTE_MAX = 200;

/** One proof as the Summary shows it, media items of older manifests included. */
export interface ProofItem {
  id: string;
  kind: ProofKind;
  title: string;
  /** Where its comments go: a proof, or the media item a manifest without proofs showed. */
  target: ThreadTarget;
  /**
   * Every target whose threads belong to the proof: its own, then, for a media proof, its media item's (threads opened
   * on the screenshot before the owner made it a proof).
   */
  targets: ThreadTarget[];
  media?: ManifestMedia;
  test?: { path: string; name: string };
  base?: ProofRun;
  head?: ProofRun;
  command?: string;
  output?: string;
  /** A media item no proof refers to, shown as a media proof (old manifests keep their screenshots here). */
  fallback: boolean;
}

/**
 * The proofs of a manifest, in its order, then every media item no proof refers to, as a media proof titled like
 * the item: a manifest written before proofs existed keeps its screenshots in the block, and their threads.
 */
export function proofsOf(m: Manifest | null | undefined): ProofItem[] {
  if (!m) return [];
  const media = m.media ?? [];
  const out: ProofItem[] = (m.proofs ?? []).map((p) => ({
    id: p.id,
    kind: p.kind,
    title: p.title,
    target: { type: "proof", id: p.id },
    targets: [{ type: "proof", id: p.id }, ...(p.kind === "media" && p.media && media.some((x) => x.id === p.media) ? [{ type: "media" as const, id: p.media }] : [])],
    ...(p.kind === "media" ? { media: media.find((x) => x.id === p.media) } : {}),
    ...(p.test ? { test: p.test } : {}),
    ...(p.base ? { base: p.base } : {}),
    ...(p.head ? { head: p.head } : {}),
    ...(p.command !== undefined ? { command: p.command } : {}),
    ...(p.output !== undefined ? { output: p.output } : {}),
    fallback: false,
  }));
  const used = new Set((m.proofs ?? []).map((p) => p.media).filter(Boolean));
  for (const x of media) {
    if (used.has(x.id)) continue;
    out.push({ id: x.id, kind: "media", title: x.title, target: { type: "media", id: x.id }, targets: [{ type: "media", id: x.id }], media: x, fallback: true });
  }
  return out;
}

/** The proofs a reviewer can say they reproduced, by id, with their title: media items shown as proofs included. */
export const reproducibleProofs = (m: Manifest | null | undefined): Pick<ManifestProof, "id" | "title" | "kind">[] =>
  proofsOf(m).map((p) => ({ id: p.id, title: p.title, kind: p.kind }));

// ---- "UI files" ----

const UI_DIRS = ["web", "ui", "components"];
const UI_EXTENSIONS = ["css", "scss", "html", "tsx", "jsx", "vue", "svelte"];
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[^/]+$/;

/**
 * Whether a changed file is part of a user interface, so that the change deserves a screenshot: under a `web/`, `ui/`
 * or `components/` directory, or a style sheet, a page or a component file. Tests are not. The one place the
 * heuristic lives: grow it here.
 */
export function isUiPath(path: string): boolean {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  if (TEST_FILE.test(p)) return false;
  if (p.split("/").slice(0, -1).some((d) => UI_DIRS.includes(d))) return true;
  const ext = /\.([^./]+)$/.exec(p)?.[1] ?? "";
  return UI_EXTENSIONS.includes(ext);
}

/** The UI files of a diff when none of the proofs shows the UI (no media proof): the human should ask for one. */
export function missingMediaProof(paths: string[], proofs: Pick<ProofItem, "kind" | "media">[]): string[] {
  if (proofs.some((p) => p.kind === "media" && p.media)) return [];
  return paths.filter(isUiPath);
}

// ---- Reproductions in a reviewer's round ----

export interface ProofIssue {
  path: string;
  message: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const show = (v: unknown) => (v === undefined ? "missing" : JSON.stringify(v));
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
export const REPRODUCED_SYNTAX = '"<proof id>" or {"proof": "<proof id>", "result": "reproduced" or "failed", "note": "…"}';

/**
 * Validates a round's `reproduced` against the proofs of the publication it reviews: each entry is a proof id
 * (reproduced), or an object that says it failed with a note on what happened. Every error has its JSON path.
 */
export function parseReproduced(
  raw: unknown,
  proofs: Pick<ManifestProof, "id" | "title">[],
  path = "reproduced",
): { reproduced: ProofReproduction[]; issues: ProofIssue[] } {
  const issues: ProofIssue[] = [];
  const out: ProofReproduction[] = [];
  if (raw === undefined) return { reproduced: out, issues };
  if (!Array.isArray(raw)) return { reproduced: out, issues: [{ path, message: `expected a list of ${REPRODUCED_SYNTAX} (got: ${show(raw)})` }] };
  const known = proofs.map((p) => p.id);
  const unknown = (p: string, id: unknown) =>
    issues.push({ path: p, message: `unknown proof ${show(id)}${known.length ? ` (proofs of this publication: ${known.join(", ")})` : ": this publication has no proof"}` });
  const seen = new Set<string>();
  raw.forEach((x, i) => {
    const p = `${path}[${i}]`;
    const before = issues.length;
    let id: unknown = x;
    let result: ReproductionResult = "reproduced";
    let note: string | undefined;
    if (isObj(x)) {
      for (const k of Object.keys(x)) if (!["proof", "result", "note"].includes(k)) issues.push({ path: `${p}.${k}`, message: "unknown field (expected: proof, result, note)" });
      id = x.proof;
      if (x.result !== undefined) {
        if (REPRODUCTION_RESULTS.includes(x.result as ReproductionResult)) result = x.result as ReproductionResult;
        else issues.push({ path: `${p}.result`, message: `expected one of: ${REPRODUCTION_RESULTS.join(", ")} (got: ${show(x.result)})` });
      }
      if (x.note !== undefined) {
        if (typeof x.note !== "string") issues.push({ path: `${p}.note`, message: `expected a string (got: ${show(x.note)})` });
        else {
          note = flat(x.note) || undefined;
          if (note && note.length > REPRODUCTION_NOTE_MAX) issues.push({ path: `${p}.note`, message: `expected at most ${REPRODUCTION_NOTE_MAX} characters (got ${note.length}): the details go in body` });
        }
      }
      if (result === "failed" && !note) issues.push({ path: `${p}.note`, message: "required when the proof failed: say what you ran and what you got" });
    } else if (typeof x !== "string") {
      issues.push({ path: p, message: `expected ${REPRODUCED_SYNTAX} (got: ${show(x)})` });
      return;
    }
    const proof = typeof id === "string" ? proofs.find((q) => q.id === id) : undefined;
    if (!proof) unknown(isObj(x) ? `${p}.proof` : p, id);
    else if (seen.has(proof.id)) issues.push({ path: p, message: `proof ${proof.id} is already in the list` });
    if (proof) seen.add(proof.id);
    if (issues.length === before && proof) out.push({ id: proof.id, title: proof.title, result, ...(note ? { note } : {}) });
  });
  return { reproduced: issues.length ? [] : out, issues };
}

/** Reproductions read from a snapshot: an entry this machine cannot read is dropped, never the round (ADR 0011). */
export const readReproduced = (list: unknown[]): ProofReproduction[] =>
  list.flatMap((x) => {
    if (!isObj(x) || typeof x.id !== "string" || typeof x.title !== "string" || !REPRODUCTION_RESULTS.includes(x.result as ReproductionResult)) return [];
    return [{ id: x.id, title: x.title, result: x.result as ReproductionResult, ...(typeof x.note === "string" && x.note.trim() ? { note: x.note } : {}) }];
  });

/** One markdown line per reproduction, for the messages agents read. */
export const reproducedLine = (x: ProofReproduction) =>
  `- **${x.result === "reproduced" ? "reproduced" : "failed to reproduce"}** proof ${x.id} ("${x.title}")${x.note ? `: ${x.note}` : ""}`;

// ---- State of a proof ----

export interface ProofReproducer {
  name: string;
  revision: number;
  note: string | null;
}

export interface ProofState {
  /** Reviewers whose latest word on the proof is that they reproduced it. */
  reproducedBy: ProofReproducer[];
  /** Reviewers whose latest word on the proof is that it failed. */
  failedBy: ProofReproducer[];
  /** Threads on the proof not resolved yet: the proof is challenged until they are. */
  challenged: number[];
}

const sameIdTarget = (a: ThreadTarget, b: ThreadTarget) => a.type === b.type && "id" in a && "id" in b && a.id === b.id;

type RoundLike = Pick<Round, "role" | "author" | "revision" | "reproduced">;
type ThreadLike = Pick<Thread, "id" | "target" | "status" | "draft">;

/**
 * Who reproduced a proof and whether it is challenged. A reproduction counts while the proof keeps its title; each
 * reviewer's latest round that mentions it decides.
 */
export function proofState(
  proof: Pick<ProofItem, "id" | "title" | "targets">,
  rounds: RoundLike[],
  threads: ThreadLike[],
  participants: Pick<Participant, "pid" | "name">[] = [],
): ProofState {
  const latest = new Map<string, { author: Actor; revision: number; x: ProofReproduction }>();
  for (const r of rounds) {
    if (r.role !== "reviewer") continue;
    const x = r.reproduced?.find((y) => y.id === proof.id && y.title === proof.title);
    if (x) latest.set(actorKey(r.author), { author: r.author, revision: r.revision, x });
  }
  const nameOf = (a: Actor) => (a.pid ? participants.find((p) => p.pid === a.pid)?.name : undefined) ?? a.name;
  const by = (res: ReproductionResult) =>
    [...latest.values()].filter((e) => e.x.result === res).map((e) => ({ name: nameOf(e.author), revision: e.revision, note: e.x.note ?? null }));
  const challenged = threads.filter((t) => !t.draft && t.target && proof.targets.some((x) => sameIdTarget(t.target!, x)) && t.status !== "resolved").map((t) => t.id);
  return { reproducedBy: by("reproduced"), failedBy: by("failed"), challenged };
}

// ---- Project checks ----

/** "604 tests" when the owner summed it up, else the check's name. */
export const checkLabel = (c: Pick<ManifestCheck, "name" | "summary">) => c.summary?.trim() || c.name;

/** "✓ typecheck  ✓ build  ✗ 604 tests", for text output. */
export const checksLine = (checks: ManifestCheck[]) => checks.map((c) => `${c.result === "pass" ? "✓" : "✗"} ${checkLabel(c)}`).join("  ");
