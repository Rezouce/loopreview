// Evaluations: stored in the common git directory (shared by every worktree, never versioned),
// one folder per evaluation with its spec and one state file per agent, so that agents running
// at the same time never write the same file.

import { randomUUID } from "node:crypto";
import { closeSync, copyFileSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { parseDiff } from "./diff.ts";
import { isGenerated } from "./generated.ts";
import * as g from "./git.ts";
import {
  DEFAULT_CRITERIA,
  EFFORTS,
  ACCEPTANCE,
  ACCEPTANCE_CRITERION,
  LrError,
  RUNNERS,
  type AgentResult,
  type AgentRun,
  type AgentSpec,
  type Criterion,
  type CriterionId,
  type Evaluation,
  type EvaluationSpec,
  type EvaluationView,
  type EvalFile,
  type FileDiff,
  type Manifest,
  type ManifestEvidence,
  type RoundPoint,
  type PriorAcceptance,
  type RunnerId,
  type EvidenceRun,
  type Side,
} from "./model.ts";
import { formatIssues, manifestPaths, mapPaths, MEDIA_EXT, extOf, provedTexts, requestText, validateManifest } from "./manifest.ts";
import { branchName, resolveRound, roundPoints } from "./rounds.ts";
import { acceptanceAgents, acceptanceRuns, reviewers, summarize } from "./scores.ts";
import { buildPrompt, extractJson, resultIssues, parseResult } from "./prompt.ts";
import type { CodeSource } from "./extracts.ts";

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
  /** The criteria the reviewers may score (LoopReview's own by default), or how to read them from the base commit the diff starts from. */
  criteria?: Criterion[] | ((baseTip: string) => Criterion[]);
  /** The reviewers; none prepares the evaluation, for the user to choose them. */
  agents?: NewAgent[];
  createdBy: string;
  /** The owner's manifest, as written (checked here). */
  manifest?: unknown;
  /** The folder the manifest's relative paths start from. */
  manifestDir?: string;
  /** A new round 1: a fresh start that does not answer the previous round, when the user asks for one. */
  fresh?: boolean;
  /** A round of Acceptance's own loop after a detailed review: Acceptance alone, with no earlier result shown. */
  acceptanceLoop?: boolean;
}

/** A file attached to a manifest is refused above this size. */
export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

/** A stored file's name: kept to what is safe in a URL and a path. */
export const STORED_NAME = /^[\w][\w.-]*$/;

/** A file the manifest attaches, as it was checked: inside the allowed folders, and not too large. */
interface Attachment {
  path: string;
  source: string;
  dev: bigint;
  ino: bigint;
}

/** Reads an attachment through one descriptor, refused unless it is still the file that was checked. */
function readAttachment(a: Attachment): Buffer {
  const fd = openSync(a.source, "r");
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.dev !== a.dev || st.ino !== a.ino) throw new LrError(`${a.path} changed while it was being attached: run lr prepare again.`);
    if (st.size > ATTACHMENT_MAX_BYTES) throw new LrError(`${a.path} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB.`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Where a reviewer works, what it reads and where it writes its result. */
export interface Reviewer {
  agent: string;
  /**
   * Its checkout of the head. Each reviewer slot (Acceptance, then the others by their place among
   * the round's reviewers) keeps one for all the rounds of a branch, cleaned and moved to each new head.
   */
  checkout: string;
  /**
   * The commit of a checkout an earlier reviewer had, before lr moved it: what git ignores
   * (installed dependencies, builds) is still there.
   */
  reusedFrom?: string;
  prompt: string;
  result: string;
}

const WAITING: AgentRun = { status: "waiting", submittedAt: null, result: null };

/** Writes JSON atomically: readers never see half a file, and two writers never share a temporary file. */
export function writeJson(file: string, data: unknown, exclusive = false) {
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
    if (!e) throw new LrError(`Evaluation #${id} not found.`);
    return e;
  }

  private runState(id: number, agent: string): AgentRun {
    return readJson<AgentRun>(this.agentFile(id, agent)) ?? WAITING;
  }

  view(id: number): EvaluationView {
    const evaluation = this.get(id);
    return { evaluation, ...this.diffOf(evaluation), earlier: this.earlier(evaluation).map(summarize), points: this.points(evaluation) };
  }

  /** The points of an evaluation's round, numbered, with their numbers in the round before (see rounds.ts); null while reviewers are at work. */
  points(e: Evaluation): RoundPoint[] | null {
    const prev = e.previous != null ? this.find(e.previous) : null;
    return roundPoints(e, prev ? roundPoints(prev) : null);
  }

  /** The files the change touches: stored at creation, with its commits. */
  private diffOf(spec: EvaluationSpec): Pick<EvaluationView, "files" | "commits"> {
    const file = join(this.evalDir(spec.id), "diff.json");
    const stored = readJson<Pick<EvaluationView, "files" | "commits">>(file);
    if (stored) return stored;
    const files = parseDiff(g.diff(this.root, spec.baseSha, spec.headSha)).map(fileOfDiff);
    const commits = g.commitsBetween(this.root, spec.baseSha, spec.headSha);
    writeJson(file, { files, commits });
    return { files, commits };
  }

  /**
   * Where lr reads the code of a location: the files of the change's base and head, each read once,
   * and its diff for the marks. `checkout` is where a reviewer's absolute paths start.
   */
  code(spec: Pick<EvaluationSpec, "baseSha" | "headSha">, checkout?: string): CodeSource {
    const root = this.root;
    const shaOf = (side: Side) => (side === "base" ? spec.baseSha : spec.headSha);
    const tracked = new Map<string, Set<string>>();
    const texts = new Map<string, string | null>();
    let diff: FileDiff[] | null = null;
    return {
      commit: shaOf,
      checkout,
      get diff() {
        return (diff ??= parseDiff(g.diff(root, spec.baseSha, spec.headSha)));
      },
      read(path, side) {
        const sha = shaOf(side);
        if (!tracked.has(sha)) tracked.set(sha, g.trackedPaths(root, sha));
        if (!tracked.get(sha)!.has(path)) return null;
        const key = `${sha}:${path}`;
        if (!texts.has(key)) texts.set(key, g.fileAt(root, sha, path));
        return texts.get(key)!;
      },
    };
  }

  create(input: NewEvaluation): Evaluation {
    const base = input.base.trim();
    const head = input.head.trim();
    const headSha = g.revParse(this.root, head);
    if (!headSha) throw new LrError(`Unknown branch or commit: ${head}`);
    const ref = g.resolveBase(this.root, base);
    if (!g.revParse(this.root, ref)) throw new LrError(`Unknown branch or commit: ${base}`);
    // The base is resolved once: the diff starts from it, and the policy is read from it.
    const picked = g.pickBase(this.root, ref, headSha);
    if (!picked) throw new LrError(`${head} and ${base} share no history.`);
    const baseSha = picked.sha;
    if (baseSha === headSha) throw new LrError(`${head} has no change compared to ${base}.`);
    // Acceptance comes with every evaluation, before the criteria of the policy.
    const policy = typeof input.criteria === "function" ? input.criteria(picked.tip) : (input.criteria ?? DEFAULT_CRITERIA);
    const criteria = [ACCEPTANCE_CRITERION, ...policy.filter((c) => c.id !== ACCEPTANCE)];
    const agents = input.agents?.length ? validateAgents(input.agents, criteria) : [];
    if (input.manifest === undefined || input.manifest === null)
      throw new LrError("A manifest is required: the intent, the acceptance criteria, the invariants, the decisions and the evidence (see lr help manifest).");
    const manifest = this.checkManifest(input.manifest, input.manifestDir ?? this.root);
    const round = resolveRound(this.previous(head, base), manifest.manifest, input.fresh ?? false, this.code({ baseSha, headSha }));
    const reviewed = this.lastReviewed(head, base, input.fresh ?? false);
    if (input.acceptanceLoop && !reviewed) throw new LrError("--acceptance-loop is for a round after a detailed review: before the first one, every round runs Acceptance alone already.");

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
      intent: input.intent?.trim() || requestText(manifest.manifest.intent),
      createdAt: new Date().toISOString(),
      createdBy: input.createdBy,
      agents,
      criteria,
      manifest: this.storeManifest(id, manifest.manifest, manifest.sources),
      ...round,
      ...(input.fresh ? { fresh: true } : {}),
    };
    const carried = input.fresh ? [] : this.carryRuns(id, headSha, spec.manifest!, round.previous ?? null);
    if (carried.length) spec.carried = carried;
    if (reviewed) spec.reviewedBefore = reviewed.id;
    if (input.acceptanceLoop) spec.acceptanceLoop = true;
    const prior = reviewed && !input.acceptanceLoop ? this.priorAcceptance(spec) : null;
    if (prior) spec.priorAcceptance = prior;
    mkdirSync(join(this.evalDir(id), "agents"));
    this.diffOf(spec);
    writeJson(join(this.evalDir(id), "spec.json"), spec);
    return this.get(id);
  }

  /**
   * The evidence Acceptance need not run again: that which passed in the previous round, on
   * this same commit, and that the owner did not change since. Their screenshots come along.
   */
  private carryRuns(id: number, headSha: string, m: Manifest, previous: number | null): EvidenceRun[] {
    if (previous === null) return [];
    const prev = this.get(previous);
    if (prev.headSha !== headSha || !prev.manifest) return [];
    const runs = acceptanceRuns(prev);
    const content = (evalId: number, name: string) => readFileSync(join(this.filesDir(evalId), name)).toString("base64");
    const unchanged = (a: ManifestEvidence, b: ManifestEvidence) => {
      const sameClaims = a.proves.join(" ") === b.proves.join(" ") && provedTexts(prev.manifest!, a).join("\n") === provedTexts(m, b).join("\n");
      const sameSteps = a.how === b.how && a.expect === b.expect;
      const sameFiles = a.files.length === b.files.length && a.files.every((f, i) => f === b.files[i] && content(previous, f) === content(id, b.files[i]!));
      return sameClaims && sameSteps && sameFiles;
    };
    return m.evidence.flatMap((x) => {
      const before = prev.manifest!.evidence.find((b) => b.id === x.id);
      const run = runs.get(x.id);
      if (!before || !unchanged(before, x) || run?.result !== "pass") return [];
      return [this.copyRun(previous, id, run)];
    });
  }

  /** A run of Acceptance in another evaluation, its screenshots copied into this one, their names prefixed when given. */
  private copyRun(from: number, to: number, run: EvidenceRun, prefix = ""): EvidenceRun {
    return {
      ...run,
      media: run.media.map((name) => {
        mkdirSync(this.filesDir(to), { recursive: true });
        copyFileSync(join(this.filesDir(from), name), join(this.filesDir(to), prefix + name));
        return prefix + name;
      }),
    };
  }

  /**
   * Acceptance's latest result among the earlier rounds of the branch, for the page and lr show
   * of a round of the detailed review, which runs none until its series ends. Its screenshots are
   * copied into this evaluation under new names.
   */
  private priorAcceptance(spec: EvaluationSpec): PriorAcceptance | null {
    const last = this.earlier(spec).findLast((x) => {
      const a = acceptanceAgents(x);
      return a.length > 0 && a.every((y) => y.status === "done");
    });
    if (!last) return null;
    const moved = (r: EvidenceRun): EvidenceRun => this.copyRun(last.id, spec.id, r, `prior-${last.id}-`);
    const agents = acceptanceAgents(last).map((a) => ({ ...a, result: a.result && { ...a.result, runs: a.result.runs?.map(moved) } }));
    return { from: last.id, agents, ...(last.carried?.length ? { carried: last.carried.map(moved) } : {}) };
  }

  private checkManifest(raw: unknown, dir: string): { manifest: Manifest; sources: Map<string, Attachment> } {
    const { manifest, issues } = validateManifest(raw);
    if (!manifest) throw new LrError(`The manifest is not valid:
${formatIssues(issues)}
lr help manifest gives the format, with an example.`);
    const sources = new Map<string, Attachment>();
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
      const st = statSync(source, { bigint: true });
      if (st.size > ATTACHMENT_MAX_BYTES) throw new LrError(`${p} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB.`);
      sources.set(p, { path: p, source, dev: st.dev, ino: st.ino });
    }
    return { manifest, sources };
  }

  /** Copies the manifest's files into the evaluation, so that it keeps them whatever happens to the originals. */
  private storeManifest(id: number, m: Manifest, sources: Map<string, Attachment>): Manifest {
    const dir = this.filesDir(id);
    const names = new Map<string, string>();
    const taken = new Set<string>();
    for (const [p, file] of sources) {
      const name = freeNameIgnoringCase(basename(file.source).replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "") || "file", taken);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, name), readAttachment(file));
      names.set(p, name);
    }
    const stored = mapPaths(m, (p) => names.get(p) ?? p);
    return { ...stored, evidence: stored.evidence.map((x, i) => (x.files.length ? { ...x, givenPaths: m.evidence[i]!.files } : x)) };
  }

  filesDir = (id: number) => join(this.evalDir(id), "files");

  /** A file stored with an evaluation's manifest. */
  file(id: number, name: string): string {
    const file = join(this.filesDir(id), name);
    if (!STORED_NAME.test(name) || !existsSync(file)) throw new LrError("File not found.");
    return file;
  }

  /**
   * The evaluations of a branch against a target, oldest first, from its latest fresh start
   * on (the rounds before it are left behind). None for a detached HEAD, whose evaluations may be
   * unrelated work.
   */
  private history(head: string, base: string, before: number): Evaluation[] {
    if (!g.revParse(this.root, `refs/heads/${head}`)) return [];
    const all = this.ofHead(head, base).filter((x) => x.id < before);
    return all.slice(Math.max(0, all.findLastIndex((x) => x.fresh)));
  }

  /** Every evaluation of a head against a target, oldest first, however the target is spelled. */
  private ofHead(head: string, base: string): Evaluation[] {
    const target = branchName(base);
    return this.list()
      .filter((x) => x.head === head && branchName(x.base) === target)
      .sort((a, b) => a.id - b.id);
  }

  /** The previous round of a branch: its latest evaluation whose reviewers all handed in their result. */
  previous(head: string, base: string, before = Number.MAX_SAFE_INTEGER): Evaluation | null {
    return this.history(head, base, before).findLast((x) => x.agents.length > 0 && x.agents.every((a) => a.status === "done")) ?? null;
  }

  /** The earlier evaluations of the branch that agents finished, oldest first: none for a fresh start. */
  earlier(e: EvaluationSpec): Evaluation[] {
    if (e.fresh) return [];
    return this.history(e.head, e.base, e.id).filter((x) => x.agents.some((a) => a.status === "done" && a.result));
  }

  /**
   * The latest earlier round of the branch whose detailed review ran (a reviewer of it handed in),
   * since its first or fresh round: from then on, rounds run their reviewers without Acceptance.
   */
  private lastReviewed(head: string, base: string, fresh: boolean): Evaluation | null {
    if (fresh) return null;
    return this.history(head, base, Number.MAX_SAFE_INTEGER).findLast((x) => reviewers(x).some((a) => a.status === "done" && a.result)) ?? null;
  }

  /**
   * Adds reviewers to a prepared evaluation, in waves: until the branch had a detailed review,
   * Acceptance alone first, then, once it has handed in, the reviewers of the other criteria. From
   * then on a round runs the reviewers without Acceptance, which runs once when a series of rounds
   * ends, in a wave of its own after them. A wave waits for the one before it, and two lr brief at
   * the same time cannot both add one.
   */
  setAgents(id: number, agents: NewAgent[]): Evaluation {
    const e = this.get(id);
    const chosen = validateAgents(agents, e.criteria, e.agents.length);
    const acceptance = chosen.some((a) => a.criteria.includes(ACCEPTANCE));
    if (e.agents.some((a) => a.status !== "done")) throw new LrError(`Evaluation #${id} has reviewers still at work: wait for their results first.`);
    if (acceptance && chosen.length > 1) throw new LrError("Acceptance runs alone, apart from the other criteria: brief it on its own.");
    const hasAcceptance = e.criteria.some((c) => c.id === ACCEPTANCE);
    if (!acceptance && e.acceptanceLoop)
      throw new LrError(`Evaluation #${id} is a round of Acceptance's own loop (lr prepare --acceptance-loop): it runs Acceptance alone. Its reviewers run in the next round of the detailed review, prepared without --acceptance-loop.`);
    if (!acceptance && hasAcceptance && !acceptanceAgents(e).length && !e.reviewedBefore)
      throw new LrError(`Acceptance comes first: run it (lr brief ${id} --acceptance), show the user its verdict, and run the other criteria once they say it is fine.`);
    const taken = new Set(e.agents.flatMap((a) => a.criteria));
    const again = chosen.flatMap((a) => a.criteria).filter((c) => taken.has(c));
    if (again.length) throw new LrError(`Evaluation #${id} already evaluated ${[...new Set(again)].join(", ")}: for another look at a newer commit, run lr prepare again.`);
    try {
      writeJson(join(this.evalDir(id), "agents", `wave-${e.agents.length}.json`), chosen, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new LrError(`Evaluation #${id} got its reviewers from another lr brief meanwhile: run lr brief ${id} to see them.`);
      throw err;
    }
    const spec = readJson<EvaluationSpec>(join(this.evalDir(id), "spec.json"))!;
    writeJson(join(this.evalDir(id), "spec.json"), { ...spec, agents: [...spec.agents, ...chosen] });
    return this.get(id);
  }

  /**
   * The first evaluation of a branch's rounds, back along the rounds each one answered: each
   * reviewer slot keeps one checkout from it on, even once the branch is deleted.
   */
  private roundsStart(e: Evaluation): number {
    let start = e;
    for (let prev = e.previous; prev != null; prev = start.previous) {
      const x = this.find(prev);
      if (!x) break;
      start = x;
    }
    return start.id;
  }

  /** A reviewer's slot: `acceptance`, else `r<n>` for the n-th other reviewer of its evaluation. */
  private slot(e: Evaluation, agent: string): string {
    const a = e.agents.find((x) => x.id === agent);
    if (!a) throw new LrError(`Evaluation #${e.id} has no agent ${agent}.`);
    if (a.criteria.includes(ACCEPTANCE)) return "acceptance";
    return `r${e.agents.filter((x) => !x.criteria.includes(ACCEPTANCE)).indexOf(a) + 1}`;
  }

  reviewer = (id: number, agent: string): Reviewer => {
    const e = this.get(id);
    return {
      agent,
      checkout: join(this.worktrees(), `${this.roundsStart(e)}-${this.slot(e, agent)}`),
    prompt: join(this.evalDir(id), "agents", `${agent}.prompt.md`),
      result: join(this.evalDir(id), "agents", `${agent}.result.json`),
    };
  };

  /**
   * Gets the reviewers that did not hand in their result ready: a checkout of the head each, and
   * the prompt that tells it what to evaluate and how to hand in its result (`submit` gives the
   * command it runs).
   */
  brief(id: number, submit: (agent: string) => string): Reviewer[] {
    this.sweep();
    const e = this.get(id);
    if (!e.agents.length) throw new LrError(`Evaluation #${id} has no agent yet: choose them first.`);
    const { files } = this.diffOf(e);
    return e.agents
      .filter((a) => a.status !== "done")
      .map((a) => {
        const r = this.reviewer(id, a.id);
        const owner = { evaluation: id, agent: a.id };
        if (existsSync(r.checkout)) {
          let held: CheckoutOwner | null = null;
          let valid = false;
          try {
            const repo = g.repoIdentity(r.checkout);
            valid = realpathSync(repo.root) === realpathSync(r.checkout) && realpathSync(repo.common) === realpathSync(this.common);
            held = valid ? checkoutOwner(r.checkout) : null;
          } catch (err) {
            if (!(err instanceof g.GitError)) throw err;
            valid = false;
          }
          if (valid && held && held.evaluation > id) {
            throw new LrError(`The reviewer checkout at ${r.checkout} went to evaluation #${held.evaluation}, a later round: brief that one instead.`);
          }
          if (valid && !sameOwner(held, owner)) {
            // An earlier reviewer's: moving it detaches it, even from a branch that reviewer left it on.
            try {
              const from = g.revParse(r.checkout, "HEAD") ?? e.headSha;
              g.moveWorktree(r.checkout, e.headSha);
              setCheckoutOwner(r.checkout, { ...owner, from });
              r.reusedFrom = from;
            } catch (err) {
              if (!(err instanceof g.GitError)) throw err;
              throw new LrError(`Could not clean the reviewer checkout at ${r.checkout} and move it to ${e.headSha.slice(0, 10)}: ${err.message.trim()}\nFix what git says (a process still using a file, a leftover lock) and run lr brief again: the checkout keeps what it installed.`);
            }
          } else if (valid) {
            try {
              valid = g.currentBranch(r.checkout) === null && g.revParse(r.checkout, "HEAD") === e.headSha;
            } catch (err) {
              if (!(err instanceof g.GitError)) throw err;
              valid = false;
            }
            r.reusedFrom = held?.from ?? undefined;
          }
          if (!valid) throw new LrError(`The reviewer checkout at ${r.checkout} is not a detached checkout of the expected commit. Move it aside and run lr brief again.`);
        } else {
          try {
            g.addWorktree(this.root, r.checkout, e.headSha);
          } catch (err) {
            throw new LrError(`Could not check out ${e.headSha.slice(0, 10)}: ${(err as Error).message}`);
          }
          setCheckoutOwner(r.checkout, { ...owner, from: null });
        }
        const prompt = buildPrompt(e, a, files, { filesDir: this.filesDir(id), checkout: r.checkout, resultFile: r.result, submit: submit(a.id), reusedFrom: r.reusedFrom });
        writeFileSync(r.prompt, prompt);
        return r;
      });
  }

  submit(id: number, agent: string, text: string): Evaluation {
    const e = this.get(id);
    const a = e.agents.find((x) => x.id === agent);
    if (!a) throw new LrError(`Evaluation #${id} has no agent ${agent}.`);
    if (a.status === "done") throw new LrError(`Agent ${agent} already handed in its result.`);
    const checkout = this.reviewer(id, agent).checkout;
    const holder = existsSync(checkout) ? checkoutOwner(checkout) : null;
    if (holder && !sameOwner(holder, { evaluation: id, agent })) {
      throw new LrError(`Your checkout went to reviewer ${holder.agent} of evaluation #${holder.evaluation}, a later round: your result can no longer be taken.`);
    }
    let result: AgentResult;
    try {
      result = parseResult(extractJson(text), this.code(e, checkout), a.criteria, e.manifest ?? null, e.criteria, e.responses ?? []);
    } catch (err) {
      throw new LrError(`The result is not valid: ${(err as Error).message}`);
    }
    const issues = resultIssues(result, a.criteria, e.manifest ?? null, e.criteria, e.responses ?? [], (e.carried ?? []).map((c) => c.evidence));
    if (issues.length) throw new LrError(`The result is not complete:\n${issues.map((m) => `- ${m}`).join("\n")}`);
    if (result.runs?.length) result = { ...result, runs: this.storeRunMedia(id, agent, result.runs) };
    try {
      writeJson(this.agentFile(id, agent), { status: "done", submittedAt: new Date().toISOString(), result } satisfies AgentRun, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new LrError(`Agent ${agent} already handed in its result.`);
      throw err;
    }
    return this.get(id);
  }

  /**
   * Copies the screenshots Acceptance took while running the evidence into the evaluation,
   * as it does the manifest's files: the page shows them, and the next reviewer of the slot gets the checkout cleaned.
   * Only files of that checkout are taken.
   */
  private storeRunMedia(id: number, agent: string, runs: EvidenceRun[]): EvidenceRun[] {
    const checkout = this.reviewer(id, agent).checkout;
    const root = existsSync(checkout) ? realpathSync(checkout) : null;
    let n = 0;
    return runs.map((run) => ({
      ...run,
      media: run.media.map((p) => {
        if (!MEDIA_EXT.includes(extOf(p))) throw new LrError(`The run of ${run.evidence} gives ${p}, which is no image or video (${MEDIA_EXT.join(", ")}).`);
        if (!root) throw new LrError(`The reviewer's checkout ${checkout} is gone: its screenshots cannot be taken. Run lr brief ${id} again.`);
        const file = isAbsolute(p) ? resolve(p) : resolve(root, p);
        if (!existsSync(file) || !statSync(file).isFile()) throw new LrError(`The run of ${run.evidence} gives a file that does not exist: ${p} (looked for ${file}).`);
        const source = realpathSync(file);
        const rel = relative(root, source);
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new LrError(`The run of ${run.evidence} gives a file outside your checkout: ${p}. Save screenshots under .lr-runs/ in it.`);
        const st = statSync(source, { bigint: true });
        if (st.size > ATTACHMENT_MAX_BYTES) throw new LrError(`${p} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB.`);
        // The runs carried from the previous round keep their names in the same folder: a new one takes the next free number.
        const base = basename(source).replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "") || "media";
        let name = `${agent}-run-${++n}-${base}`;
        while (existsSync(join(this.filesDir(id), name))) name = `${agent}-run-${++n}-${base}`;
        mkdirSync(this.filesDir(id), { recursive: true });
        writeFileSync(join(this.filesDir(id), name), readAttachment({ path: p, source, dev: st.dev, ino: st.ino }));
        return name;
      }),
    }));
  }

  /**
   * Whether a checkout's reviewer has not handed in yet, in an evaluation no later one replaced:
   * a later evaluation of its branch or of its rounds, or of its very commit when its head is no local branch.
   */
  private atWork(dir: string): boolean {
    const holder = checkoutOwner(dir);
    const e = holder ? this.find(holder.evaluation) : null;
    if (!e || e.agents.find((a) => a.id === holder!.agent)?.status === "done") return false;
    const branch = g.revParse(this.root, `refs/heads/${e.head}`) !== null;
    return !this.ofHead(e.head, e.base).some((x) => x.id > e.id && (branch || x.headSha === e.headSha || this.roundsStart(x) === this.roundsStart(e)));
  }

  /**
   * Removes the reviewers' checkouts whose rounds are no longer the branch's latest (a fresh start,
   * a branch gone, a head that is no local branch), but the one lr runs in (a reviewer runs lr
   * submit from its checkout: a later owner command removes it), and one whose reviewer is still at
   * work. Each slot's checkout lasts for all the rounds of a branch.
   */
  sweep(): void {
    if (!existsSync(this.worktrees())) return;
    for (const name of readdirSync(this.worktrees())) {
      const dir = join(this.worktrees(), name);
      if (resolve(dir) === resolve(this.root)) continue;
      const m = /^(\d+)-(acceptance|r\d+)$/.exec(name);
      if (!m) continue;
      const start = this.find(Number(m[1]));
      const latest = start ? this.history(start.head, start.base, Number.MAX_SAFE_INTEGER).at(-1) : undefined;
      if (latest && this.roundsStart(latest) === start!.id) continue;
      if (this.atWork(dir)) continue;
      g.removeWorktree(this.root, dir);
    }
  }
}

/** The reviewer a checkout was last briefed for, and the commit it was at before (null when it was new). */
interface CheckoutOwner {
  evaluation: number;
  agent: string;
  from: string | null;
}

function sameOwner(held: CheckoutOwner | null, reviewer: { evaluation: number; agent: string }): boolean {
  return held?.evaluation === reviewer.evaluation && held.agent === reviewer.agent;
}

/** Kept in the checkout's git directory: it goes with the checkout. */
function ownerFile(checkout: string): string {
  return join(g.git(checkout, ["rev-parse", "--absolute-git-dir"]).trim(), "lr-owner.json");
}

function checkoutOwner(checkout: string): CheckoutOwner | null {
  try {
    return readJson<CheckoutOwner>(ownerFile(checkout));
  } catch (err) {
    if (err instanceof g.GitError) return null;
    throw err;
  }
}

function setCheckoutOwner(checkout: string, owner: CheckoutOwner): void {
  writeJson(ownerFile(checkout), owner);
}

/** Checks the reviewers chosen; their ids follow those of the `from` reviewers the evaluation has already. */
export function validateAgents(agents: NewAgent[], defs: Criterion[], from = 0): AgentSpec[] {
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
    if (criteria.includes(ACCEPTANCE) && criteria.length > 1) throw new LrError("Acceptance runs alone, apart from the other criteria: give it an agent of its own.");
    return { id: `a${from + i + 1}`, runner: a.runner, model: a.model?.trim() || null, effort, criteria: ids.filter((c) => criteria.includes(c)) };
  });
}


/** A file of the diff as the evaluation keeps it: deleted, binary and generated files are named, not read. */
function fileOfDiff(f: FileDiff): EvalFile {
  const skipped = f.binary ? "binary" : f.status === "deleted" ? "deleted" : isGenerated(f.path) ? "generated" : null;
  return { path: f.path, oldPath: f.oldPath, status: f.status, additions: f.additions, deletions: f.deletions, skipped };
}

/** `run.sh`, then `run-2.sh`: Windows sees `Run.sh` as the same file. */
function freeNameIgnoringCase(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${stem}-${n}${ext}`;
  taken.add(free.toLowerCase());
  return free;
}
