// Evaluations: stored in the common git directory (shared by every worktree, never versioned),
// one folder per evaluation with its spec and one state file per agent, so that agents running
// at the same time never write the same file.

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { parseDiff } from "./diff.ts";
import { isGenerated } from "./generated.ts";
import * as g from "./git.ts";
import {
  CRITERION_IDS,
  EFFORTS,
  LrError,
  RUNNERS,
  type Agent,
  type AgentRun,
  type AgentSpec,
  type CriterionId,
  type Evaluation,
  type EvaluationSpec,
  type EvaluationView,
  type Manifest,
  type PriorEvaluation,
  type RunnerId,
} from "./model.ts";
import { contextItems, extOf, formatIssues, IMAGE_EXT, manifestPaths, mapPaths, validateManifest } from "./manifest.ts";
import { cutParts, partRange } from "./parts.ts";
import { contextNotes, findings as allFindings, GOOD_SCORE, partNotes, summarize } from "./scores.ts";
import { buildPrompt, parseResult, resultSchema } from "./prompt.ts";
import { DEFAULT_TIMEOUT_MS, type Launch } from "./runner.ts";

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
  /** The agents to run; none prepares the evaluation, for a human to choose them and start it. */
  agents?: NewAgent[];
  createdBy: string;
  /** The owner's manifest, as written (checked here). */
  manifest?: unknown;
  /** The folder the manifest's relative paths start from. */
  manifestDir?: string;
}

/** A file attached to a manifest is refused above this size. */
export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

/** A stored file's name: kept to what is safe in a URL and a path. */
export const STORED_NAME = /^[\w][\w.-]*$/;

export interface RunOptions {
  launch: Launch;
  /** Called after each change of an agent's state. */
  onChange?: () => void;
  timeoutMs?: number;
}

const IDLE: AgentRun = { status: "queued", startedAt: null, endedAt: null, pid: null, error: null, costUsd: null, result: null };

/** The runs of this process, to cancel them. */
const running = new Map<string, AbortController>();

function writeJson(file: string, data: unknown) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 1));
  renameSync(tmp, file);
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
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
  logFile = (id: number, agent: string) => join(this.evalDir(id), "agents", `${agent}.log`);
  /** The evaluation's page, next to its data (its links to files/ and agents/ are relative). */
  pageFile = (id: number) => join(this.evalDir(id), "index.html");
  /** Each agent's own checkout of the head: it may install, build and write there; it is removed after the agent. */
  private worktree = (id: number, agent: string) => join(this.common, "loopreview", "worktrees", `${id}-${agent}`);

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
    return { ...spec, agents: spec.agents.map((a) => ({ ...a, ...this.runState(id, a.id) })) };
  }

  get(id: number): Evaluation {
    const e = this.find(id);
    if (!e) throw new LrError(`Evaluation #${id} not found.`, 404);
    return e;
  }

  private runState(id: number, agent: string): AgentRun {
    const run = readJson<AgentRun>(this.agentFile(id, agent)) ?? IDLE;
    const active = run.status === "running" || run.status === "queued";
    const orphan = active && run.pid !== null && run.pid !== process.pid && !alive(run.pid);
    const lost = active && run.pid === process.pid && !running.has(`${this.dir}:${id}:${agent}`);
    if (orphan || lost) return { ...run, status: "failed", error: "Interrupted: the lr process that ran this agent stopped." };
    return run;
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
    const agents = input.agents?.length ? validateAgents(input.agents) : [];
    if (input.manifest === undefined || input.manifest === null)
      throw new LrError("A manifest is required: at least one proof that the change works (see lr help manifest).");
    const manifest = this.checkManifest(input.manifest, input.manifestDir ?? this.root);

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
      manifest: this.storeManifest(id, manifest.manifest, manifest.sources),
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
      return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
    };
    for (const p of manifestPaths(manifest)) {
      const file = isAbsolute(p) ? resolve(p) : resolve(dir, p);
      if (!inside(file, dir) && !inside(file, this.root))
        throw new LrError(`The manifest may only attach files of the repository or of its own folder: ${p}`);
      if (!existsSync(file) || !statSync(file).isFile()) throw new LrError(`The manifest points at a file that does not exist: ${p} (looked for ${file})`);
      if (statSync(file).size > ATTACHMENT_MAX_BYTES) throw new LrError(`${p} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB.`);
      sources.set(p, file);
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
      const parts = new Map(this.diffOf(x).files.flatMap((f) => f.parts.map((p) => [p.id, p] as const)));
      const where = (part: string | null, start: number | null = null, end: number | null = null) => {
        const p = part ? parts.get(part) : undefined;
        if (!p) return "whole change";
        const r = partRange(p);
        const [a, b] = start ? [start, end ?? start] : [r.start, r.end];
        return `${p.path}:${a}${b !== a ? `-${b}` : ""}${r.side === "old" && !start ? " (removed lines)" : ""}`;
      };
      const titles = new Map(x.manifest ? contextItems(x.manifest).map((i) => [i.item, i.title] as const) : []);
      return {
        id: x.id,
        headSha: x.headSha,
        createdAt: x.createdAt,
        summaries: x.agents.flatMap((a) => (a.status === "done" ? (a.result?.summary.filter((s) => a.criteria.includes(s.criterion)) ?? []) : [])),
        findings: allFindings(x).map((f) => ({ criterion: f.criterion, score: f.score, title: f.title, detail: f.detail, where: where(f.part, f.lineStart, f.lineEnd) })),
        partNotes: [...partNotes(x)].flatMap(([part, notes]) => notes.filter((n) => n.score < GOOD_SCORE && n.note).map((n) => ({ criterion: n.criterion, score: n.score, note: n.note, where: where(part) }))),
        items: [...contextNotes(x)].flatMap(([item, notes]) => notes.map((n) => ({ item, title: titles.get(item) ?? item, criterion: n.criterion, score: n.score, note: n.note }))),
      };
    });
  }

  /** Runs the agents (all by default) at the same time, and resolves once they all ended. */
  /** Sets the agents of a prepared evaluation, before it runs. */
  setAgents(id: number, agents: NewAgent[]): Evaluation {
    const e = this.get(id);
    if (e.agents.length) throw new LrError(`Evaluation #${id} already has its agents.`, 409);
    const spec = readJson<EvaluationSpec>(join(this.evalDir(id), "spec.json"))!;
    writeJson(join(this.evalDir(id), "spec.json"), { ...spec, agents: validateAgents(agents) });
    return this.get(id);
  }

  async run(id: number, opts: RunOptions, only?: string[]): Promise<Evaluation> {
    const e = this.get(id);
    if (!e.agents.length) throw new LrError(`Evaluation #${id} has no agent yet: choose them first.`, 409);
    const agents = e.agents.filter((a) => !only || only.includes(a.id));
    const busy = agents.find((a) => a.status === "running" || a.status === "queued");
    if (busy && only) throw new LrError(`Agent ${busy.id} is already running.`, 409);
    const controllers = agents.map((a) => {
      const c = new AbortController();
      running.set(`${this.dir}:${id}:${a.id}`, c);
      return c;
    });
    for (const a of agents) {
      writeJson(this.agentFile(id, a.id), { ...IDLE, pid: process.pid });
      writeFileSync(this.logFile(id, a.id), "");
    }
    opts.onChange?.();
    const { files, commits } = this.diffOf(e);
    const prior = this.prior(e);
    await Promise.all(agents.map((a, i) => this.runAgent(e, a, files, commits, prior, controllers[i]!, opts)));
    return this.get(id);
  }

  private async runAgent(
    e: Evaluation,
    a: AgentSpec,
    files: EvaluationView["files"],
    commits: EvaluationView["commits"],
    prior: PriorEvaluation[],
    controller: AbortController,
    opts: RunOptions,
  ) {
    const key = `${this.dir}:${e.id}:${a.id}`;
    const startedAt = new Date().toISOString();
    writeJson(this.agentFile(e.id, a.id), { ...IDLE, status: "running", startedAt, pid: process.pid });
    opts.onChange?.();
    const workDir = join(this.evalDir(e.id), "agents", `${a.id}.work`);
    mkdirSync(workDir, { recursive: true });
    const log = (text: string) => {
      try {
        appendFileSync(this.logFile(e.id, a.id), text);
      } catch {}
    };
    const tree = this.worktree(e.id, a.id);
    try {
      try {
        g.addWorktree(this.root, tree, e.headSha);
      } catch (err) {
        throw new Error(`Could not check out ${e.headSha.slice(0, 10)}: ${(err as Error).message}`);
      }
      const prompt = buildPrompt(e, a, files, commits, this.filesDir(e.id), prior);
      const stored = e.manifest ? manifestPaths(e.manifest).map((name) => join(this.filesDir(e.id), name)) : [];
      const res = await opts.launch({
        runner: a.runner,
        model: a.model,
        effort: a.effort ?? null,
        cwd: tree,
        attachments: stored.length ? this.filesDir(e.id) : null,
        images: stored.filter((f) => IMAGE_EXT.includes(extOf(f))),
        prompt,
        schema: resultSchema(a.criteria),
        workDir,
        log,
        signal: controller.signal,
        timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
      const ids = files.flatMap((f) => f.parts.map((p) => p.id));
      const result = parseResult(res.output, ids, a.criteria, e.manifest ?? null);
      this.finish(e.id, a, { status: "done", startedAt, result, costUsd: res.costUsd });
    } catch (err) {
      const cancelled = controller.signal.aborted;
      log(`\n${(err as Error).message}\n`);
      this.finish(e.id, a, { status: cancelled ? "cancelled" : "failed", startedAt, error: cancelled ? null : (err as Error).message });
    } finally {
      running.delete(key);
      g.removeWorktree(this.root, tree);
      rmSync(workDir, { recursive: true, force: true });
      opts.onChange?.();
    }
  }

  private finish(id: number, a: AgentSpec, run: Partial<AgentRun>) {
    writeJson(this.agentFile(id, a.id), { ...IDLE, pid: process.pid, ...run, endedAt: new Date().toISOString() });
  }

  /** Stops an agent run by this process. */
  cancel(id: number, agent: string): void {
    const a = this.get(id).agents.find((x) => x.id === agent);
    if (!a) throw new LrError(`Agent ${agent} not found.`, 404);
    const c = running.get(`${this.dir}:${id}:${agent}`);
    if (c) return c.abort();
    if (a.status === "running" || a.status === "queued")
      throw new LrError(`Agent ${agent} runs in another lr process (pid ${a.pid}): stop it there.`, 409);
  }

  log(id: number, agent: string): string {
    try {
      return readFileSync(this.logFile(id, agent), "utf8");
    } catch {
      return "";
    }
  }
}

/** Cancels every agent this process runs (when lr stops). */
export function cancelAll(): void {
  for (const c of running.values()) c.abort();
}

export function validateAgents(agents: NewAgent[]): AgentSpec[] {
  if (!Array.isArray(agents) || !agents.length) throw new LrError("Add at least one agent.");
  return agents.map((a, i) => {
    if (!RUNNERS.some((r) => r.id === a.runner)) throw new LrError(`Unknown agent runner: ${a.runner}`);
    const criteria = [...new Set(a.criteria ?? [])];
    if (!criteria.length) throw new LrError(`Agent ${i + 1} has no criterion to evaluate.`);
    for (const c of criteria) {
      if (!CRITERION_IDS.includes(c)) throw new LrError(`Unknown criterion: ${c}`);
    }
    const effort = a.effort?.trim() || null;
    if (effort && !EFFORTS[a.runner].includes(effort)) throw new LrError(`Unknown reasoning level for ${a.runner}: ${effort}. Known: ${EFFORTS[a.runner].join(", ")}.`);
    return { id: `a${i + 1}`, runner: a.runner, model: a.model?.trim() || null, effort, criteria: CRITERION_IDS.filter((c) => criteria.includes(c)) };
  });
}

export type { Agent };
