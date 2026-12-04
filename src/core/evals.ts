// Evaluations: stored in the common git directory (shared by every worktree, never versioned),
// one folder per evaluation with its spec and one state file per agent, so that agents running
// at the same time never write the same file.

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { parseDiff } from "./diff.ts";
import { isGenerated } from "./generated.ts";
import * as g from "./git.ts";
import {
  DEFAULT_CRITERIA,
  EFFORTS,
  LrError,
  RUNNERS,
  type Agent,
  type AgentResult,
  type AgentRun,
  type AgentSpec,
  type Criterion,
  type CriterionId,
  type Evaluation,
  type EvaluationSpec,
  type EvaluationView,
  type FindingSnapshot,
  type Manifest,
  type OwnerResponse,
  type PriorEvaluation,
  type RunnerId,
} from "./model.ts";
import { contextItems, formatIssues, manifestPaths, mapPaths, validateManifest } from "./manifest.ts";
import { cutParts, partRange } from "./parts.ts";
import { contextNotes, findings as allFindings, GOOD_SCORE, partNotes, summarize, verdicts } from "./scores.ts";
import { buildPrompt, extractJson, missingScores, parseResult } from "./prompt.ts";

export interface NewAgent {
  runner: RunnerId;
  model?: string | null;
  effort?: string | null;
  criteria: CriterionId[];
}

export interface NewEvaluation {
  base: string;
  head: string;
  intent?: string;
  /** The criteria the reviewers may score (LoopReview's own by default). */
  criteria?: Criterion[];
  /** The reviewers; none prepares the evaluation, for the user to choose them. */
  agents?: NewAgent[];
  createdBy: string;
  /** The owner's manifest, as written (checked here). */
  manifest?: unknown;
  /** The folder the manifest's relative paths start from. */
  manifestDir?: string;
  /** A new round 1: an analysis that does not answer the previous round, when the user asks for one. */
  fresh?: boolean;
}

/** A file attached to a manifest is refused above this size. */
export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

/** A stored file's name: kept to what is safe in a URL and a path. */
export const STORED_NAME = /^[\w][\w.-]*$/;

/** Where a reviewer works, what it reads and where it writes its result. */
export interface Reviewer {
  agent: string;
  /** Its own checkout of the head, removed once it handed in its result. */
  checkout: string;
  prompt: string;
  result: string;
}

const WAITING: AgentRun = { status: "waiting", submittedAt: null, result: null };

function writeJson(file: string, data: unknown, exclusive = false) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  if (exclusive) {
    try {
      linkSync(tmp, file);
    } finally {
      unlinkSync(tmp);
    }
  } else renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

export class Evals {
  readonly root: string;
  readonly common: string;
  readonly dir: string;

  constructor(cwd: string) {
    const repo = g.repoIdentity(cwd);
    this.root = repo.root;
    this.common = repo.common;
    this.dir = join(repo.common, "loopreview", "evals");
  }

  private evalDir = (id: number) => join(this.dir, String(id));
  private agentFile = (id: number, agent: string) => join(this.evalDir(id), "agents", `${agent}.json`);
  /** The evaluation's page, next to its data (its links to files/ and agents/ are relative). */
  pageFile = (id: number) => join(this.evalDir(id), "index.html");
  /** The reviewers' checkouts of the head: they may install, build and write there. */
  private worktrees = () => join(this.common, "loopreview", "worktrees");

  ids(): number[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((n) => /^\d+$/.test(n) && existsSync(join(this.dir, n, "spec.json")))
      .map(Number)
      .sort((a, b) => b - a);
  }

  list(): Evaluation[] {
    return this.ids().flatMap((id) => {
      const e = this.find(id);
      return e ? [e] : [];
    });
  }

  find(id: number): Evaluation | null {
    const spec = readJson<EvaluationSpec>(join(this.evalDir(id), "spec.json"));
    if (!spec) return null;
    return { ...spec, criteria: spec.criteria ?? DEFAULT_CRITERIA, agents: spec.agents.map((a) => ({ ...a, ...this.runState(id, a.id) })) };
  }

  get(id: number): Evaluation {
    const e = this.find(id);
    if (!e) throw new LrError(`Evaluation #${id} not found.`, 404);
    return e;
  }

  private runState(id: number, agent: string): AgentRun {
    return readJson<AgentRun>(this.agentFile(id, agent)) ?? WAITING;
  }

  view(id: number): EvaluationView {
    const evaluation = this.get(id);
    return { evaluation, ...this.diffOf(evaluation), earlier: this.earlier(evaluation).map(summarize) };
  }

  /** The diff cut into parts, as the agents saw it: stored at creation, so their scores keep pointing at the same parts. */
  private diffOf(spec: EvaluationSpec): Pick<EvaluationView, "files" | "commits"> {
    const file = join(this.evalDir(spec.id), "diff.json");
    const stored = readJson<Pick<EvaluationView, "files" | "commits">>(file);
    if (stored) return stored;
    const files = cutParts(parseDiff(g.diff(this.root, spec.baseSha, spec.headSha)), isGenerated);
    const commits = g.commitsBetween(this.root, spec.baseSha, spec.headSha);
    writeJson(file, { files, commits });
    return { files, commits };
  }

  create(input: NewEvaluation): Evaluation {
    const base = input.base.trim();
    const head = input.head.trim();
    const headSha = g.revParse(this.root, head);
    if (!headSha) throw new LrError(`Unknown branch or commit: ${head}`);
    if (!g.revParse(this.root, base)) throw new LrError(`Unknown branch or commit: ${base}`);
    const baseSha = g.diffBase(this.root, base, headSha);
    if (!baseSha) throw new LrError(`${head} and ${base} share no history.`);
    if (baseSha === headSha) throw new LrError(`${head} has no change compared to ${base}.`);
    const criteria = input.criteria ?? DEFAULT_CRITERIA;
    const agents = input.agents?.length ? validateAgents(input.agents, criteria) : [];
    if (input.manifest === undefined || input.manifest === null)
      throw new LrError("A manifest is required: at least one proof that the change works (see lr help manifest).");
    const manifest = this.checkManifest(input.manifest, input.manifestDir ?? this.root);
    const round = this.answer(head, base, manifest.manifest, input.fresh ?? false);

    mkdirSync(this.dir, { recursive: true });
    let id = (this.ids()[0] ?? 0) + 1;
    // mkdir without recursive fails when another process took the number: take the next one.
    for (;;) {
      try {
        mkdirSync(this.evalDir(id));
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        id++;
      }
    }
    const spec: EvaluationSpec = {
      id,
      base,
      head,
      baseSha,
      headSha,
      intent: input.intent?.trim() || manifest.manifest.task || "",
      createdAt: new Date().toISOString(),
      createdBy: input.createdBy,
      agents,
      criteria,
      manifest: this.storeManifest(id, manifest.manifest, manifest.sources),
      ...round,
    };
    mkdirSync(join(this.evalDir(id), "agents"));
    this.diffOf(spec);
    writeJson(join(this.evalDir(id), "spec.json"), spec);
    return this.get(id);
  }

  private checkManifest(raw: unknown, dir: string): { manifest: Manifest; sources: Map<string, string> } {
    const { manifest, issues } = validateManifest(raw);
    if (!manifest) throw new LrError(`The manifest is not valid:
${formatIssues(issues)}`);
    const sources = new Map<string, string>();
    // A manifest may only attach files of the repository or of its own folder: it is copied into the
    // evaluation and handed to the agents.
    const inside = (file: string, root: string) => {
      const rel = relative(resolve(root), file);
      return rel !== "" && rel.split(/[\\/]/)[0] !== ".." && !isAbsolute(rel);
    };
    for (const p of manifestPaths(manifest)) {
      const file = isAbsolute(p) ? resolve(p) : resolve(dir, p);
      if (!inside(file, dir) && !inside(file, this.root))
        throw new LrError(`The manifest may only attach files of the repository or of its own folder: ${p}`);
      if (!existsSync(file) || !statSync(file).isFile()) throw new LrError(`The manifest points at a file that does not exist: ${p} (looked for ${file})`);
      const source = realpathSync(file);
      if (!inside(source, realpathSync(dir)) && !inside(source, realpathSync(this.root)))
        throw new LrError(`The manifest may only attach files of the repository or of its own folder: ${p}`);
      if (statSync(source).size > ATTACHMENT_MAX_BYTES) throw new LrError(`${p} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB.`);
      sources.set(p, source);
    }
    return { manifest, sources };
  }

  /** Copies the manifest's files into the evaluation, so that it keeps them whatever happens to the originals. */
  private storeManifest(id: number, m: Manifest, sources: Map<string, string>): Manifest {
    const dir = this.filesDir(id);
    const names = new Map<string, string>();
    let n = 0;
    for (const [p, file] of sources) {
      const safe = basename(file).replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "") || "file";
      const name = `${++n}-${safe}`;
      mkdirSync(dir, { recursive: true });
      copyFileSync(file, join(dir, name));
      names.set(p, name);
    }
    return mapPaths(m, (p) => names.get(p) ?? p);
  }

  filesDir = (id: number) => join(this.evalDir(id), "files");

  /** A file stored with an evaluation's manifest. */
  file(id: number, name: string): string {
    const file = join(this.filesDir(id), name);
    if (!STORED_NAME.test(name) || !existsSync(file)) throw new LrError("File not found.", 404);
    return file;
  }

  /**
   * The previous round of a branch: its latest evaluation against the same base whose reviewers
   * all handed in their result. None for a detached HEAD, whose evaluations may be unrelated work.
   */
  previous(head: string, base: string, before = Number.MAX_SAFE_INTEGER): Evaluation | null {
    if (!g.revParse(this.root, `refs/heads/${head}`)) return null;
    const done = this.list().filter((x) => x.id < before && x.head === head && x.base === base && x.agents.length > 0 && x.agents.every((a) => a.status === "done"));
    return done.sort((a, b) => b.id - a.id)[0] ?? null;
  }

  /**
   * The points a round leaves to the next one: its findings, the fixes its reviewers did not
   * accept, and the contestations the user refused (`declined`, by their number on its page).
   */
  openPoints(prev: Evaluation, declined: string[] = []): { point: FindingSnapshot; reason: OwnerResponse["reason"] }[] {
    const where = this.whereIn(prev);
    const contests = (prev.responses ?? []).filter((r) => r.contest);
    for (const c of declined)
      if (!contests.some((r) => r.contest === c))
        throw new LrError(`Evaluation #${prev.id} has no contestation ${c}${contests.length ? ` (its contestations: ${contests.map((r) => r.contest).join(", ")})` : ""}.`);
    const judged = verdicts(prev);
    return [
      ...allFindings(prev).map((f) => ({
        point: { id: f.id, evaluation: prev.id, criterion: f.criterion, score: f.score, title: f.title, detail: f.detail, where: where(f.part, f.lineStart, f.lineEnd) },
        reason: "finding" as const,
      })),
      ...(prev.responses ?? []).flatMap((r): { point: FindingSnapshot; reason: OwnerResponse["reason"] }[] =>
        r.status === "fixed" && judged.get(r.finding)?.some((v) => v.verdict === "not_fixed")
          ? [{ point: r.point, reason: "not_fixed" }]
          : r.contest && declined.includes(r.contest)
            ? [{ point: r.point, reason: "declined" }]
            : [],
      ),
    ];
  }

  /**
   * Checks that the manifest answers every point the previous round left, and resolves the
   * answers: what the new evaluation stores (none on a first round).
   */
  private answer(head: string, base: string, m: Manifest, fresh: boolean): Pick<EvaluationSpec, "previous" | "responses" | "settled"> {
    const prev = fresh ? null : this.previous(head, base);
    if (!prev) {
      if (m.responses.length || m.declined.length)
        throw new LrError(
          fresh
            ? "A fresh analysis answers no earlier round: remove responses and declined from the manifest."
            : "This is the first round of this branch: there is no earlier finding to respond to. Remove responses and declined from the manifest.",
        );
      return { previous: null, responses: [], settled: [] };
    }
    const open = this.openPoints(prev, m.declined);
    const given = new Map(m.responses.map((r) => [r.finding, r] as const));
    const line = (p: FindingSnapshot) => `${p.id} [${p.criterion} ${p.score}/10] ${p.title} (${p.where})`;
    const issues = [
      ...open.filter((o) => !given.has(o.point.id)).map((o) => `no response to ${line(o.point)}${o.reason === "declined" ? ": the user refused its contestation, fix it" : o.reason === "not_fixed" ? ": the reviewers judged its fix insufficient" : ""}`),
      ...m.responses.filter((r) => !open.some((o) => o.point.id === r.finding)).map((r) => `${r.finding} is not a point evaluation #${prev.id} left open`),
      ...open.filter((o) => o.reason === "declined" && given.get(o.point.id)?.status === "disputed").map((o) => `${o.point.id}: the user refused its contestation, so it must be fixed, not disputed again`),
    ];
    if (issues.length)
      throw new LrError(`Evaluation #${prev.id} left ${open.length} point${open.length === 1 ? "" : "s"} to answer: the manifest needs one response each (responses: fixed or disputed).
${issues.map((i) => `- ${i}`).join("\n")}`);
    let n = 0;
    const responses: OwnerResponse[] = open.map((o) => {
      const r = given.get(o.point.id)!;
      return { ...r, point: o.point, reason: o.reason, contest: r.status === "disputed" ? `C${++n}` : null };
    });
    const settled = [
      ...(prev.settled ?? []),
      ...(prev.responses ?? []).filter((r) => r.contest && !m.declined.includes(r.contest)).map((r) => ({ evaluation: prev.id, contest: r.contest!, point: r.point, text: r.text })),
    ];
    return { previous: prev.id, responses, settled };
  }

  /** Where a finding of an evaluation points, in its code: "path:12-14", "path" or "whole change". */
  private whereIn(x: EvaluationSpec) {
    const parts = new Map(this.diffOf(x).files.flatMap((f) => f.parts.map((p) => [p.id, p] as const)));
    return (part: string | null, start: number | null = null, end: number | null = null) => {
      const p = part ? parts.get(part) : undefined;
      if (!p) return "whole change";
      const r = partRange(p);
      const [a, b] = start ? [start, end ?? start] : [r.start, r.end];
      return `${p.path}:${a}${b !== a ? `-${b}` : ""}${r.side === "old" && !start ? " (removed lines)" : ""}`;
    };
  }

  /** The earlier evaluations of the same branch against the same base that agents finished, oldest first; none for a detached HEAD. */
  earlier(e: EvaluationSpec): Evaluation[] {
    // A detached HEAD or a commit is no branch: two evaluations of "HEAD" may be about unrelated work.
    if (!g.revParse(this.root, `refs/heads/${e.head}`)) return [];
    return this.list()
      .filter((x) => x.id < e.id && x.head === e.head && x.base === e.base && x.agents.some((a) => a.status === "done" && a.result))
      .sort((a, b) => a.id - b.id);
  }

  /** What the earlier evaluations of this branch found, for the agents of this one. */
  prior(e: EvaluationSpec): PriorEvaluation[] {
    return this.earlier(e).map((x) => {
      const where = this.whereIn(x);
      const titles = new Map(x.manifest ? contextItems(x.manifest).map((i) => [i.item, i.title] as const) : []);
      return {
        id: x.id,
        headSha: x.headSha,
        createdAt: x.createdAt,
        summaries: x.agents.flatMap((a) => (a.status === "done" ? (a.result?.summary.filter((s) => a.criteria.includes(s.criterion)) ?? []) : [])),
        findings: allFindings(x).map((f) => ({ id: f.id, criterion: f.criterion, score: f.score, title: f.title, detail: f.detail, where: where(f.part, f.lineStart, f.lineEnd) })),
        partNotes: [...partNotes(x)].flatMap(([part, notes]) => notes.filter((n) => n.score < GOOD_SCORE && n.note).map((n) => ({ criterion: n.criterion, score: n.score, note: n.note, where: where(part) }))),
        items: [...contextNotes(x)].flatMap(([item, notes]) => notes.map((n) => ({ item, title: titles.get(item) ?? item, criterion: n.criterion, score: n.score, note: n.note }))),
      };
    });
  }

  /** Sets the reviewers of a prepared evaluation, once. */
  setAgents(id: number, agents: NewAgent[]): Evaluation {
    const e = this.get(id);
    if (e.agents.length) throw new LrError(`Evaluation #${id} already has its agents.`, 409);
    const spec = readJson<EvaluationSpec>(join(this.evalDir(id), "spec.json"))!;
    writeJson(join(this.evalDir(id), "spec.json"), { ...spec, agents: validateAgents(agents, e.criteria) });
    return this.get(id);
  }

  reviewer = (id: number, agent: string): Reviewer => ({
    agent,
    checkout: join(this.worktrees(), `${id}-${agent}`),
    prompt: join(this.evalDir(id), "agents", `${agent}.prompt.md`),
    result: join(this.evalDir(id), "agents", `${agent}.result.json`),
  });

  /**
   * Gets the reviewers that did not hand in their result ready: a checkout of the head each, and
   * the prompt that tells it what to evaluate and how to hand in its result (`submit` gives the
   * command it runs).
   */
  brief(id: number, submit: (agent: string) => string): Reviewer[] {
    this.sweep();
    const e = this.get(id);
    if (!e.agents.length) throw new LrError(`Evaluation #${id} has no agent yet: choose them first.`, 409);
    const { files, commits } = this.diffOf(e);
    const prior = this.prior(e);
    return e.agents
      .filter((a) => a.status !== "done")
      .map((a) => {
        const r = this.reviewer(id, a.id);
        if (existsSync(r.checkout)) {
          let valid = false;
          try {
            const repo = g.repoIdentity(r.checkout);
            valid = realpathSync(repo.root) === realpathSync(r.checkout) &&
              realpathSync(repo.common) === realpathSync(this.common) &&
              g.currentBranch(r.checkout) === null && g.revParse(r.checkout, "HEAD") === e.headSha;
          } catch (err) {
            if (!(err instanceof g.GitError)) throw err;
          }
          if (!valid) throw new LrError(`The reviewer checkout at ${r.checkout} is not a detached checkout of the expected commit. Move it aside and run lr brief again.`);
        } else {
          try {
            g.addWorktree(this.root, r.checkout, e.headSha);
          } catch (err) {
            throw new LrError(`Could not check out ${e.headSha.slice(0, 10)}: ${(err as Error).message}`);
          }
        }
        const prompt = buildPrompt(e, a, files, commits, { filesDir: this.filesDir(id), prior, checkout: r.checkout, resultFile: r.result, submit: submit(a.id) });
        writeFileSync(r.prompt, prompt);
        return r;
      });
  }

  /** Takes a reviewer's result: refused, with what to fix, unless it scores every part on each of its criteria. */
  submit(id: number, agent: string, text: string): Evaluation {
    const e = this.get(id);
    const a = e.agents.find((x) => x.id === agent);
    if (!a) throw new LrError(`Evaluation #${id} has no agent ${agent}.`, 404);
    if (a.status === "done") throw new LrError(`Agent ${agent} already handed in its result.`, 409);
    const ids = this.diffOf(e).files.flatMap((f) => f.parts.map((p) => p.id));
    let result: AgentResult;
    try {
      result = parseResult(extractJson(text), ids, a.criteria, e.manifest ?? null, e.criteria, e.responses ?? []);
    } catch (err) {
      throw new LrError(`The result is not valid: ${(err as Error).message}`);
    }
    const missing = missingScores(result, ids, a.criteria, e.manifest ?? null, e.criteria, e.responses ?? []);
    if (missing.length) throw new LrError(`The result is not complete:\n${missing.map((m) => `- ${m}`).join("\n")}`);
    try {
      writeJson(this.agentFile(id, agent), { status: "done", submittedAt: new Date().toISOString(), result } satisfies AgentRun, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new LrError(`Agent ${agent} already handed in its result.`, 409);
      throw err;
    }
    return this.get(id);
  }

  /**
   * Removes the checkouts of the reviewers that handed in their result, but the one lr runs in
   * (a reviewer runs lr submit from its checkout: a later owner command removes it).
   */
  sweep(): void {
    if (!existsSync(this.worktrees())) return;
    for (const name of readdirSync(this.worktrees())) {
      const m = /^(\d+)-(a\d+)$/.exec(name);
      const dir = join(this.worktrees(), name);
      if (!m || resolve(dir) === resolve(this.root)) continue;
      const a = this.find(Number(m[1]))?.agents.find((x) => x.id === m[2]);
      if (!a || a.status === "done") g.removeWorktree(this.root, dir);
    }
  }
}

export function validateAgents(agents: NewAgent[], defs: Criterion[]): AgentSpec[] {
  const ids = defs.map((d) => d.id);
  if (!Array.isArray(agents) || !agents.length) throw new LrError("Add at least one agent.");
  return agents.map((a, i) => {
    if (!RUNNERS.some((r) => r.id === a.runner)) throw new LrError(`Unknown agent runner: ${a.runner}`);
    const criteria = [...new Set(a.criteria ?? [])];
    if (!criteria.length) throw new LrError(`Agent ${i + 1} has no criterion to evaluate.`);
    for (const c of criteria) {
      if (!ids.includes(c)) throw new LrError(`Unknown criterion: ${c}. This evaluation's criteria: ${ids.join(", ")}.`);
    }
    const effort = a.effort?.trim() || null;
    if (effort && !EFFORTS[a.runner].includes(effort)) throw new LrError(`Unknown reasoning level for ${a.runner}: ${effort}. Known: ${EFFORTS[a.runner].join(", ")}.`);
    return { id: `a${i + 1}`, runner: a.runner, model: a.model?.trim() || null, effort, criteria: ids.filter((c) => criteria.includes(c)) };
  });
}

export type { Agent };
