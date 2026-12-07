// Evaluations: stored in the common git directory (shared by every worktree, never versioned),
// one folder per branch with its spec, one state file per pass and one file per answer of the
// owner or ruling of the user, so that agents running at the same time never write the same file.
// The remarks are replayed from them (see remarks.ts).

import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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
  type OwnerEvent,
  type Remark,
  type RunnerId,
  type EvidenceRun,
  type Extract,
  type Side,
} from "./model.ts";
import { contextItems, formatIssues, manifestPaths, mapPaths, MEDIA_EXT, extOf, requestText, validateManifest, validateResponses } from "./manifest.ts";
import { branchName, deriveRemarks, isClosed, mayDispute, remarksToJudge, waitingFor } from "./remarks.ts";
import { buildPrompt, extractJson, resultIssues, parseResult } from "./prompt.ts";
import { readAt, type CodeSource } from "./extracts.ts";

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
   * Its checkout of the head. Each reviewer slot (its criteria) keeps one for all the passes on a
   * branch, cleaned and moved to each new head.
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
  private eventsDir = (id: number) => join(this.evalDir(id), "events");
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

  /** The owner's answers and the user's rulings, in the order they were given. */
  events(id: number): OwnerEvent[] {
    const dir = this.eventsDir(id);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((n) => /^\d+\.json$/.test(n))
      .flatMap((n) => readJson<OwnerEvent>(join(dir, n)) ?? [])
      .sort((a, b) => a.seq - b.seq);
  }

  /** Every remark of the evaluation, by number, as its passes and answers leave it. */
  remarks(e: Evaluation): Remark[] {
    return deriveRemarks(e, this.events(e.id));
  }

  view(id: number): EvaluationView {
    const evaluation = this.get(id);
    return { evaluation, ...this.diffOf(evaluation), remarks: this.remarks(evaluation) };
  }

  /** The files a change touches and its commits, from one commit to another: stored the first time they are read. */
  diffOf(spec: Pick<EvaluationSpec, "id" | "baseSha" | "headSha">): Pick<EvaluationView, "files" | "commits"> {
    const file = join(this.evalDir(spec.id), "diffs", `${spec.baseSha}-${spec.headSha}.json`);
    const stored = readJson<Pick<EvaluationView, "files" | "commits">>(file);
    if (stored) return stored;
    const files = parseDiff(g.diff(this.root, spec.baseSha, spec.headSha)).map(fileOfDiff);
    const commits = g.commitsBetween(this.root, spec.baseSha, spec.headSha);
    mkdirSync(dirname(file), { recursive: true });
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

  /** The commits a change of `head` against `base` goes between, now. */
  private commits(base: string, head: string): { baseSha: string; headSha: string; tip: string } {
    const headSha = g.revParse(this.root, head);
    if (!headSha) throw new LrError(`Unknown branch or commit: ${head}`);
    const ref = g.resolveBase(this.root, base);
    if (!g.revParse(this.root, ref)) throw new LrError(`Unknown branch or commit: ${base}`);
    const picked = g.pickBase(this.root, ref, headSha);
    if (!picked) throw new LrError(`${head} and ${base} share no history.`);
    if (picked.sha === headSha) throw new LrError(`${head} has no change compared to ${base}.`);
    return { baseSha: picked.sha, headSha, tip: picked.tip };
  }

  /**
   * The evaluation of a local branch against a target, however the target is spelled: the branch
   * has one, which lives as long as it does. None for a head that is no local branch (a commit, a
   * detached HEAD): each lr prepare of one starts its own.
   */
  ofBranch(head: string, base: string): Evaluation | null {
    if (!g.revParse(this.root, `refs/heads/${head}`)) return null;
    const target = branchName(base);
    return this.list().find((x) => x.head === head && branchName(x.base) === target) ?? null;
  }

  /**
   * Writes the branch's analysis: its manifest, checked, and the criteria its reviewers may score.
   * The branch's evaluation keeps its passes and remarks and moves to the branch's head; a branch
   * without one gets a new one.
   */
  prepare(input: NewEvaluation): { evaluation: Evaluation; created: boolean } {
    const base = input.base.trim();
    const head = input.head.trim();
    const { baseSha, headSha, tip } = this.commits(base, head);
    // Acceptance comes with every evaluation, before the criteria of the policy.
    const policy = typeof input.criteria === "function" ? input.criteria(tip) : (input.criteria ?? DEFAULT_CRITERIA);
    const criteria = [ACCEPTANCE_CRITERION, ...policy.filter((c) => c.id !== ACCEPTANCE)];
    if (input.manifest === undefined || input.manifest === null)
      throw new LrError("A manifest is required: the intent, the acceptance criteria, the invariants, the decisions and the evidence (see lr help manifest).");
    const manifest = this.checkManifest(input.manifest, input.manifestDir ?? this.root);
    const now = new Date().toISOString();
    const existing = this.ofBranch(head, base);
    const id = existing?.id ?? this.newId();
    const spec: EvaluationSpec = {
      id,
      base: existing?.base ?? base,
      head,
      baseSha,
      headSha,
      intent: input.intent?.trim() || requestText(manifest.manifest.intent),
      createdAt: existing?.createdAt ?? now,
      createdBy: existing?.createdBy ?? input.createdBy,
      updatedAt: now,
      agents: existing ? this.specOf(id).agents : [],
      criteria,
      manifest: this.storeManifest(id, manifest.manifest, manifest.sources),
    };
    // Agents run in their own folder; their wave files guard lr brief.
    mkdirSync(join(this.evalDir(id), "agents"), { recursive: true });
    if (!existing && input.agents?.length) spec.agents = this.withCommits(validateAgents(input.agents, criteria), spec, []);
    this.diffOf(spec);
    writeJson(join(this.evalDir(id), "spec.json"), spec);
    return { evaluation: this.get(id), created: !existing };
  }

  /** The next free number: mkdir without recursive fails when another process took it, so the next one is taken. */
  private newId(): number {
    mkdirSync(this.dir, { recursive: true });
    let id = (this.ids()[0] ?? 0) + 1;
    for (;;) {
      try {
        mkdirSync(this.evalDir(id));
        return id;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        id++;
      }
    }
  }

  private specOf(id: number): EvaluationSpec {
    return readJson<EvaluationSpec>(join(this.evalDir(id), "spec.json"))!;
  }

  /**
   * Moves the evaluation to its branch's head, when the branch moved since: a new pass runs there,
   * and the owner's answers point at its code.
   */
  private advance(id: number): Evaluation {
    const e = this.get(id);
    if (!g.revParse(this.root, `refs/heads/${e.head}`)) return e;
    const now = this.commits(e.base, e.head);
    if (now.headSha === e.headSha && now.baseSha === e.baseSha) return e;
    const spec = this.specOf(id);
    writeJson(join(this.evalDir(id), "spec.json"), { ...spec, baseSha: now.baseSha, headSha: now.headSha });
    return this.get(id);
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

  /**
   * Copies the manifest's files into the evaluation, so that it keeps them whatever happens to the
   * originals. An earlier analysis's files stay: a pass at work may still read them.
   */
  private storeManifest(id: number, m: Manifest, sources: Map<string, Attachment>): Manifest {
    const dir = this.filesDir(id);
    const names = new Map<string, string>();
    const taken = new Set(existsSync(dir) ? readdirSync(dir).map((n) => n.toLowerCase()) : []);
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

  /** New passes on the branch's head, each asked to judge the open remarks of its criteria. */
  private withCommits(agents: Omit<AgentSpec, "baseSha" | "headSha" | "asked">[], at: Pick<EvaluationSpec, "baseSha" | "headSha">, remarks: Remark[]): AgentSpec[] {
    return agents.map((a) => ({ ...a, baseSha: at.baseSha, headSha: at.headSha, asked: remarksToJudge(remarks, a.criteria).map((r) => r.number) }));
  }

  /**
   * Adds passes to an evaluation, on the branch's head: any criterion, in any order, whether or not
   * the owner answered the remarks of an earlier pass. Each re-checks the open remarks of its
   * criteria. A criterion that a pass still at work evaluates waits for it, and two lr brief at the
   * same time cannot both add passes.
   */
  setAgents(id: number, agents: NewAgent[]): Evaluation {
    const e = this.advance(id);
    const chosen = validateAgents(agents, e.criteria, e.agents.length);
    const busy = e.agents.filter((a) => a.status !== "done" && a.criteria.some((c) => chosen.some((x) => x.criteria.includes(c))));
    if (busy.length)
      throw new LrError(`${busy.map((a) => `${a.id} (${a.criteria.join(", ")})`).join(", ")} of evaluation #${id} ${busy.length > 1 ? "are" : "is"} still at work on these criteria: wait for ${busy.length > 1 ? "their results" : "its result"}, or launch ${busy.length > 1 ? "them" : "it"} again with lr brief.`);
    const twice = chosen.flatMap((a) => a.criteria).filter((c, i, all) => all.indexOf(c) !== i);
    if (twice.length) throw new LrError(`${[...new Set(twice)].join(", ")} is given to two reviewers: one pass per criterion at a time.`);
    try {
      writeJson(join(this.evalDir(id), "agents", `wave-${e.agents.length}.json`), chosen, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new LrError(`Evaluation #${id} got new passes from another lr brief meanwhile: run lr brief ${id} to see them.`);
      throw err;
    }
    const spec = this.specOf(id);
    writeJson(join(this.evalDir(id), "spec.json"), { ...spec, agents: [...spec.agents, ...this.withCommits(chosen, e, this.remarks(e))] });
    return this.get(id);
  }

  /** A reviewer's slot: its criteria, such as `acceptance` or `bugs+security`. Passes on the same criteria share a checkout. */
  private slot(e: Evaluation, agent: string): string {
    const a = e.agents.find((x) => x.id === agent);
    if (!a) throw new LrError(`Evaluation #${e.id} has no agent ${agent}.`);
    return a.criteria.join("+");
  }

  reviewer = (id: number, agent: string): Reviewer => {
    const e = this.get(id);
    return {
      agent,
      checkout: join(this.worktrees(), `${id}-${this.slot(e, agent)}`),
      prompt: join(this.evalDir(id), "agents", `${agent}.prompt.md`),
      result: join(this.evalDir(id), "agents", `${agent}.result.json`),
    };
  };

  /**
   * Gets the passes that did not hand in their result ready: a checkout of their head each, and
   * the prompt that tells it what to evaluate and how to hand in its result (`submit` gives the
   * command it runs).
   */
  brief(id: number, submit: (agent: string) => string): Reviewer[] {
    this.sweep();
    const e = this.get(id);
    if (!e.agents.length) throw new LrError(`Evaluation #${id} has no agent yet: choose them first.`);
    const remarks = this.remarks(e);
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
          if (valid && held && laterPass(held, owner)) {
            throw new LrError(`The reviewer checkout at ${r.checkout} went to a later pass (${held.agent} of evaluation #${held.evaluation}): brief that one instead.`);
          }
          if (valid && !sameOwner(held, owner)) {
            // An earlier reviewer's: moving it detaches it, even from a branch that reviewer left it on.
            try {
              const from = g.revParse(r.checkout, "HEAD") ?? a.headSha;
              g.moveWorktree(r.checkout, a.headSha);
              setCheckoutOwner(r.checkout, { ...owner, from });
              r.reusedFrom = from;
            } catch (err) {
              if (!(err instanceof g.GitError)) throw err;
              throw new LrError(`Could not clean the reviewer checkout at ${r.checkout} and move it to ${a.headSha.slice(0, 10)}: ${err.message.trim()}\nFix what git says (a process still using a file, a leftover lock) and run lr brief again: the checkout keeps what it installed.`);
            }
          } else if (valid) {
            try {
              valid = g.currentBranch(r.checkout) === null && g.revParse(r.checkout, "HEAD") === a.headSha;
            } catch (err) {
              if (!(err instanceof g.GitError)) throw err;
              valid = false;
            }
            r.reusedFrom = held?.from ?? undefined;
          }
          if (!valid) throw new LrError(`The reviewer checkout at ${r.checkout} is not a detached checkout of the expected commit. Move it aside and run lr brief again.`);
        } else {
          try {
            g.addWorktree(this.root, r.checkout, a.headSha);
          } catch (err) {
            throw new LrError(`Could not check out ${a.headSha.slice(0, 10)}: ${(err as Error).message}`);
          }
          setCheckoutOwner(r.checkout, { ...owner, from: null });
        }
        const prompt = buildPrompt(e, a, this.diffOf({ id, baseSha: a.baseSha, headSha: a.headSha }).files, remarks, {
          filesDir: this.filesDir(id),
          checkout: r.checkout,
          resultFile: r.result,
          submit: submit(a.id),
          reusedFrom: r.reusedFrom,
        });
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
      throw new LrError(`Your checkout went to reviewer ${holder.agent} of evaluation #${holder.evaluation}, a later pass: your result can no longer be taken.`);
    }
    // The remarks it was asked about, as they stand now: the owner may have answered one again meanwhile.
    const asked = this.remarks(e).filter((r) => a.asked.includes(r.number) && !isClosed(r.state));
    let result: AgentResult;
    try {
      result = parseResult(extractJson(text), this.code(a, checkout), a.criteria, e.manifest ?? null, e.criteria, asked);
    } catch (err) {
      throw new LrError(`The result is not valid: ${(err as Error).message}`);
    }
    const issues = resultIssues(result, a.criteria, e.manifest ?? null, e.criteria, asked);
    if (issues.length) throw new LrError(`The result is not complete:\n${issues.map((m) => `- ${m}`).join("\n")}`);
    if (result.runs?.length) result = { ...result, runs: this.storeRunMedia(id, agent, result.runs) };
    // Acceptance's remarks keep the title their item had in the analysis it judged.
    const titles = new Map((e.manifest ? contextItems(e.manifest) : []).map((x) => [x.item, x.title] as const));
    if (result.context) result = { ...result, context: result.context.map((c) => (titles.has(c.item) ? { ...c, title: titles.get(c.item) } : c)) };
    try {
      writeJson(this.agentFile(id, agent), { status: "done", submittedAt: new Date().toISOString(), result } satisfies AgentRun, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new LrError(`Agent ${agent} already handed in its result.`);
      throw err;
    }
    return this.get(id);
  }

  /**
   * Records the owner's answers to remarks: a fix or a dispute each, on any open remark, at the
   * branch's head. Refused as a whole when one names a remark that does not exist or is closed, a
   * fix of the code says not where it is, or a dispute the user refused is disputed again.
   */
  respond(id: number, raw: unknown): Remark[] {
    const { responses, issues } = validateResponses(raw);
    if (!responses) throw new LrError(`The responses are not valid:\n${formatIssues(issues)}\nlr help respond gives the format.`);
    const e = this.advance(id);
    const remarks = this.remarks(e);
    const code = this.code(e);
    const problems: string[] = [];
    const read = responses.map((x) => {
      const r = remarks[x.remark - 1];
      if (!r) {
        problems.push(`remark ${x.remark} does not exist: evaluation #${id} has ${remarks.length ? `remarks 1 to ${remarks.length}` : "no remark"}`);
        return null;
      }
      if (isClosed(r.state)) problems.push(`remark ${x.remark} is closed (${r.state.replace("_", " ")}): it needs no answer`);
      else if (x.status === "disputed" && !mayDispute(r))
        problems.push(r.ruling === "refused" ? `remark ${x.remark}: the user refused its dispute, so it must be fixed` : `remark ${x.remark}: its reviewer refused your dispute, the user settles it`);
      if (x.status === "fixed" && r.criterion !== ACCEPTANCE && !x.locations.length) problems.push(`remark ${x.remark}: a fix needs its locations, the lines of the head where the fix is`);
      const locations = x.locations.map((loc) => readAt(loc, code));
      locations.forEach((l, i) => typeof l === "string" && problems.push(`the response to remark ${x.remark}, location ${i + 1}: ${l}`));
      return { ...x, locations: locations.filter((l): l is Extract => typeof l !== "string") };
    });
    if (problems.length) throw new LrError(`The responses were not recorded:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    for (const response of read) this.addEvent(id, { at: new Date().toISOString(), commit: e.headSha, type: "response", response: response! });
    return this.remarks(this.get(id));
  }

  /** Records the user's ruling on a dispute its reviewer refused: accepted, the remark closes; refused, the owner fixes it. */
  settle(id: number, remark: number, accept: boolean, note: string): Remark {
    const e = this.get(id);
    const r = this.remarks(e)[remark - 1];
    if (!r) throw new LrError(`Remark ${remark} does not exist in evaluation #${id}.`);
    if (waitingFor(r) !== "user") throw new LrError(`Remark ${remark} has no refused dispute to settle: it is ${r.state.replace("_", " ")}${r.ruling ? ", already settled" : ""}.`);
    this.addEvent(id, { at: new Date().toISOString(), commit: e.headSha, type: "ruling", ruling: { remark, accept, note: note.trim() } });
    return this.remarks(this.get(id))[remark - 1]!;
  }

  /** Stores an answer or a ruling in a file of its own, under the next free number. */
  private addEvent(id: number, ev: Unsequenced): void {
    mkdirSync(this.eventsDir(id), { recursive: true });
    for (let seq = this.events(id).length + 1; ; seq++) {
      try {
        writeJson(join(this.eventsDir(id), `${seq}.json`), { seq, ...ev }, true);
        return;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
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
        const base = basename(source).replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "") || "media";
        let name = `${agent}-run-${++n}-${base}`;
        while (existsSync(join(this.filesDir(id), name))) name = `${agent}-run-${++n}-${base}`;
        mkdirSync(this.filesDir(id), { recursive: true });
        writeFileSync(join(this.filesDir(id), name), readAttachment({ path: p, source, dev: st.dev, ino: st.ino }));
        return name;
      }),
    }));
  }

  /** Whether a checkout's reviewer has not handed in yet. */
  private atWork(dir: string): boolean {
    const holder = checkoutOwner(dir);
    const e = holder ? this.find(holder.evaluation) : null;
    return !!e && e.agents.find((a) => a.id === holder!.agent)?.status === "waiting";
  }

  /**
   * Removes the reviewers' checkouts of evaluations that are gone or whose head is no local branch
   * any more, but the one lr runs in (a reviewer runs lr submit from its checkout: a later owner
   * command removes it), and one whose reviewer is still at work. Each slot's checkout lasts as long
   * as its branch.
   */
  sweep(): void {
    if (!existsSync(this.worktrees())) return;
    for (const name of readdirSync(this.worktrees())) {
      const dir = join(this.worktrees(), name);
      if (resolve(dir) === resolve(this.root)) continue;
      const m = /^(\d+)-([a-z0-9+-]+)$/.exec(name);
      if (!m) continue;
      const e = this.find(Number(m[1]));
      if (e && g.revParse(this.root, `refs/heads/${e.head}`)) continue;
      if (this.atWork(dir)) continue;
      g.removeWorktree(this.root, dir);
    }
  }
}

/** An owner's event before it gets its number. */
type Unsequenced = OwnerEvent extends infer T ? (T extends OwnerEvent ? Omit<T, "seq"> : never) : never;

/** The reviewer a checkout was last briefed for, and the commit it was at before (null when it was new). */
interface CheckoutOwner {
  evaluation: number;
  agent: string;
  from: string | null;
}

function sameOwner(held: CheckoutOwner | null, reviewer: { evaluation: number; agent: string }): boolean {
  return held?.evaluation === reviewer.evaluation && held.agent === reviewer.agent;
}

/** Whether the checkout went to a pass briefed after this one. */
const laterPass = (held: CheckoutOwner, reviewer: { evaluation: number; agent: string }) =>
  held.evaluation > reviewer.evaluation || (held.evaluation === reviewer.evaluation && Number(held.agent.slice(1)) > Number(reviewer.agent.slice(1)));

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
export function validateAgents(agents: NewAgent[], defs: Criterion[], from = 0): Omit<AgentSpec, "baseSha" | "headSha" | "asked">[] {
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
