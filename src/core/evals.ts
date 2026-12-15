// Evaluations: stored in the common git directory (shared by every worktree, never versioned), one
// folder per branch and target, claimed for it in branches/. Commands running at the same time
// never rewrite what another wrote: each analysis, each brief's passes, each pass's result, its
// publication and each event is a file of its own, created once; only the commits the branch is
// at are written over, as a whole. The remarks are replayed from the events (see remarks.ts).

import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { BranchImpact } from "./chunks.ts";
import { parseDiff } from "./diff.ts";
import { isGenerated } from "./generated.ts";
import * as g from "./git.ts";
import {
  DEFAULT_CRITERIA,
  EFFORTS,
  VERIFY,
  VERIFY_CRITERION,
  LrError,
  RUNNERS,
  STATE_LABEL,
  type AgentResult,
  type AgentRun,
  type AgentSpec,
  type Criterion,
  type CriterionId,
  type Evaluation,
  type EvaluationSpec,
  type EvaluationView,
  type EvalEvent,
  type EvalFile,
  type FileDiff,
  type Manifest,
  type Remark,
  type RunnerId,
  type EvidenceRun,
  type Extract,
  type Side,
  hasAnalysis,
  RUNS_DIR,
  safeFileName,
  storedScriptName,
} from "./model.ts";
import { verifyItems, formatIssues, itemDefinition, manifestPaths, mapPaths, MEDIA_EXT, extOf, requestText, validateManifest } from "./manifest.ts";
import { validateResponses } from "./responses.ts";
import { askedRemarks, deriveRemarks, refusedAnswer, remarksToJudge, waitingFor } from "./remarks.ts";
import { buildPrompt, extractJson, resultIssues, parseResult } from "./prompt.ts";
import { loadConventions } from "./conventions.ts";
import { readAt, type CodeSource } from "./extracts.ts";

export interface NewAgent {
  runner: RunnerId;
  model?: string | null;
  effort?: string | null;
  criteria: CriterionId[];
  /** Its reviewer may run the code of a fetched pull request, which it otherwise only reads: the user trusts it. */
  run?: boolean;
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

/** A stored file's name, safe in a URL and a path: a script keeps its folders, each part a plain name (never . or ..). */
export const STORED_NAME = /^\w[\w.-]*(\/(?!\.+(\/|$))[\w.-]+)*$/;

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
    if (!st.isFile() || st.dev !== a.dev || st.ino !== a.ino) throw new LrError(`${a.path} changed while it was being attached: run lr analyze again.`);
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
  private analysesDir = (id: number) => join(this.evalDir(id), "analyses");
  private impactsDir = (id: number) => join(this.evalDir(id), "impacts");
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

  /**
   * An evaluation as stored. Its events are read before its passes: a result is stored before the
   * event that publishes it, so every pass an event read publishes has its result.
   */
  find(id: number): Evaluation | null {
    const published = new Set(this.events(id).flatMap((ev) => (ev.type === "pass" ? [ev.agent] : [])));
    const spec = this.specOf(id);
    if (!spec) return null;
    return { ...spec, agents: spec.agents.map((a) => ({ ...a, ...this.runOf(id, a.id, published) })) };
  }

  /** An evaluation as stored: its branch, the commits it is at, its latest analysis and every pass. Null for one an older lr wrote. */
  private specOf(id: number): EvaluationSpec | null {
    const dir = this.evalDir(id);
    const branch = readJson<StoredBranch>(join(dir, "spec.json"));
    if (branch?.format !== FORMAT) return null;
    // A new evaluation an interrupted or beaten lr analyze left unclaimed is not one.
    if (branch.claim && readJson<{ id: number }>(join(this.branchesDir(), branch.claim))?.id !== id) return null;
    const commits = readJson<StoredCommits>(join(dir, "commits.json"));
    const n = numbered(this.analysesDir(id)).at(-1);
    const analysis = n === undefined ? null : this.analysisOf(id, n);
    if (!commits || !analysis) return null;
    const { format: _, claim: __, ...rest } = branch;
    const impact = numbered(this.impactsDir(id)).at(-1);
    return {
      ...rest,
      ...commits,
      ...analysis,
      analysis: n!,
      agents: this.passes(id),
      impact: impact === undefined ? null : readJson<BranchImpact>(join(this.impactsDir(id), `${impact}.json`)),
    };
  }

  /** One analysis of an evaluation, as lr analyze wrote it. */
  analysisOf(id: number, n: number): StoredAnalysis | null {
    return readJson<StoredAnalysis>(join(this.analysesDir(id), `${n}.json`));
  }

  /** The evaluation as a pass was briefed: the analysis it was given. */
  asBriefed(e: Evaluation, a: Pick<AgentSpec, "analysis">): Evaluation {
    const analysis = a.analysis === e.analysis ? null : this.analysisOf(e.id, a.analysis);
    return analysis ? { ...e, ...analysis, analysis: a.analysis } : e;
  }

  /** Every pass, in the order they were briefed: one file per lr brief, named by the number of passes before it. */
  private passes(id: number): AgentSpec[] {
    const dir = join(this.evalDir(id), "agents");
    return numbered(dir, BRIEF).flatMap((n) => readJson<AgentSpec[]>(join(dir, briefFile(n))) ?? []);
  }

  get(id: number): Evaluation {
    const e = this.find(id);
    if (!e) throw new LrError(`Evaluation #${id} not found.`);
    return e;
  }

  private runState(id: number, agent: string): AgentRun {
    return readJson<AgentRun>(this.agentFile(id, agent)) ?? WAITING;
  }

  /** A pass as the evaluation shows it: done once its event published its result, at work until then. */
  private runOf(id: number, agent: string, published: Set<string>): AgentRun {
    const run = this.runState(id, agent);
    return run.status === "done" && !published.has(agent) ? { ...run, status: "waiting" } : run;
  }

  /** Publishes a stored result: its event, unless another command published it meanwhile. */
  private publish(id: number, agent: string, run: AgentRun, headSha: string): void {
    if (!this.isPublished(id, agent)) this.addEvent(id, { at: run.submittedAt ?? new Date().toISOString(), commit: headSha, type: "pass", agent });
  }

  private isPublished = (id: number, agent: string) => this.events(id).some((ev) => ev.type === "pass" && ev.agent === agent);

  /** Publishes the results that an lr submit stored but did not get to publish. */
  private publishStored(e: Evaluation): Evaluation {
    const stuck = e.agents.filter((a) => a.status === "waiting" && a.result);
    for (const a of stuck) this.publish(e.id, a.id, this.runState(e.id, a.id), a.headSha);
    return stuck.length ? this.get(e.id) : e;
  }

  /**
   * What the evaluation is made of now, cheaply: its commits, analyses, briefs, passes and events.
   * When it is the same after a page is written, the page shows the latest of each.
   */
  revision(id: number): string {
    const dir = this.evalDir(id);
    const stamp = (file: string) => (existsSync(file) ? `${statSync(file).mtimeMs}:${statSync(file).size}` : "");
    // Every file but the commits is created once: its name says enough.
    const agents = join(dir, "agents");
    const runs = existsSync(agents) ? readdirSync(agents).filter((n) => /^a\d+\.json$/.test(n)).sort() : [];
    return JSON.stringify([
      stamp(join(dir, "commits.json")),
      numbered(this.analysesDir(id)).at(-1),
      numbered(agents, BRIEF).at(-1),
      runs,
      numbered(this.eventsDir(id)).at(-1),
      numbered(this.impactsDir(id)).at(-1),
    ]);
  }

  /** The passes' results, the owner's answers and the user's rulings, in the order they were stored. */
  events(id: number): EvalEvent[] {
    const dir = this.eventsDir(id);
    return numbered(dir).flatMap((n) => readJson<EvalEvent>(join(dir, `${n}.json`)) ?? []);
  }

  /** Every remark of the evaluation, by number, as its passes and answers leave it. */
  remarks(e: Evaluation): Remark[] {
    const events = this.events(e.id);
    // A pass that handed in after `e` was read: read the evaluation again, which has its result.
    const late = events.some((ev) => ev.type === "pass" && !e.agents.find((a) => a.id === ev.agent)?.result);
    return deriveRemarks(late ? this.get(e.id) : e, events);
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
   * Where a branch's evaluation against a target is claimed: one file, created once, per branch,
   * target and mark. lr marks a local branch in its git config the first time it evaluates it; git
   * removes the mark with the branch, so a branch deleted and made again under the same name is
   * another branch, with its own evaluation; a branch renamed or copied is another too.
   * None for a head that is no local branch (a commit, a detached HEAD): each lr analyze of one
   * starts its own evaluation.
   */
  private claimFile(head: string, base: string): string | null {
    if (!g.revParse(this.root, `refs/heads/${head}`)) return null;
    const token = g.branchMark(this.root, head) ?? "";
    const key = [FORMAT, head, g.targetName(this.root, base), token].join("\0");
    return join(this.branchesDir(), `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.json`);
  }

  /** Where the claims of branches, and the evaluation each branch was last evaluated for, are kept. */
  private branchesDir = () => join(this.common, "loopreview", "branches");

  /** The claim file an evaluation was made under, as its spec names it; undefined for one of a head that is no local branch. */
  private storedClaim = (id: number) => readJson<StoredBranch>(join(this.evalDir(id), "spec.json"))?.claim;

  /** Where lr notes the evaluation it last used for a branch: the one commands without a number take. */
  private lastUsedFile = (head: string) => join(this.branchesDir(), `last-${createHash("sha256").update(head).digest("hex").slice(0, 32)}.json`);

  /**
   * The evaluation a command without a number takes on a branch: the one lr last used for
   * it (the branch may have one per target), else its latest; with the branch's others. Only the
   * branch as it is now counts: the evaluations of a branch deleted and made again under its name are left out.
   */
  forBranch(head: string): { evaluation: Evaluation; others: Evaluation[] } | null {
    const all = this.list().filter((e) => e.head === head && this.storedClaim(e.id) === this.currentClaim(head, e.base));
    const noted = readJson<{ id: number }>(this.lastUsedFile(head))?.id;
    const evaluation = all.find((e) => e.id === noted) ?? all[0];
    return evaluation ? { evaluation, others: all.filter((e) => e !== evaluation) } : null;
  }

  /** The name of the claim the branch's evaluation against a target is made under now. */
  private currentClaim(head: string, base: string): string | undefined {
    const file = this.claimFile(head, base);
    return file ? basename(file) : undefined;
  }

  /** The evaluation of a local branch against a target, however the target is spelled: it lives as long as the branch. */
  ofBranch(head: string, base: string): Evaluation | null {
    const file = this.claimFile(head, base);
    const id = file ? readJson<{ id: number }>(file)?.id : undefined;
    const e = id === undefined ? null : this.find(id);
    return e?.head === head ? e : null;
  }

  /**
   * Claims the branch for a new evaluation, once it is written whole, in one exclusive write: a
   * claim always names a complete evaluation. False when another lr analyze claimed it first.
   */
  private claim(file: string, id: number): boolean {
    mkdirSync(dirname(file), { recursive: true });
    for (;;) {
      try {
        writeJson(file, { id }, true);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
      // A claim names a complete evaluation: only one removed by hand, or that an older lr wrote, leaves the branch free.
      const held = readJson<{ id: number }>(file)?.id;
      if (held !== undefined && this.find(held)) return false;
      rmSync(file, { force: true });
    }
  }

  /**
   * Writes the branch's analysis: its manifest, checked, and the criteria its reviewers may score.
   * The branch's evaluation keeps its passes and remarks and moves to the branch's head; a branch
   * without one gets a new one.
   */
  analyze(input: NewEvaluation): { evaluation: Evaluation; created: boolean; changed: boolean } {
    if (input.manifest === undefined || input.manifest === null)
      throw new LrError("A manifest is required: the intent, the acceptance criteria, the invariants, the decisions and the evidence (see lr help manifest).");
    return this.write(input, this.checkManifest(input.manifest, input.manifestDir ?? this.root));
  }

  /**
   * Adds lr review's passes to the branch's evaluation against a target: the one it has, with or
   * without an analysis, else a new one without, written with its passes (checked first: a
   * criterion it does not have leaves no evaluation behind), whose reviewers judge the code against
   * the base alone. `replace` is setAgents's.
   */
  forReview(input: Omit<NewEvaluation, "manifest" | "manifestDir"> & { agents: NewAgent[] }, replace = false): { evaluation: Evaluation; created: boolean } & ReturnType<Evals["setAgents"]> {
    const existing = this.ofBranch(input.head.trim(), input.base.trim());
    const written = existing ? null : this.write(input, null);
    if (written?.created) return { evaluation: written.evaluation, created: true, added: written.evaluation.agents.map((a) => a.id), dropped: [] };
    // The branch's evaluation, or the one another command made first meanwhile.
    const e = existing ?? written!.evaluation;
    const passes = this.setAgents(e.id, input.agents, replace);
    // Only once its pass is in: a refused review leaves the commands without a number on the evaluation they had.
    this.noteLast(e.head, e.id);
    return { evaluation: this.get(e.id), created: false, ...passes };
  }

  /**
   * The branch's evaluation against a target that lr impact rates, moved to the branch's head: the
   * one it has, with or without an analysis, else a new one without.
   */
  forImpact(input: Pick<NewEvaluation, "base" | "head" | "createdBy" | "criteria">): Evaluation {
    const existing = this.ofBranch(input.head.trim(), input.base.trim());
    const e = existing ? this.advance(existing.id) : this.write(input, null).evaluation;
    this.noteLast(e.head, e.id);
    return e;
  }

  /** The commit the evaluation's branch is at now: its head, which a commit since may have moved past the evaluation's; the evaluation's head for a branch that is gone. */
  branchTip(e: Pick<EvaluationSpec, "head" | "headSha">): string {
    return g.revParse(this.root, `refs/heads/${e.head}`) ?? e.headSha;
  }

  /** Records how much care the branch's change needs, as lr impact's agent rated it: the latest rating is the one shown. */
  recordImpact(id: number, impact: BranchImpact): Evaluation {
    addNumbered(this.impactsDir(id), () => impact);
    return this.get(id);
  }

  /**
   * Adds lr verify's pass to the branch's evaluation against a target. Verify judges the analysis:
   * a branch without one is refused, and gets no evaluation, before `agent` picks verify's agent.
   * `analyze` is the command that would analyse it. `replace` is setAgents's.
   */
  forVerify(input: { head: string; base: string; agent: () => Omit<NewAgent, "criteria">; analyze: string }, replace = false): { evaluation: Evaluation } & ReturnType<Evals["setAgents"]> {
    const e = this.ofBranch(input.head.trim(), input.base.trim());
    if (!e || !hasAnalysis(e)) throw new LrError(noAnalysis(input.head.trim(), input.analyze));
    const passes = this.setAgents(e.id, [{ ...input.agent(), criteria: [VERIFY] }], replace);
    this.noteLast(e.head, e.id);
    return { evaluation: this.get(e.id), ...passes };
  }

  /**
   * The evidence a new verify pass need not run again: its latest run, by verify passes on the same
   * commits, passed, and its steps in that pass's analysis are the ones of the latest analysis.
   */
  private carriedRuns(e: Evaluation): EvidenceRun[] {
    const latest = new Map<string, EvidenceRun>();
    for (const { run, now, before } of this.pastVerifyRuns(e, (a) => a.headSha === e.headSha && a.baseSha === e.baseSha)) {
      if (now && before && JSON.stringify(now) === JSON.stringify(before)) latest.set(run.evidence, run);
      else latest.delete(run.evidence);
    }
    return [...latest.values()].filter((r) => r.result === "pass");
  }

  /**
   * The runs of the done verify passes `which` keeps, oldest first, each with its evidence item in
   * the latest analysis (now) and in the analysis that pass was briefed on (before).
   */
  private pastVerifyRuns(e: Evaluation, which: (a: Evaluation["agents"][number]) => boolean = () => true) {
    const m = e.manifest;
    if (!m) return [];
    return e.agents
      .filter((a) => a.status === "done" && a.criteria.includes(VERIFY) && which(a))
      .flatMap((a) => {
        const then = this.asBriefed(e, a).manifest;
        return (a.result?.runs ?? []).map((run) => ({
          run,
          now: m.evidence.find((x) => x.id === run.evidence),
          before: then?.evidence.find((x) => x.id === run.evidence),
        }));
      });
  }

  /** Whether each pass's reviewer must leave the code alone: on a fetched pull request, unless the user lets it run it. */
  private access<T extends object>(head: string, agents: NewAgent[], chosen: T[]): (T & { readOnly?: true })[] {
    const fetched = g.isPullRequestBranch(this.root, head);
    return chosen.map((a, i) => (fetched && !agents[i]!.run ? { ...a, readOnly: true as const } : a));
  }

  /** Notes the evaluation a branch was last analysed or reviewed for: commands without a number take it. */
  private noteLast(head: string, id: number): void {
    mkdirSync(this.branchesDir(), { recursive: true });
    writeJson(this.lastUsedFile(head), { id });
  }

  /** Writes the branch's analysis, with the manifest checked or none (lr review on a branch never analysed). */
  private write(input: NewEvaluation, manifest: { manifest: Manifest; sources: Map<string, Attachment> } | null): { evaluation: Evaluation; created: boolean; changed: boolean } {
    const base = input.base.trim();
    const head = input.head.trim();
    const { baseSha, headSha, tip } = this.commits(base, head);
    // Verify comes with every evaluation, before the criteria of the policy.
    const policy = typeof input.criteria === "function" ? input.criteria(tip) : (input.criteria ?? DEFAULT_CRITERIA);
    const criteria = [VERIFY_CRITERION, ...policy.filter((c) => c.id !== VERIFY)];
    const chosen = input.agents?.length ? this.access(head, input.agents, validateAgents(input.agents, criteria)) : [];
    const now = new Date().toISOString();
    const existing = this.ofBranch(head, base);
    const id = existing?.id ?? this.newId();
    // A new evaluation is written whole, then claimed: one an interrupted lr analyze leaves is never claimed, and stays hidden.
    // A local branch's new evaluation is claimed under the branch's mark, given now when it has none.
    if (!existing && g.revParse(this.root, `refs/heads/${head}`)) g.markBranch(this.root, head);
    const claim = existing ? null : this.claimFile(head, base);
    const dir = this.evalDir(id);
    mkdirSync(join(dir, "agents"), { recursive: true });
    if (!existing) writeJson(join(dir, "spec.json"), { format: FORMAT, id, base, head, createdAt: now, createdBy: input.createdBy, claim: claim ? basename(claim) : undefined } satisfies StoredBranch);
    this.diffOf({ id, baseSha, headSha });
    const intent = input.intent?.trim() || (manifest ? requestText(manifest.manifest.intent) : "");
    // The same intent, criteria, manifest and files make the same analysis: the latest stays, and what its passes said still counts.
    const given = fingerprint(intent, criteria, manifest?.manifest ?? null, manifest?.sources ?? new Map());
    const last = numbered(this.analysesDir(id)).at(-1);
    const changed = last === undefined || this.analysisOf(id, last)?.given !== given;
    const n = changed
      ? addNumbered(
          this.analysesDir(id),
          () => ({ intent, updatedAt: now, criteria, manifest: manifest ? this.storeManifest(id, manifest.manifest, manifest.sources) : null, given }) satisfies StoredAnalysis,
        )
      : last!;
    writeJson(join(dir, "commits.json"), { baseSha, headSha } satisfies StoredCommits);
    if (!existing && chosen.length) {
      const passes = chosen.map((a) => ({ ...a, baseSha, headSha, asked: [], analysis: n, seen: 0 }));
      writeJson(join(dir, "agents", briefFile(0)), passes, true);
    }
    if (claim && !this.claim(claim, id)) {
      // Another lr analyze made the branch's evaluation first: this one is dropped, and that one updated.
      rmSync(dir, { recursive: true, force: true });
      // Without a manifest, that one stays as it is: its analysis is not replaced by none.
      const theirs = manifest ? null : this.ofBranch(head, base);
      return theirs ? { evaluation: theirs, created: false, changed: false } : this.write(input, manifest);
    }
    this.noteLast(head, id);
    return { evaluation: this.get(id), created: !existing, changed };
  }

  /**
   * The evaluation of a local branch against a target, moved to the branch's head: the page every
   * tool adds its result to. A branch without one gets one with an empty analysis (no intent and
   * no manifest), which a later analysis replaces. Null for a head that is no local branch.
   */
  openBranch(input: Pick<NewEvaluation, "base" | "head" | "createdBy" | "criteria">): Evaluation | null {
    const head = input.head.trim();
    if (!g.revParse(this.root, `refs/heads/${head}`)) return null;
    const existing = this.ofBranch(head, input.base.trim());
    return existing ? this.advance(existing.id) : this.write(input, null).evaluation;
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

  /**
   * Moves the evaluation to its branch's head, when the branch moved since: a new pass runs there,
   * and the owner's answers point at its code.
   */
  private advance(id: number): Evaluation {
    const e = this.get(id);
    if (!g.revParse(this.root, `refs/heads/${e.head}`)) return e;
    let now: { baseSha: string; headSha: string };
    try {
      now = this.commits(e.base, e.head);
    } catch (err) {
      // A branch merged into its target has no change left: the evaluation stays where it was, and its remarks can still be answered and settled.
      if (err instanceof LrError) return e;
      throw err;
    }
    if (now.headSha === e.headSha && now.baseSha === e.baseSha) return e;
    writeJson(join(this.evalDir(id), "commits.json"), { baseSha: now.baseSha, headSha: now.headSha } satisfies StoredCommits);
    return this.get(id);
  }

  checkManifest(raw: unknown, dir: string): { manifest: Manifest; sources: Map<string, Attachment> } {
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
    mkdirSync(dir, { recursive: true });
    for (const [p, file] of sources) {
      const data = readAttachment(file);
      const wanted = safeFileName(basename(file.source));
      // Each name is claimed as its file is created: an lr analyze at the same time takes another one.
      for (;;) {
        const name = freeNameIgnoringCase(wanted, taken);
        try {
          writeFileSync(join(dir, name), data, { flag: "wx" });
          names.set(p, name);
          break;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        }
      }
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
   * Adds passes to an evaluation, on the branch's head and its latest analysis: any criterion, in
   * any order, whether or not the owner answered the remarks of an earlier pass. Each re-checks the
   * open remarks of its criteria as they stand now. A criterion that a pass still at work evaluates
   * waits for it, unless `replace` drops that pass (a reviewer that stopped without handing in).
   * Two lr brief at the same time cannot both add passes. Returns the new passes' ids, and the
   * passes dropped with the criteria no new pass takes over (a pass is dropped as a whole).
   */
  setAgents(id: number, agents: NewAgent[], replace = false): { added: string[]; dropped: { id: string; criteria: CriterionId[] }[] } {
    const before = this.publishStored(this.advance(id));
    const chosen = this.access(before.head, agents, validateAgents(agents, before.criteria, before.agents.length));
    if (!hasAnalysis(before) && chosen.some((a) => a.criteria.includes(VERIFY))) throw new LrError(noAnalysis(before.head, "lr analyze --manifest FILE"));
    const busy = before.agents.filter((a) => a.status === "waiting" && a.criteria.some((c) => chosen.some((x) => x.criteria.includes(c))));
    if (busy.length && !replace)
      throw new LrError(
        `${busy.map((a) => `${a.id} (${a.criteria.join(", ")})`).join(", ")} of evaluation #${id} ${busy.length > 1 ? "are" : "is"} still at work on these criteria: wait for ${busy.length > 1 ? "their results" : "its result"}, launch ${busy.length > 1 ? "them" : "it"} again with lr brief, or add --replace to drop ${busy.length > 1 ? "them" : "it"} for a pass on the head.`,
      );
    const dropped: { id: string; criteria: CriterionId[] }[] = [];
    for (const a of busy) {
      try {
        writeJson(this.agentFile(id, a.id), { status: "dropped", submittedAt: null, result: null } satisfies AgentRun, true);
        dropped.push({ id: a.id, criteria: a.criteria.filter((c) => !chosen.some((x) => x.criteria.includes(c))) });
      } catch (err) {
        // It handed in meanwhile: its result stands, published now if it is not yet.
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      }
    }
    this.publishStored(this.get(id));
    const events = this.events(id);
    const e = this.get(id);
    const remarks = deriveRemarks(e, events);
    const seen = events.at(-1)?.seq ?? 0;
    const verifying = chosen.some((a) => a.criteria.includes(VERIFY));
    const carried = verifying ? this.carriedRuns(e) : [];
    const scripts = verifying ? this.savedScripts(e) : [];
    const passes: AgentSpec[] = chosen.map((a) => ({
      ...a,
      baseSha: e.baseSha,
      headSha: e.headSha,
      asked: remarksToJudge(remarks, a.criteria).map((r) => r.number),
      analysis: e.analysis,
      seen,
      ...(a.criteria.includes(VERIFY) && carried.length ? { carried } : {}),
      ...(a.criteria.includes(VERIFY) && scripts.length ? { scripts } : {}),
    }));
    try {
      // Named by the same count as the passes' ids: of two lr brief at once, the second finds the file taken.
      writeJson(join(this.evalDir(id), "agents", briefFile(before.agents.length)), passes, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new LrError(`Evaluation #${id} got new passes from another lr brief meanwhile: run lr brief ${id} to see them.`);
      throw err;
    }
    return { added: passes.map((a) => a.id), dropped };
  }

  /** A reviewer's slot: its criteria, such as `verify` or `bugs+security`. Passes on the same criteria share a checkout. */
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
  brief(id: number, submit: (agent: string) => string, only?: string[]): Reviewer[] {
    this.sweep();
    this.publishStored(this.get(id));
    const events = this.events(id);
    const e = this.get(id);
    if (!e.agents.length) throw new LrError(`Evaluation #${id} has no agent yet: choose them first.`);
    return e.agents
      .filter((a) => a.status === "waiting" && (!only || only.includes(a.id)))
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
        // The pass sees the analysis and the remarks as they were when it was briefed, and is judged against them.
        const files = this.diffOf({ id, baseSha: a.baseSha, headSha: a.headSha }).files;
        // A code reviewer judges against the repository's agent guides, read at the base: the branch cannot rewrite them. Verify judges the result, not the code.
        const conventions = a.criteria.includes(VERIFY) ? [] : loadConventions(this.root, a.baseSha, files.flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path])));
        const prompt = buildPrompt(this.asBriefed(e, a), a, files, deriveRemarks(e, events, a.seen), {
          filesDir: this.filesDir(id),
          checkout: r.checkout,
          resultFile: r.result,
          submit: submit(a.id),
          reusedFrom: r.reusedFrom,
          conventions,
        });
        writeFileSync(r.prompt, prompt);
        return r;
      });
  }

  submit(id: number, agent: string, text: string): Evaluation {
    const e = this.get(id);
    const a = e.agents.find((x) => x.id === agent);
    if (!a) throw new LrError(`Evaluation #${id} has no agent ${agent}.`);
    const stored = this.runState(id, agent);
    if (stored.status === "dropped") throw new LrError(replaced(agent));
    if (stored.status === "done") {
      if (this.isPublished(id, agent)) throw new LrError(handedIn(agent));
      // A result stored but not published (lr stopped in between) is published now.
      this.publish(id, agent, stored, a.headSha);
      return this.get(id);
    }
    const checkout = this.reviewer(id, agent).checkout;
    const holder = existsSync(checkout) ? checkoutOwner(checkout) : null;
    if (holder && !sameOwner(holder, { evaluation: id, agent })) {
      throw new LrError(`Your checkout went to reviewer ${holder.agent} of evaluation #${holder.evaluation}, a later pass: your result can no longer be taken.`);
    }
    // The pass is checked against what its prompt showed: its analysis, and the remarks it was asked about as they stood then.
    const briefed = this.asBriefed(e, a);
    const asked = askedRemarks(deriveRemarks(e, this.events(id), a.seen), a);
    let result: AgentResult;
    try {
      result = parseResult(extractJson(text), this.code(a, checkout), a.criteria, briefed.manifest ?? null, asked);
    } catch (err) {
      throw new LrError(`The result is not valid: ${(err as Error).message}`);
    }
    // A run the pass made wins over the one carried for the same evidence: it is the latest.
    const own = result.runs ?? [];
    const carried = (a.carried ?? []).filter((c) => !own.some((r) => r.evidence === c.evidence));
    if (carried.length) result = { ...result, runs: [...own, ...carried] };
    const issues = resultIssues(result, a.criteria, briefed.manifest ?? null, asked);
    if (issues.length) throw new LrError(`The result is not complete:\n${issues.map((m) => `- ${m}`).join("\n")}`);
    if (result.runs?.length) result = { ...result, runs: this.storeRunMedia(id, agent, result.runs, carried) };
    // Verify's remarks keep the title and the words their item had in the analysis it judged.
    const titles = new Map((briefed.manifest ? verifyItems(briefed.manifest) : []).map((x) => [x.item, x.title] as const));
    const m = briefed.manifest;
    if (result.context) result = { ...result, context: result.context.map((c) => (titles.has(c.item) ? { ...c, title: titles.get(c.item), definition: m ? itemDefinition(m, c.item) : undefined } : c)) };
    const run: AgentRun = { status: "done", submittedAt: new Date().toISOString(), result };
    try {
      writeJson(this.agentFile(id, agent), run, true);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST")
        throw new LrError(this.runState(id, agent).status === "dropped" ? replaced(agent) : handedIn(agent));
      throw err;
    }
    // Its remarks take their numbers from where its event falls among the others: they never move.
    this.publish(id, agent, run, a.headSha);
    return this.get(id);
  }

  /**
   * Records the owner's answers to remarks, in one event: a fix or a dispute each, on any open
   * remark, at the branch's head. Refused as a whole when one names a remark that does not exist
   * or is closed, a fix of the code says not where it is, or a dispute is not the owner's to give.
   * The answers are checked against the remarks as the latest event leaves them, and stored right
   * after it: when another command stored an event meanwhile, they are checked again. Returns the
   * remarks answered, as they stand after.
   */
  respond(id: number, raw: unknown): Remark[] {
    const { responses, issues } = validateResponses(raw);
    if (!responses) throw new LrError(`The responses are not valid:\n${formatIssues(issues)}\nlr help respond gives the format.`);
    return this.recordAfterCheck(id, (e, remarks) => {
      const code = this.code(e);
      const problems: string[] = [];
      const read = responses.flatMap((x) => {
        const r = remarks[x.remark - 1];
        if (!r) {
          problems.push(`remark ${x.remark} does not exist: evaluation #${id} has ${remarks.length ? `remarks 1 to ${remarks.length}` : "no remark"}`);
          return [];
        }
        const refused = refusedAnswer(r, x.status);
        if (refused) problems.push(refused);
        if (x.status === "fixed" && r.criterion !== VERIFY && !x.locations.length) problems.push(`remark ${x.remark}: a fix needs its locations, the lines of the head where the fix is`);
        const locations = x.locations.map((loc) => readAt(loc, code));
        locations.forEach((l, i) => typeof l === "string" && problems.push(`the response to remark ${x.remark}, location ${i + 1}: ${l}`));
        return [{ ...x, locations: locations.filter((l): l is Extract => typeof l !== "string") }];
      });
      if (problems.length) throw new LrError(`The responses were not recorded:\n${problems.map((p) => `- ${p}`).join("\n")}`);
      return { event: { at: new Date().toISOString(), commit: e.headSha, type: "response", answers: read }, remarks: [...new Set(read.map((x) => x.remark))] };
    });
  }

  /** Records the user's ruling on a dispute its reviewer refused: accepted, the remark closes; refused, the owner fixes it. */
  settle(id: number, remark: number, accept: boolean, note: string): Remark {
    return this.recordAfterCheck(id, (e, remarks) => {
      const r = remarks[remark - 1];
      if (!r) throw new LrError(`Remark ${remark} does not exist in evaluation #${id}.`);
      if (waitingFor(r) !== "user") throw new LrError(`Remark ${remark} has no refused dispute to settle: it is ${STATE_LABEL[r.state]}${r.ruling ? ", already settled" : ""}.`);
      return { event: { at: new Date().toISOString(), commit: e.headSha, type: "ruling", ruling: { remark, accept, note: note.trim() } }, remarks: [remark] };
    })[0]!;
  }

  /**
   * Stores the event `check` builds from the remarks as they stand, right after the event they were
   * replayed to: when another command stored one there meanwhile, the remarks are replayed and
   * checked again, so that an answer or a ruling never lands on a remark that changed under it.
   * Returns the remarks named, as they stand after.
   */
  private recordAfterCheck(id: number, check: (e: Evaluation, remarks: Remark[]) => { event: Unsequenced; remarks: number[] }): Remark[] {
    for (let attempt = 1; ; attempt++) {
      this.publishStored(this.advance(id));
      // The events first: every pass they publish has its result in the evaluation read after.
      const events = this.events(id);
      const e = this.get(id);
      const { event, remarks } = check(e, deriveRemarks(e, events));
      const seq = (events.at(-1)?.seq ?? 0) + 1;
      mkdirSync(this.eventsDir(id), { recursive: true });
      try {
        writeJson(join(this.eventsDir(id), `${seq}.json`), { seq, ...event }, true);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        if (attempt === 5) throw new LrError(`Evaluation #${id} kept changing while this was checked: run the command again.`);
        continue;
      }
      const after = this.remarks(this.get(id));
      return remarks.map((n) => after[n - 1]!);
    }
  }

  /** Stores an event in a file of its own, under the next free number. */
  private addEvent(id: number, ev: Unsequenced): void {
    addNumbered(this.eventsDir(id), (seq) => ({ seq, ...ev }));
  }

  /**
   * Copies the screenshots verify took while running the evidence into the evaluation,
   * as it does the manifest's files: the page shows them, and the next reviewer of the slot gets the checkout cleaned.
   * Only files of that checkout are taken.
   */
  private storeRunMedia(id: number, agent: string, runs: EvidenceRun[], stored: EvidenceRun[] = []): EvidenceRun[] {
    const checkout = this.reviewer(id, agent).checkout;
    const root = existsSync(checkout) ? realpathSync(checkout) : null;
    let n = 0;
    // A screenshot gets a name of its own; a script keeps its place beside its test data, in a folder of its run.
    const asMedia = (_run: EvidenceRun, source: string) => {
      const base = safeFileName(basename(source));
      let name = `${agent}-run-${++n}-${base}`;
      while (existsSync(join(this.filesDir(id), name))) name = `${agent}-run-${++n}-${base}`;
      return name;
    };
    // A script stays under .lr-runs/: the next pass copies it into its checkout, where a file of the branch would be overwritten.
    const asScript = (run: EvidenceRun, _source: string, rel: string) => {
      if (rel.split(/[\\/]/)[0] !== RUNS_DIR) throw new LrError(`The run of ${run.evidence} gives a script outside ${RUNS_DIR}/: ${rel}. Save a script and its test data under ${RUNS_DIR}/ in your checkout: the next pass copies them into its own.`);
      return storedScriptName(agent, run.evidence, rel);
    };
    const copy = (run: EvidenceRun, p: string, named: (run: EvidenceRun, source: string, rel: string) => string) => {
        if (!root) throw new LrError(`The reviewer's checkout ${checkout} is gone: its screenshots cannot be taken. Run lr brief ${id} again.`);
        const file = isAbsolute(p) ? resolve(p) : resolve(root, p);
        if (!existsSync(file) || !statSync(file).isFile()) throw new LrError(`The run of ${run.evidence} gives a file that does not exist: ${p} (looked for ${file}).`);
        const source = realpathSync(file);
        const rel = relative(root, source);
        if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new LrError(`The run of ${run.evidence} gives a file outside your checkout: ${p}. Save screenshots under .lr-runs/ in it.`);
        const st = statSync(source, { bigint: true });
        if (st.size > ATTACHMENT_MAX_BYTES) throw new LrError(`${p} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB.`);
        const name = named(run, source, rel);
        mkdirSync(dirname(join(this.filesDir(id), name)), { recursive: true });
        writeFileSync(join(this.filesDir(id), name), readAttachment({ path: p, source, dev: st.dev, ino: st.ino }));
        return name;
    };
    // A run carried from an earlier pass has its media in the evaluation already.
    return runs.map((run) => stored.includes(run) ? run : ({
      ...run,
      media: run.media.map((p) => {
        if (!MEDIA_EXT.includes(extOf(p))) throw new LrError(`The run of ${run.evidence} gives ${p}, which is no image or video (${MEDIA_EXT.join(", ")}).`);
        return copy(run, p, asMedia);
      }),
      script: run.script.map((p) => copy(run, p, asScript)),
    }));
  }

  /**
   * The scripts verify saved to make each evidence item's human proof, from its latest run that
   * saved one, on any commit: the next pass runs them again. Evidence whose steps changed since starts anew.
   */
  private savedScripts(e: Evaluation): { evidence: string; files: string[] }[] {
    const latest = new Map<string, string[]>();
    for (const { run, now, before } of this.pastVerifyRuns(e)) {
      if (now && before && now.how === before.how && now.shows === before.shows && run.script?.length) latest.set(run.evidence, run.script);
    }
    return [...latest].map(([evidence, files]) => ({ evidence, files }));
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

// Each command on evaluations keeps what git answers to its reads (g.keepingReads): it reads the
// same refs and config many times over. A method that waits for a change must not be listed here.
for (const name of ["view", "diffOf", "forBranch", "ofBranch", "analyze", "forReview", "forVerify", "openBranch", "setAgents", "brief", "submit", "respond", "settle", "sweep"] as const satisfies readonly (keyof Evals)[]) {
  const method = Evals.prototype[name] as (...args: unknown[]) => unknown;
  Object.defineProperty(Evals.prototype, name, {
    writable: true,
    configurable: true,
    value(this: Evals, ...args: unknown[]) {
      return g.keepingReads(() => method.apply(this, args));
    },
  });
}

const replaced = (agent: string) => `Agent ${agent} was replaced by a later pass: its result is no longer taken.`;
const handedIn = (agent: string) => `Agent ${agent} already handed in its result.`;
const noAnalysis = (head: string, analyze: string) =>
  `Verify checks the branch's analysis, and ${head} has none yet: write a manifest (lr help manifest) and run ${analyze} first.`;

/** An event before it gets its number. */
type Unsequenced = OmitEach<EvalEvent, "seq">;

/** Omit, taken on each member of a union: the result stays a union of its members. */
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The passes each lr brief, lr verify or lr review adds: one file per brief, numbered by how many passes came before. */
const BRIEF = "brief-";
const briefFile = (n: number) => `${BRIEF}${n}.json`;

/** The shape of the stored evaluations: one an older lr wrote is left alone, and the branch gets a new one. */
const FORMAT = 4;

/** What never changes in an evaluation: its branch and target. */
interface StoredBranch {
  format: typeof FORMAT;
  id: number;
  base: string;
  head: string;
  createdAt: string;
  createdBy: string;
  /** The claim file of a local branch's evaluation: it counts only while that claim names it. */
  claim?: string;
}

/** The commits the evaluation is at: the latest lr analyze or a new pass saw. */
type StoredCommits = Pick<EvaluationSpec, "baseSha" | "headSha">;

/** One analysis, as lr analyze wrote it: never changed, so that a pass at work keeps what its prompt showed. */
export type StoredAnalysis = Pick<EvaluationSpec, "intent" | "updatedAt" | "criteria" | "manifest"> & {
  /** What it was made from (see fingerprint): an lr analyze given the same keeps it. */
  given: string;
};

/** What an analysis is made from: the intent, the criteria, the manifest as written and the content of its files. */
function fingerprint(intent: string, criteria: Criterion[], m: Manifest | null, sources: Map<string, Attachment>): string {
  const h = createHash("sha256").update(JSON.stringify([intent, criteria, m]));
  for (const [p, file] of [...sources].sort(([a], [b]) => a.localeCompare(b))) h.update(`\0${p}\0`).update(readAttachment(file));
  return h.digest("hex");
}

/** The numbers of a folder's `<prefix><n>.json` files, in order. */
function numbered(dir: string, prefix = ""): number[] {
  if (!existsSync(dir)) return [];
  const re = new RegExp(`^${prefix}(\\d+)\\.json$`);
  return readdirSync(dir)
    .flatMap((n) => re.exec(n)?.[1] ?? [])
    .map(Number)
    .sort((a, b) => a - b);
}

/** Writes a file under the next free number of a folder, from 1: a number another writer took is skipped. */
function addNumbered(dir: string, data: (n: number) => unknown): number {
  mkdirSync(dir, { recursive: true });
  for (let n = (numbered(dir).at(-1) ?? 0) + 1; ; n++) {
    try {
      writeJson(join(dir, `${n}.json`), data(n), true);
      return n;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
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
export function validateAgents(agents: NewAgent[], defs: Criterion[], from = 0): Omit<AgentSpec, "baseSha" | "headSha" | "asked" | "analysis" | "seen">[] {
  const ids = defs.map((d) => d.id);
  if (!Array.isArray(agents) || !agents.length) throw new LrError("Add at least one agent.");
  const chosen = agents.map((a, i) => {
    if (!RUNNERS.some((r) => r.id === a.runner)) throw new LrError(`Unknown agent runner: ${a.runner}`);
    const criteria = [...new Set(a.criteria ?? [])];
    if (!criteria.length) throw new LrError(`Agent ${i + 1} has no criterion to evaluate.`);
    for (const c of criteria) {
      if (!ids.includes(c)) throw new LrError(`Unknown criterion: ${c}. This evaluation's criteria: ${ids.join(", ")}.`);
    }
    const effort = a.effort?.trim() || null;
    if (effort && !EFFORTS[a.runner].includes(effort)) throw new LrError(`Unknown reasoning level for ${a.runner}: ${effort}. Known: ${EFFORTS[a.runner].join(", ")}.`);
    if (criteria.includes(VERIFY) && criteria.length > 1) throw new LrError("Verify runs alone, apart from the other criteria: give it an agent of its own.");
    return { id: `a${from + i + 1}`, runner: a.runner, model: a.model?.trim() || null, effort, criteria: ids.filter((c) => criteria.includes(c)) };
  });
  const twice = chosen.flatMap((a) => a.criteria).filter((c, i, all) => all.indexOf(c) !== i);
  if (twice.length) throw new LrError(`${[...new Set(twice)].join(", ")} is given to two reviewers: one pass per criterion at a time.`);
  return chosen;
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
