import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CRITERION_ID, criteriaDirs, loadCriteria, writeDefaultCriteria } from "../core/criteria.ts";
import { Evals, type NewAgent } from "../core/evals.ts";
import * as g from "../core/git.ts";
import { readConfig, writeConfig } from "../core/config.ts";
import { GROUP_ORDER, lastObjection, remarkWhere, sortRemarks, userAcceptedItems, waitingFor, type RemarkGroup } from "../core/remarks.ts";
import { remarkParts } from "../core/finding-text.ts";
import { ACCEPTED_UNPROVED, checkScore, markText, DEFAULT_CRITERIA, EFFORTS, VERIFY, STATE_LABEL, isOpen, isCheck, isCheckOk, checkMark, weakAgent, LrError, RUNNERS, type ContextKind, type CriterionId, type Evaluation, type Manifest, type Remark, type RunnerId } from "../core/model.ts";
import { fileLink, remarkFile, readPageData, writePage, type PageAssets } from "../core/page.ts";
import { IMAGE_EXT, extOf, itemKind } from "../core/manifest.ts";
import { ruleText, verifyRuns, proofOf, contextNotes, itemOk, unconfirmed, evalStatus, verifyStatus, verifyWaiting, overall, reviewers, latest, summarize } from "../core/scores.ts";
import { verifyItems } from "../core/manifest.ts";
import { agentHome, defaultHome, installAgents, installSkills, skillHomes } from "../core/skills.ts";
import { AXES, AXIS_NAMES, parsePullRequest, pullRequestNumber, ratesTip, ratingLine } from "../core/chunks.ts";
import { chunksDepthFirst, createChunks, escapeMarkdown, findSplit, isWebUrl, linkPullRequests, listChanges, loadSplit, oneLine, saveSplit, splitMarkdown, type Changes, type Protected, type Split } from "../core/split.ts";
import { VERSION } from "../core/version.ts";
import { MANIFEST_HELP } from "./manifest-help.ts";
import { SPLIT_HELP } from "./split-help.ts";
import { briefedCommits, readImpact, withRatings, writeImpactPrompt, type ImpactTarget } from "../core/impact.ts";
import { IMPACT_HELP } from "./impact-help.ts";
import { isObj } from "../core/reader.ts";
import { extractJson } from "../core/prompt.ts";
import { RESPOND_HELP } from "./respond-help.ts";

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  out: (s: string) => void;
  err: (s: string) => void;
  /** The command that runs this lr, for the reviewers' prompts (lr submit). */
  self?: string;
  /** The home folder the skills install into (tests set it). */
  home?: string;
  /** Opens a file in the default browser (lr page --open). */
  open?: (path: string) => void;
  /** The built UI to inline in pages; tests pass their own. Undefined loads it from the build. */
  assets?: PageAssets | null;
  /**
   * A pull request's link and the branch it goes into, as gh reads them (lr review --pr): bin.ts asks gh, tests give
   * their own. The link names the repository a bare number belongs to, which may not be origin's in a fork's clone.
   */
  pullRequest?: (root: string, pr: string) => { base: string; url: string };
}

/** The usage of lr analyze, in lr help and alone in lr help analyze. */
export const ANALYZE_USAGE = `  lr analyze --manifest FILE [--pr NUMBER|URL | --head H] [--base B] [--intent TEXT] [--worktree-criteria] [--json]
      Records the analysis of a branch: what was asked (the intent) and how to see it is done (the
      acceptance criteria, the invariants, the assumptions, the decisions and the evidence), as JSON (lr help
      manifest gives the format). It writes the branch's page and prints its link. It runs no
      agent and starts no review: verify and the reviewers are separate calls. Run again, it
      replaces the analysis and keeps every remark and response.
        --pr       a GitHub pull request, by its number or link, instead of the current branch:
                   placed as lr review places it, so both share its evaluation. Its head is
                   fetched into the branch lr/pr-N, unless one of your branches evaluated against
                   the same target is at its commit (then that branch takes the analysis)
        --base     the target; by default the one the branch was last evaluated against, else
                   the default branch; for a pull request, the branch it goes into (gh reads it)
        --head     the branch to analyze instead of the current one
        --intent   a short text kept with the evaluation, for lr list --json and the reviewers'
                   prompts; the page and lr show keep the manifest's request
        --worktree-criteria  use the working tree's criteria instead of the base's
        --json     the evaluation's id, head, base, head commit, pull request number and page
`;

/** The usage of lr impact, in lr help and alone in lr help impact. */
export const IMPACT_USAGE = `  lr impact [--pr NUMBER|URL | --head H] [--base B] [--branch]
      Writes the prompt of an agent that rates how much care the change needs, on three axes,
      each low, medium or high, with why and the code it is based on: blast radius, behavioral
      complexity and potential damage. It prints the line to give that agent, a new subagent of
      its own. Any time: the skill runs it after each lr analyze, and after a split into more
      than one pull request.
      It rates the branch as a whole (the Analysis tab and lr show --pr show it), or, when its
      head was split into more than one pull request, each one (the Split tab and lr split
      --markdown show them).
        --pr       a GitHub pull request, placed as lr review places it
        --head     the branch to rate instead of the current one
        --base     the target; by default the one the branch was last evaluated against, else
                   the default branch; for a pull request, the branch it goes into (gh reads it)
        --branch   the branch as a whole, even when its head was split
  lr impact --submit FILE
      Records the ratings the agent wrote. The agent runs it. lr help impact gives the axes and
      what lr refuses.
`;

/** The usage of lr verify, in lr help and alone in lr help verify. */
export const VERIFY_USAGE = `  lr verify [--agent RUNNER[:MODEL][@EFFORT]] [--pr NUMBER|URL] [--run] [--base B] [--replace] [--json]
      One pass of verify on the branch's analysis: does the change do what was asked? It runs the
      evidence, makes each acceptance criterion's human proof (what a reader sees on the page),
      checks that the acceptance criteria cover the request and judges the assumptions and the
      decisions, each item ✓ or ✗, with no score; it does not judge the code. An assumption
      nothing backs goes to the user to confirm. A ✗ opens a remark to fix, unless one is
      open on that item already or the user accepted the item unproved (lr settle). It writes
      verify's brief: the analysis, verify's earlier remarks with their states, and the owner's
      answers (lr respond), each to judge. Evidence that passed
      in an earlier pass on the same commit, with the same steps, is not run again. Refused on a
      branch with no analysis: run lr analyze first. lr runs one pass: the request says how many.
      To align a branch, ask your agent to "align" it: the loopreview skill runs lr analyze and
      lr impact, then lr verify again after each set of fixes, until a pass leaves no verify
      remark open.
        --agent    verify's agent; by default the user's (lr config verify)
        --pr       a GitHub pull request, by its number or link, that lr analyze --pr analysed: its
                   head is fetched into the branch lr/pr-N, unless one of your branches evaluated
                   against the same target is at its commit (then that branch is verified)
        --run      lets verify run a fetched pull request's code, and so its evidence: only for one
                   you trust. Without it, verify reads that code and records the evidence as not run
        --base     the target; by default the one the branch was last evaluated against, else the
                   default branch; for a pull request, the branch it goes into (gh reads it)
        --replace  drops a verify pass still at work (one that stopped without handing in)
        --json     the pass as lr brief --json gives it, instead of how to launch it
`;

export const USAGE = `lr: evaluate a branch with agents that report the problems in its code.

A branch has one evaluation per target branch, which lives as long as the branch: its analysis
(the manifest), every pass of a reviewer, and every remark they raised, each with its state and
its history. A new commit adds to it. Commands without an id take the one lr analyze, lr verify
or lr review last used.

Each command runs one pass and stops: how many passes run, and when to stop, is the request's
call (the loopreview skill reads it), not lr's.

${ANALYZE_USAGE}
${VERIFY_USAGE}
${IMPACT_USAGE}
  lr brief [<id>] [--verify | --agent SPEC …] [--replace] [--json]
      Adds passes to the evaluation, on the branch's head and its latest analysis, and gets them
      ready: a checkout of their head and a prompt each. Without --verify or --agent, gets
      ready again the passes that did not hand in their result. Launch one new subagent per
      reviewer, on its model and reasoning level, and give it only: Read <its prompt> and do what
      it says. Each pass re-checks the open remarks of its criteria, answered or not, then hunts
      for new ones. A criterion waits only for its own pass still at work.
        --verify   verify, with the user's default agent (lr config verify)
        --replace      drop the passes still at work on these criteria (a reviewer that stopped
                       without handing in): their results are no longer taken. A pass is
                       dropped whole: lr warns of its other criteria, left with no pass
        --agent SPEC   one per reviewer: RUNNER[:MODEL][@EFFORT]=CRITERIA, e.g. "codex@high=bugs,security" (in quotes: PowerShell drops the commas otherwise)
                       levels: ${RUNNERS.map((r) => `${r.id} ${EFFORTS[r.id].join("|")}`).join("; ")}

  lr review --criterion ID[,ID…] [--agent RUNNER[:MODEL][@EFFORT]] [--pr NUMBER|URL] [--run] [--base B]
            [--worktree-criteria] [--replace] [--json]
      One pass of one reviewer on these criteria, on the current branch or on a GitHub pull
      request. It takes the branch's evaluation, or makes one: with an analysis, the reviewer
      reads it; without, it judges the changes against the base alone. It writes the reviewer's
      brief, as lr brief does: its own remarks with their states and the owner's answers, never
      another reviewer's. Never refused for remarks left unanswered.
        --agent    the reviewer's agent; by default the user's (lr config verify)
        --base     the target; by default the one the branch was last evaluated against, else
                   the default branch; for a pull request, the branch it goes into (gh reads it)
        --pr       a GitHub pull request: its head is fetched into the branch lr/pr-N (a bare
                   number from the repository gh names), unless
                   one of your branches evaluated against the same target is at its commit
                   (then that branch is reviewed, with its analysis)
        --run      lets the reviewer of a fetched pull request run its code (install, build,
                   tests): only for one you trust. Without it, every reviewer of a fetched pull
                   request, lr brief's included, reads the code only
        --worktree-criteria  use the working tree's criteria instead of the base's

  lr submit [<id>] <agent> [FILE] [--repo DIR]
      Hands in a reviewer's result (by default the file its prompt names), checks it and rewrites
      the page. The reviewers run it, with --repo: a folder of the repository evaluated.

  lr respond [<id>] --file FILE
      Records the owner's answers to open remarks, at the branch's head: fixed (with where the fix
      is) or disputed (with the reason). Any open remark, any time: the next pass of its reviewer
      judges the answer. lr help respond gives the format.

  lr settle [<id>] <remark> --accept|--refuse [--note TEXT]
      Records the user's ruling on a dispute the reviewer refused: accepted, the remark is
      closed; refused, the owner fixes it. Accepting a dispute verify refused takes its item
      unproved: it stays ✗, and verify's verdict with it, but opens no new remark until the owner
      rewrites the item in the manifest.

  Without <id>, lr brief, submit, respond, settle, page and show take the evaluation of the
  current branch. From a branch, they refuse the id of another branch's evaluation, unless
  --other-branch is given (an evaluation analysed with lr analyze --head from this checkout).
  A detached HEAD takes any id.

  lr criteria [--base B | --worktree-criteria] [--json]  The available criteria and their source.
  lr criteria init [--local]  Writes LoopReview's criteria into ~/.loopreview/criteria (--local: this
                              repository's), one Markdown file each, to edit, remove or add to.
                              The base branch's folder wins over yours; with neither, LoopReview's apply.
  lr config [verify SPEC | verify --unset]
                              The user's settings: the agent that runs verify when the
                              user names none, as RUNNER[:MODEL][@EFFORT] (e.g. claude:opus@medium).
  lr page [<id>] [--open]     Writes the page of an evaluation again and prints its path.
  lr list [--json]            The evaluations of this repository.
  lr show [<id>] [--json|--markdown|--pr]  An evaluation's verdict: verify's latest pass with its
                              check (✓ or ✗, ? when left to the user to confirm) of each
                              assumption and decision, the coverage, each criterion and its
                              human proof, each invariant and each evidence run, then the remarks
                              by who acts next: those the user settles, those to fix, worst
                              first, each with its number, state, problem, how its reviewer knows
                              and fix (or the reviewer's last objection), the minor
                              ones, those waiting for a reviewer's verdict, and the closed ones.
                              --markdown: the remarks as a table to send the user as is, each
                              number linking to the remark's page, the fixed and verified ones left out.
                              --pr: a pull request's description, without the evaluation: the
                              intent, the departing decisions, the criteria and invariants with
                              their evidence's runs, and the screenshots' paths.

  lr split [--base B] [--head H] [--json]
      Lists the changes of H (the current branch) against B, numbered C1, C2…, to group them
      into chunks: one pull request each, reviewable and mergeable on its own. With the intent
      and the decisions of the branch's analysis, when it has one. No analysis nor review needed.
  lr split --plan FILE [--base B] [--head H] [--force] [--json]
      Makes one branch per chunk of the plan, from the merge base, or from the branch of the chunk
      it comes after. The current branch stays as it is. --force replaces branches that exist.
      The branch's page shows the split in its Split tab, with the open remarks on each chunk's
      code: lr split --plan makes the page when a local branch has none. lr help split gives the
      plan's format.
  lr split --link BRANCH=URL [--link BRANCH=URL …]
      Records the pull request of each chunk (http or https).
  lr split --markdown [--chunk BRANCH]
      Prints the split as a section of a pull request's description, the pull request of --chunk
      marked. Both work on the split branch or on one of its chunks.

  lr install-skills [--local | --dir D]
      Installs the agent skill (loopreview) for every harness: ~/.claude/skills (Claude
      Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…), and the Claude Code agent
      the reviewers run as: ~/.claude/agents/lr-reviewer.md. --local installs in this project,
      --dir only the skill, in one folder.
  lr version
  lr help manifest            The format of the manifest (lr analyze takes it).
  lr help respond             The format of the owner's answers.\n`;

const CHANGE_OPTIONS = {
  base: { type: "string" },
  head: { type: "string" },
  intent: { type: "string" },
  manifest: { type: "string" },
  "worktree-criteria": { type: "boolean" },
} as const;

/** Criterion ids; whether the evaluation has them is checked when the agents are set. */
function parseCriteria(list: string): CriterionId[] {
  const ids = list.split(",").map((s) => s.trim()).filter(Boolean);
  for (const id of ids) if (!CRITERION_ID.test(id)) throw new LrError(`Invalid criterion id: ${id}.`);
  return ids;
}

function parseRunner(r: string): RunnerId {
  if (!RUNNERS.some((x) => x.id === r)) throw new LrError(`Unknown runner: ${r}. Known: ${RUNNERS.map((x) => x.id).join(", ")}.`);
  return r as RunnerId;
}

/** "codex:o3@high=bugs,security" → an agent. */
export function parseAgent(spec: string): NewAgent {
  const m = /^([a-z]+)(?::([^=@]+))?(?:@([a-z]+))?=(.+)$/.exec(spec.trim());
  if (!m) throw new LrError(`Invalid --agent "${spec}": expected RUNNER[:MODEL][@EFFORT]=CRITERIA, e.g. "claude@high=bugs,security" (in quotes).`);
  return { runner: parseRunner(m[1]!), model: m[2] ?? null, effort: m[3] ?? null, criteria: parseCriteria(m[4]!) };
}

/** A text file, without the byte order mark some editors write first. */
function readText(file: string, what: string): string {
  try {
    return readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch {
    throw new LrError(`Cannot read ${what} ${file}.`);
  }
}

/** A JSON file the owner wrote. */
function readJsonFile(io: Io, path: string, what: string): unknown {
  const text = readText(resolve(io.cwd, path), what);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new LrError(`${what[0]!.toUpperCase()}${what.slice(1)} is not valid JSON: ${(e as Error).message}`);
  }
}

function readManifest(io: Io, path: string | undefined): { manifest: unknown; manifestDir: string } {
  if (!path) throw new LrError("Pass --manifest: a JSON file with the intent, the acceptance criteria, the invariants, the assumptions, the decisions and the evidence. Run lr help manifest for the format.");
  return { manifest: readJsonFile(io, path, "the manifest"), manifestDir: dirname(resolve(io.cwd, path)) };
}

const home = (io: Io) => io.home ?? defaultHome();

/**
 * The base commit lr analyze would read the policy from for the current branch: the local base,
 * or its upstream when that one is ahead (see git.pickBase). The base ref itself with no common history.
 */
function policyCommit(root: string, base: string): string {
  const ref = g.resolveBase(root, base);
  const head = g.revParse(root, "HEAD");
  return (head && g.pickBase(root, ref, head)?.tip) || ref;
}

/** The criteria an evaluation gets: from the base commit the diff starts from, unless the user asks for the working tree's. */
const policyOf = (io: Io, root: string, base: string, worktree: boolean | undefined) =>
  worktree ? loadCriteria(root, home(io)).criteria : (tip: string) => loadCriteria(root, home(io), tip, base).criteria;

interface ChangeValues {
  base?: string;
  head?: string;
  intent?: string;
  manifest?: string;
  "worktree-criteria"?: boolean;
}

/** The analysis of a branch, from a manifest read beforehand (readManifest). */
function recordAnalysis(io: Io, evals: Evals, values: ChangeValues & { head: string }, manifest: ReturnType<typeof readManifest>): ReturnType<Evals["analyze"]> {
  const { head } = values;
  const base = values.base ?? g.defaultBase(evals.root);
  if (!base) throw new LrError("No default branch found: pass --base.");
  return evals.analyze({ base, head, intent: values.intent ?? "", criteria: policyOf(io, evals.root, base, values["worktree-criteria"]), createdBy: g.userName(evals.root), ...manifest });
}

/** Writes the evaluation's page, and warns of the screenshots too large to embed in it. */
function pageWithMedia(io: Io, evals: Evals, id: number): string {
  const path = page(io, evals, id);
  const heavy = notEmbedded(path);
  if (heavy.length)
    io.err(`Too large to embed in the page: ${heavy.join(", ")}. A harness preview shows the page alone and cannot load them: crop each screenshot to what it proves, and keep it small.\n`);
  return path;
}

/**
 * lr analyze: the analysis of the current branch, of --head, or of the pull request --pr names,
 * placed as lr review places it (pullRequestTarget), so that both tools share its evaluation.
 */
function analyze(io: Io, evals: Evals, values: ChangeValues & { pr?: string }): { result: ReturnType<Evals["analyze"]>; pull: number | null } {
  if (values.pr !== undefined && values.head !== undefined) throw new LrError("--pr takes the pull request's head: leave out --head.");
  const manifest = readManifest(io, values.manifest);
  if (values.pr === undefined) {
    // The branch against the target lr review takes, so that both add to the branch's evaluation.
    const head = values.head ?? g.currentBranch(io.cwd);
    if (!head) throw new LrError("No current branch (detached HEAD): run lr analyze from the branch to analyze, or give --head or --pr.");
    return { result: recordAnalysis(io, evals, { ...values, head, base: values.base ?? evals.forBranch(head)?.evaluation.base }, manifest), pull: null };
  }
  // A manifest that is not valid stops lr before it fetches a pull request.
  evals.checkManifest(manifest.manifest, manifest.manifestDir);
  const pr = pullRequestTarget(io, evals, values.pr, values.base);
  return { result: recordAnalysis(io, evals, { ...values, head: pr.head, base: pr.base }, manifest), pull: pr.number };
}

const page = (io: Io, evals: Evals, id: number) => writePage(evals, id, io.assets === undefined ? undefined : io.assets);

const bar = (score: number | undefined) => (score === undefined ? "  –" : String(score).padStart(3));

/** The --agent spec that launches the same reviewer again. */
export const agentSpec = (a: { runner: string; model: string | null; effort?: string | null; criteria: string[] }) =>
  `${a.runner}${a.model ? `:${a.model}` : ""}${a.effort ? `@${a.effort}` : ""}=${a.criteria.join(",")}`;

const agentHow = (a: { runner: string; model: string | null; effort?: string | null }) =>
  [a.runner, a.model ?? "default model", a.effort ? `reasoning ${a.effort}` : "default reasoning"].join(", ");

/** The summary of the agent whose score is the criterion's (the lowest), so the two never disagree. */
export function criterionSummary(e: Evaluation, c: CriterionId): string | undefined {
  const all = e.agents.flatMap((a) => (a.status === "done" && a.criteria.includes(c) ? (a.result?.summary.filter((x) => x.criterion === c) ?? []) : []));
  return all.sort((a, b) => a.score - b.score)[0]?.summary;
}

/** The passes in one line: identical reviewers grouped ("claude, opus, reasoning low ×7"). */
export function agentsLine(e: Evaluation): string {
  const groups = new Map<string, number>();
  for (const a of e.agents) groups.set(agentHow(a), (groups.get(agentHow(a)) ?? 0) + 1);
  const waiting = e.agents.filter((a) => a.status === "waiting").length;
  return `${e.agents.length} ${e.agents.length === 1 ? "pass" : "passes"} (${[...groups].map(([how, n]) => (n > 1 ? `${how} ×${n}` : how)).join("; ")})${waiting ? `, ${waiting} still at work` : ""}`;
}

const criterionName = (e: Evaluation, c: CriterionId) => e.criteria.find((d) => d.id === c)?.name ?? c;

/** A cell of a Markdown table: on one line, its pipes escaped. */
const cell = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();

/**
 * The remarks as a Markdown table, to send the user as is: the open ones first, minor ones
 * included, then the closed ones, each number linking to the remark's page. A remark fixed and
 * verified is left out: nothing is left to do or decide about it, and the page keeps it.
 */
export function remarksTable(e: Evaluation, remarks: Remark[], link: (n: number) => string): string {
  if (!remarks.length) return reviewers(e).some((a) => a.status === "done") || verifyStatus(e) === "done" ? "No remarks: the reviewers found nothing.\n" : "No remarks yet: no reviewer has handed in.\n";
  const shown = remarks.filter((r) => r.state !== "verified");
  if (!shown.length) return "No remarks left: every one is fixed and verified.\n";
  const groups = sortRemarks(shown);
  const rows = GROUP_ORDER.flatMap((g) => groups[g]).map(
    (r) => `| [${r.number}](${link(r.number)}) | ${markText(r.criterion, r.score)} | ${cell(criterionName(e, r.criterion))} | ${r.label ? `\`${r.label}\` ` : ""}${cell(r.title)} | ${STATE_LABEL[r.state]} |`,
  );
  return ["| Id | Mark | Criterion | Title | State |", "|---|---|---|---|---|", ...rows].join("\n") + "\n";
}

/**
 * A pull request's description, for its reader: the intent, the decisions that depart from it,
 * the criteria and invariants with their evidence's runs, and the screenshots to upload. Nothing
 * about the evaluation itself.
 */
export function markdownSummary(e: Evaluation, fileOf: (name: string) => string, tip = e.headSha): string {
  const m = e.manifest;
  const impact = impactSection(e, tip);
  if (!m) return impact ? `${impact}\n` : "";
  const out = [m.intent.request.split("\n").map((l) => `> ${l}`).join("\n") + (m.intent.link ? `\n>\n> ${m.intent.link}` : ""), m.intent.why];
  const departs = m.decisions.filter((d) => d.departs);
  if (departs.length) {
    out.push(
      "### Where the change departs from the request\n\n" +
        departs.map((d) => `- **${d.what}**: ${d.why}${d.agreed ? `\n  Agreed: ${d.agreed}` : ""}`).join("\n"),
    );
  }
  const runs = verifyRuns(latest(e));
  const MARK = { pass: "✅", fail: "❌", not_run: "⏸️", waiting: "⏳" } as const;
  const mark = (id: string) => MARK[proofOf(m, id, runs)];
  out.push("### Acceptance criteria\n\n" + m.acceptance_criteria.map((c) => `- ${mark(c.id)} ${c.what}`).join("\n"));
  if (m.invariants.length) out.push("### Invariants\n\n" + m.invariants.map((x) => `- ${mark(x.id)} ${x.what}`).join("\n"));
  const shots = m.evidence.flatMap((x) => (runs.get(x.id)?.media ?? []).map((name) => `- ${x.expect}: ${fileOf(name)}`));
  if (shots.length) out.push(`### Screenshots\n\n${shots.join("\n")}`);
  if (impact) out.push(impact);
  return out.join("\n\n") + "\n";
}

/**
 * The branch's impact for the reader of its pull request: each level with why, when lr impact rated
 * the commit the branch is at (`tip`). Each why is text, with no link or mention of its own.
 */
function impactSection(e: Evaluation, tip: string): string {
  if (!e.impact || !ratesTip(e.impact, tip)) return "";
  const r = e.impact.rating;
  return `### Impact\n\n${AXES.map((a) => `- ${AXIS_NAMES[a]}, ${r[a].level}: ${escapeMarkdown(r[a].why)}`).join("\n")}`;
}

/** The branch's impact in one line, as lr show prints it: its levels, or why there are none for the commit the branch is at (`tip`). */
export function impactLine(e: Evaluation, tip = e.headSha): string {
  if (!e.impact) return "not rated yet (lr impact)";
  const line = ratingLine(e.impact.rating);
  return ratesTip(e.impact, tip) ? line : `${line}, rated at ${e.impact.headSha.slice(0, 10)}: the branch moved since, run lr impact to rate it again`;
}

/** How lr show names each kind of verify item. */
const ITEM_KIND: Partial<Record<ContextKind, string>> = { assumption: "Assumption", decision: "Decision", acceptance_criterion: "Criterion", invariant: "Invariant", evidence: "Evidence expects" };

function printEval(e: Evaluation, remarks: Remark[], again: string, pagePath: string, tip: string, out: (s: string) => void) {
  const shown = latest(e);
  const scores = overall(shown);
  const name = (c: CriterionId) => criterionName(e, c);
  out(`Evaluation #${e.id}: ${e.head} → ${e.base} at ${e.headSha.slice(0, 10)} (${evalStatus(e)})${e.agents.length ? ` · ${agentsLine(e)}` : ""}\n`);
  out(`Impact: ${impactLine(e, tip)}\n`);
  const byItem = new Map(remarks.filter((r) => isOpen(r) && r.item).map((r) => [r.item!, r] as const));
  const remarkLine = (r: Remark) =>
    out(`${markText(r.criterion, r.score, (n) => `${bar(n)}/10`).padStart(isCheck(r) ? 6 : 0)}  ${`${r.number}.`.padEnd(4)} [${name(r.criterion)}] ${r.title} (${remarkWhere(r)}) · ${STATE_LABEL[r.state]}\n`);
  /**
   * What the owner does next: answer what the reviewer said last, else judge the remark from its
   * problem and how its reviewer knows, then apply the fix. A verify remark's problem is its
   * item's note, which the verdict above shows already.
   */
  const nextStepLine = (r: Remark) => {
    const said = lastObjection(r)?.text;
    if (said) return out(`        ${said}\n`);
    if (!r.item) for (const [name, text] of remarkParts(r)) out(`        ${name}: ${text}\n`);
    if (r.proof) out(`        How we know: ${r.proof}\n`);
    if (r.fix) out(`        → ${r.fix}\n`);
  };
  const verify = verifyStatus(e);
  const hasVerify = e.criteria.some((c) => c.id === VERIFY);
  if (hasVerify) {
    if (verify === "none" || verify === "outdated")
      out(`\nVerify: ${verifyWaiting(e)}${e.manifest ? `:\n${verifyLines(again)}` : ": lr analyze writes one.\n"}`);
    else if (verify === "running") out("\nVerify: at work.\n");
    else {
      const s = scores[VERIFY];
      const summary = criterionSummary(shown, VERIFY);
      const at = shown.agents.find((a) => a.criteria.includes(VERIFY));
      out(`\nVerify: ${s === undefined ? "–" : checkMark(s)} (pass ${at?.id} at ${at?.headSha.slice(0, 10)})${summary && !isCheckOk(s ?? 0) ? `. ${summary}` : ""}\n`);
      const runs = verifyRuns(shown);
      const toConfirm = unconfirmed(shown);
      const notes = contextNotes(shown);
      const accepted = userAcceptedItems(remarks);
      const RUN = { pass: "passed", fail: "failed", not_run: "not run" } as const;
      for (const t of e.manifest ? verifyItems(e.manifest) : []) {
        const v = notes.get(t.item) ?? [];
        const ok = itemOk(v);
        const kind = itemKind(t.item);
        const id = t.item.slice(kind.length + 1);
        const run = kind === "evidence" ? runs.get(id) : undefined;
        const departs = kind === "decision" && !!e.manifest?.decisions.find((d) => d.id === id)?.departs;
        const label = departs ? "Departs" : ITEM_KIND[kind];
        const named = label ? `${label}: ${t.title}` : t.title;
        if (toConfirm.has(t.item)) {
          out(`   ?    ${named} (to confirm by the user: ${kind === "assumption" ? "nothing backs it" : "no evidence that they agreed"})\n`);
          continue;
        }
        const ran = run ? ` (${RUN[run.result]})` : "";
        const mark = `     ${ok === null ? "–" : checkMark(checkScore(ok))}`;
        if (ok !== false) {
          out(`${mark}  ${named}${ran}\n`);
          continue;
        }
        const remark = byItem.get(t.item);
        const ref = remark ? ` [remark ${remark.number}, ${STATE_LABEL[remark.state]}]` : accepted.has(t.item) ? ` [${ACCEPTED_UNPROVED}]` : "";
        out(`${mark}  ${named}${ran}${ref}\n        ${v.map((n) => n.note).filter(Boolean).join(" ")}\n`);
      }
    }
  }
  const groups = sortRemarks(remarks);
  const { toSettle, toFix, minor, toVerify, closed } = groups;
  if (!reviewers(e).length) out("\nNo detailed review yet: no reviewer of the code has run on this branch.\n");
  else {
    const counts = [`${toFix.length} to fix`, `${minor.length} minor`, toVerify.length && `${toVerify.length} to verify`, toSettle.length && `${toSettle.length} for the user to settle`, closed.length && `${closed.length} closed`];
    out(`\nRemarks: ${counts.filter(Boolean).join(" · ")}\n\n`);
    const asked = e.criteria.filter((c) => c.id !== VERIFY && reviewers(e).some((a) => a.criteria.includes(c.id)));
    out(`${asked.map((c) => `${c.id} ${scores[c.id] ?? "–"}`).join(" · ")}\n`);
    // A criterion's summary is worth reading when one of its remarks blocks the change.
    for (const c of asked) {
      const s = scores[c.id];
      const summary = criterionSummary(shown, c.id);
      if (s !== undefined && toFix.some((r) => r.criterion === c.id) && summary) out(`  ${c.id} ${s}: ${summary}\n`);
    }
  }
  // Each group's heading, and whether its remarks wait for an answer, which each line then gives.
  const shownAs: Record<RemarkGroup, [string, boolean]> = {
    toSettle: ["\nFor the user to settle, by number (the reviewer refused the owner's dispute): accepted, the remark is closed; refused, the owner fixes it (lr settle):\n", true],
    toFix: ["\nTo fix, blocking by their criterion's rule, worst first (lr respond records a fix or a dispute):\n", true],
    verify: ["\nVerify's remarks to answer:\n", true],
    minor: ["\nMinor, not blocking by their criterion's rule (fixing them is optional):\n", false],
    toVerify: ["\nAnswered, waiting for their reviewer's next pass:\n", false],
    closed: ["\nClosed:\n", false],
  };
  for (const g of GROUP_ORDER) {
    const [heading, awaitsAnswer] = shownAs[g];
    if (!groups[g].length) continue;
    out(heading);
    for (const r of groups[g]) {
      remarkLine(r);
      if (awaitsAnswer) nextStepLine(r);
    }
  }
  const last = latest(e).agents;
  if (last.length) out(`\nThe latest reviewers, for another pass: ${last.map((a) => `--agent "${agentSpec(a)}"`).join(" ")}\n`);
  out(`\nPage: ${pagePath}\n      ${fileLink(pagePath)}\n`);
}

/** The manifest's screenshots the page links to instead of holding them: a preview of the page alone cannot show them. */
function notEmbedded(pagePath: string): string[] {
  const data = readPageData(readFileSync(pagePath, "utf8"));
  const media = data.view.evaluation.manifest?.media ?? [];
  return media.flatMap((x) => [x.before, x.after]).filter((n): n is string => !!n && IMAGE_EXT.includes(extOf(n)) && !data.images?.[n]);
}

const isId = (arg: string | undefined) => arg !== undefined && /^#?\d+$/.test(arg);

function idArg(arg: string, usage: string): number {
  const id = Number(arg.replace(/^#/, ""));
  if (!Number.isInteger(id) || id < 1) throw new LrError(`Usage: ${usage}`);
  return id;
}

/** The evaluation a command without a number takes on a branch: the one lr analyze, lr verify or lr review last used. */
const latestOf = (evals: Evals, branch: string) => evals.forBranch(branch)?.evaluation ?? null;

/** The arguments that name an evaluation again from this checkout: none for the branch's own. */
function naming(evals: Evals, e: Evaluation, branch: string | null): string {
  if (branch && latestOf(evals, branch)?.id === e.id) return "";
  return branch && e.head !== branch ? `${e.id} --other-branch` : String(e.id);
}

const lrLine = (...words: string[]) => ["lr", ...words].filter(Boolean).join(" ");

/** What lr analyze tells the owner to do with the page. */
const SEND_LINK = "\nSend the user the page's link with a short summary (do not display the page inline).";

/** The options that name a pull request and a target again, for a command lr suggests: those given. */
const targetOptions = (pr: string | number | null | undefined, base: string | undefined) =>
  [pr !== undefined && pr !== null && `--pr ${pr}`, base !== undefined && `--base ${base}`].filter((x): x is string => !!x).join(" ");

/**
 * How to run verify, as lr analyze and lr show print it: lr verify, on the current
 * branch or the pull request given (with the target given, if any); lr brief for another branch,
 * which lr verify does not name.
 */
function verifyLines(again: string, given: { pull?: number | null; base?: string } = {}): string {
  if (given.pull || !again) {
    // On the current branch, lr verify takes the target the branch was last evaluated against: this one.
    const target = targetOptions(given.pull, given.pull ? given.base : undefined);
    return `  ${lrLine("verify", target)}   (one pass of verify, with the user's default agent; --agent RUNNER[:MODEL][@EFFORT] for the one they name)\n`;
  }
  return `  ${lrLine("brief", again, "--verify")}                                (the user's default agent: lr config)\n  ${lrLine("brief", again, "--agent RUNNER[:MODEL][@EFFORT]=verify")}   (the agent the user names)\n`;
}

interface Target {
  id: number;
  again: string;
}

/**
 * The evaluation a command acts on: the id given, or the evaluation of the current branch.
 * Several sessions share a repository's evaluations, so from a branch an id of another branch's
 * evaluation is refused unless the owner says it is meant (--other-branch).
 */
function target(io: Io, evals: Evals, arg: string | undefined, otherBranch: boolean | undefined, usage: string, say: (s: string) => void): Target {
  const branch = g.currentBranch(io.cwd);
  if (arg === undefined) {
    if (!branch) throw new LrError(`No current branch (detached HEAD): name the evaluation. Usage: ${usage}`);
    const found = evals.forBranch(branch);
    if (!found) throw new LrError(`No evaluation of branch ${branch}: run lr analyze or lr review, or name the evaluation. Usage: ${usage}`);
    const { evaluation: e, others } = found;
    const also = others.length ? ` The branch has others: ${others.map((x) => `#${x.id} (against ${x.base})`).join(", ")}; give a number to use one.` : "";
    say(`Evaluation #${e.id}: the one branch ${branch} was last analysed or reviewed for, against ${e.base}.${also}\n`);
    return { id: e.id, again: "" };
  }
  const e = evals.get(idArg(arg, usage));
  if (branch && e.head !== branch && !otherBranch) {
    const own = latestOf(evals, branch);
    throw new LrError(
      `Evaluation #${e.id} is of branch ${e.head}, and this checkout is on ${branch}` +
        (own ? `, whose evaluation is #${own.id}: run the command without an id to use it.` : `, which has no evaluation.`) +
        ` To use #${e.id} anyway (a branch analysed from this checkout with lr analyze --head), add --other-branch.`,
    );
  }
  return { id: e.id, again: naming(evals, e, branch) };
}

/**
 * Text for the terminal: lr prints what reviewers and owners wrote (titles, notes, responses), and
 * a control character in it could move the cursor, clear the screen or hide a line. Tabs and new
 * lines stay; JSON output escapes them anyway.
 */
export const printable = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");

/** What the branch's analysis says to group the changes by: its intent and its decisions. */
function analysisToGroupBy(m: Manifest | null): string {
  if (!m) return "";
  const decisions = m.decisions.map((d) => `  ${d.id}: ${oneLine(d.what)}\n`).join("");
  return `\nThe branch's analysis, to group the changes by subject:\nIntent: ${oneLine(m.intent.request)}\n${decisions ? `Decisions:\n${decisions}` : ""}`;
}

function printChanges(all: Changes, m: Manifest | null, out: (s: string) => void): void {
  const added = all.changes.reduce((s, c) => s + c.added, 0);
  const removed = all.changes.reduce((s, c) => s + c.removed, 0);
  out(`${all.changes.length} changes against ${all.base} (+${added} -${removed}), head ${all.headSha}:\n`);
  let file = "";
  for (const c of all.changes) {
    if (c.file !== file) {
      file = c.file;
      out(`${file}\n`);
    }
    const where = c.wholeFileReason ? `whole file (${c.wholeFileReason})` : c.headLines ? `lines ${c.headLines.start}-${c.headLines.end}` : "";
    out(`  ${c.id.padEnd(5)} +${c.added} -${c.removed}  ${where}${c.firstChangedLine ? `  ${c.firstChangedLine}` : ""}\n`);
  }
  out(analysisToGroupBy(m));
  out(`\nGroup them into chunks in a plan (lr help split), with "head": "${all.headSha.slice(0, 12)}", then: lr split --plan FILE\n`);
}

function printSplit(split: Split, out: (s: string) => void): void {
  const shared = [...new Set(split.chunks.flatMap((c) => c.sharedChangeIds))];
  out(
    `${split.chunks.length} branches made, your branch left as it is:\n` +
      chunksDepthFirst(split)
        .map(({ chunk: c, depth }) => `${"  ".repeat(depth + 1)}${c.branch}  +${c.added} -${c.removed}  → pull request into ${c.pullRequestBase}\n${"  ".repeat(depth + 1)}    ${c.title}\n`)
        .join("") +
      (shared.length ? `\nIn several chunks: ${shared.join(", ")}. Merged together, git takes the same change once.\n` : "") +
      `\nCheck that each one builds and passes its tests on its own${
        split.chunks.length > 1 ? ", then get an agent to rate each one with lr impact." : ": its one pull request holds the whole branch, and the branch's impact (lr impact) is its own."
      }` +
      `\nPush them and open one pull request each, into the branch shown.` +
      `\nRecord them with lr split --link BRANCH=URL [--link BRANCH=URL …], then put lr split --markdown --chunk BRANCH in each description.\n`,
  );
}

function rewritePagesOfHead(io: Io, evals: Evals, headSha: string): void {
  for (const e of evals.list()) if (e.headSha === headSha) page(io, evals, e.id);
}

/**
 * The evaluation of the branch split, made when it has none: its page shows the split. The
 * branches are made already, so a policy lr cannot read gives the default criteria (an analysis
 * replaces them), and a page lr cannot make is a warning, not a failure.
 */
function openBranchForSplit(io: Io, evals: Evals, base: string, head: string): Evaluation | null {
  const branch = g.localBranchNamed(evals.root, head);
  if (!branch) return null;
  const criteria = (tip: string) => {
    try {
      return loadCriteria(evals.root, home(io), tip, base).criteria;
    } catch {
      return DEFAULT_CRITERIA;
    }
  };
  try {
    return evals.openBranch({ base, head: branch, createdBy: g.userName(evals.root), criteria });
  } catch (e) {
    io.err(`The branches are made, but the branch's page could not be: ${(e as Error).message}\n`);
    return null;
  }
}

function readPlan(io: Io, path: string): unknown {
  const text = readText(resolve(io.cwd, path), "the plan");
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new LrError(`The plan is not valid JSON: ${(e as Error).message}`);
  }
}

function recordLinksAndPrintMarkdown(io: Io, evals: Evals, head: string, values: { link?: string[]; markdown?: boolean; chunk?: string }): void {
  let split = splitOfHead(evals, head);
  if (values.link?.length) {
    split = linkPullRequests(split, values.link);
    saveSplit(evals.common, split);
    rewritePagesOfHead(io, evals, split.headSha);
    if (!values.markdown) io.out(`Pull requests recorded:\n${split.chunks.map((c) => `  ${c.branch}  ${!c.pullRequestUrl ? "none yet" : isWebUrl(c.pullRequestUrl) ? c.pullRequestUrl : "invalid address"}\n`).join("")}`);
  }
  if (values.markdown) io.out(splitMarkdown(split, values.chunk));
}

/** The split of the head, or of the branch the head is a chunk of. */
function splitOfHead(evals: Evals, head: string): Split {
  const headSha = g.revParse(evals.root, head);
  if (!headSha) throw new LrError(`Unknown head: ${head}.`);
  const branch = g.revParse(evals.root, `refs/heads/${head}`) ? head : g.currentBranch(evals.root);
  const split = findSplit(evals.common, headSha, branch);
  if (!split) throw new LrError(`${head} was not split at its current commit, and is no chunk of a split: run lr split --plan FILE on the branch to split.`);
  return split;
}

/**
 * What lr impact rates: the split of the branch's head, when it has more than one pull request and
 * the branch is not asked for; else the branch as a whole, in its evaluation against the target.
 */
function impactTarget(io: Io, evals: Evals, values: { pr?: string; head?: string; base?: string; branch?: boolean }): { target: ImpactTarget; intent: string | null; page: number | null } {
  if (values.pr !== undefined && values.head !== undefined) throw new LrError("--pr takes the pull request's head: leave out --head.");
  const pr = values.pr === undefined ? null : pullRequestTarget(io, evals, values.pr, values.base);
  // On a detached HEAD, the split of its commit, which lr split made there.
  const named = values.head ?? (pr || g.currentBranch(io.cwd) ? undefined : "HEAD");
  const { head, base } = pr ?? (named !== undefined ? { head: named, base: values.base ?? evals.forBranch(named)?.evaluation.base ?? g.defaultBase(evals.root) } : branchTarget(io, evals, values.base, "impact"));
  if (!base) throw new LrError("No default branch found: pass --base.");
  const headSha = g.revParse(evals.root, head);
  if (!headSha) throw new LrError(`Unknown branch or commit: ${head}.`);
  const split = values.branch ? null : loadSplit(evals.common, headSha);
  if (named === "HEAD" && values.head === undefined && !(split && split.chunks.length > 1))
    throw new LrError("No current branch (detached HEAD): run lr impact from the branch to rate, or give --head or --pr.");
  const intentOf = (m: Manifest | null | undefined) => (m ? oneLine(m.intent.request) : null);
  if (split && split.chunks.length > 1) {
    const branch = g.localBranchNamed(evals.root, split.sourceBranch);
    const e = branch ? evals.ofBranch(branch, split.base) : null;
    return { target: { kind: "split", split }, intent: intentOf(e?.manifest), page: e?.headSha === split.headSha ? e.id : null };
  }
  const e = evals.forImpact({ base, head, criteria: policyOf(io, evals.root, base, false), createdBy: g.userName(evals.root) });
  return { target: { kind: "branch", evaluation: e.id, branch: e.head, base: e.base, baseSha: e.baseSha, headSha: e.headSha }, intent: intentOf(e.manifest), page: e.id };
}

/** Writes the prompt of the agent that rates the branch or its split, and prints how to launch it. */
function briefImpact(io: Io, evals: Evals, values: { pr?: string; head?: string; base?: string; branch?: boolean }): void {
  const { target: t, intent, page: id } = impactTarget(io, evals, values);
  const prompt = writeImpactPrompt(evals.common, t, { root: evals.root, intent, self: io.self ?? "lr" });
  if (id !== null) page(io, evals, id);
  const what = t.kind === "branch" ? `The change of ${t.branch} → ${t.base} is` : `The ${t.split.chunks.length} pull requests of the split are`;
  io.out(
    `${what} to rate. Launch one new subagent (not a fork of you: it must not see your context), and give it only this line:\n\n` +
      `  Read ${prompt} and do what it says.\n\n` +
      `It hands in its ratings with lr impact --submit, and the ${t.kind === "branch" ? "Analysis" : "Split"} tab shows them.\n`,
  );
}

/** Records the ratings an agent wrote, once lr took them, and prints them. */
function recordImpact(io: Io, evals: Evals, file: string): void {
  let raw: unknown;
  try {
    raw = extractJson(readText(resolve(io.cwd, file), "the ratings"));
  } catch (e) {
    throw new LrError(`The ratings are not valid JSON: ${(e as Error).message}`);
  }
  if (isObj(raw) && raw.evaluation !== undefined) {
    if (typeof raw.evaluation !== "number" || !Number.isInteger(raw.evaluation)) throw new LrError(`"evaluation" is the number lr impact wrote in the prompt, not ${JSON.stringify(raw.evaluation)}.`);
    const e = evals.get(raw.evaluation);
    // The commits the prompt gave: ratings rewritten for a head no prompt gave rate code the agent did not read.
    const given = briefedCommits(evals.common, e.id, raw.head);
    if (!given)
      throw new LrError(`No prompt of lr impact gave the head ${String(raw.head)} for evaluation #${e.id}: write "head" as your prompt gives it, and change nothing else.`);
    if (given.headSha !== e.headSha || given.baseSha !== e.baseSha || evals.branchTip(e) !== given.headSha)
      throw new LrError(`The branch ${e.head} moved since lr impact wrote the prompt: these ratings are of older code. Change nothing in them, and end saying the branch moved: the owner runs lr impact again.`);
    const t: ImpactTarget = { kind: "branch", evaluation: e.id, branch: e.head, base: e.base, baseSha: given.baseSha, headSha: given.headSha };
    const rating = readImpact(raw, t, (u) => evals.code({ baseSha: u.parentSha, headSha: u.sha })).get(e.head)!;
    evals.recordImpact(e.id, { baseSha: e.baseSha, headSha: e.headSha, ratedAt: new Date().toISOString(), rating });
    const path = page(io, evals, e.id);
    io.out(`Impact of ${e.head} recorded: ${ratingLine(rating)}.\nPage: ${path}\n      ${fileLink(path)}\n`);
    return;
  }
  const head = isObj(raw) && typeof raw.head === "string" ? g.revParse(evals.root, `${raw.head}^{commit}`) : null;
  const split = head ? loadSplit(evals.common, head) : null;
  if (!isObj(raw) || typeof raw.head !== "string")
    throw new LrError('The ratings name what they rate: "evaluation" for a branch, or "head" alone for a split, as the prompt lr impact wrote gives them.');
  if (!split) throw new LrError(`No split of the head ${raw.head}: give "head" as lr impact wrote it in the prompt.`);
  const rated = withRatings(split, readImpact(raw, { kind: "split", split }, (u) => evals.code({ baseSha: u.parentSha, headSha: u.sha })));
  saveSplit(evals.common, rated);
  rewritePagesOfHead(io, evals, rated.headSha);
  io.out(`Ratings recorded:\n${chunksDepthFirst(rated).map(({ chunk: c, depth }) => `${"  ".repeat(depth + 1)}${c.branch}: ${ratingLine(c.rating!)}\n`).join("")}`);
}

function protectedBranches(root: string, base: string, head: string): Protected {
  const splitAndBase = new Set<string>();
  for (const name of [head, base, g.currentBranch(root)]) {
    if (!name) continue;
    splitAndBase.add(name);
    const branch = g.localBranchOf(root, name);
    if (branch) splitAndBase.add(branch);
  }
  return { branches: splitAndBase, checkedOut: g.checkedOutBranches(root) };
}

/**
 * Gets the passes ready (the new ones alone when there are some: those already at work have their
 * reviewers) and prints how to launch them, or their list as JSON.
 */
function printBriefed(io: Io, evals: Evals, id: number, again: string, added: ReturnType<Evals["setAgents"]> | undefined, json: boolean | undefined): void {
  const self = io.self ?? "lr";
  const ready = evals.brief(id, (agent) => `${self} submit ${id} ${agent}`, added?.added);
  const lost = (added?.dropped ?? []).filter((d) => d.criteria.length);
  if (lost.length)
    (json ? io.err : io.out)(
      `Warning, tell the user: --replace dropped ${lost.map((d) => `${d.id}, which also had ${d.criteria.join(", ")}`).join("; ")}. No pass evaluates ${lost.length > 1 ? "those criteria" : "them"} now: brief ${lost.length > 1 ? "them" : "it"} again with --agent.\n`,
    );
  const e = evals.get(id);
  const path = page(io, evals, id);
  const rows = ready.map((r) => ({ ...r, ...e.agents.find((a) => a.id === r.agent)! }));
  if (json) {
    io.out(JSON.stringify(rows.map((r) => ({ agent: r.agent, runner: r.runner, model: r.model, effort: r.effort ?? null, criteria: r.criteria, prompt: r.prompt, checkout: r.checkout })), null, 1) + "\n");
    return;
  }
  if (!rows.length) {
    io.out(`Every reviewer of evaluation #${id} handed in its result: ${lrLine("show", again)}.\n`);
    return;
  }
  const weak = rows.filter(weakAgent);
  io.out(
    `Evaluation #${id}: ${rows.length} reviewer${rows.length > 1 ? "s" : ""} to launch, all at once, each as a new subagent (not a fork of you), on its model and reasoning level:\n\n` +
      rows.map((r) => `  ${r.agent}  ${agentHow(r)}: ${r.criteria.join(", ")}\n      Read ${r.prompt} and do what it says.\n`).join("") +
      (weak.length
        ? `\nWarning, tell the user: ${weak.map((r) => `${r.agent} (${agentHow(r)})`).join(", ")} ${weak.length > 1 ? "run" : "runs"} on a small model or a low reasoning level. It may miss problems, and reaching a good score may take more passes.\n`
        : "") +
      `\nGive each one only its line "Read … and do what it says.": the prompt holds the rest. Each hands in its result with lr submit.\n` +
      `When they all have, send the user the page's link with a short summary: ${path}\n      ${fileLink(path)}\n`,
  );
}

/** What lr review or lr verify evaluates on the current branch: --base, else the target it was last evaluated against, else the default branch. */
function branchTarget(io: Io, evals: Evals, base: string | undefined, cmd: "review" | "verify" | "impact" = "review"): { head: string; base: string } {
  const head = g.currentBranch(io.cwd);
  if (!head) throw new LrError(`No current branch (detached HEAD): run lr ${cmd} from the branch to ${cmd}, or give --pr.`);
  const target = base ?? evals.forBranch(head)?.evaluation.base ?? g.defaultBase(evals.root);
  if (!target) throw new LrError("No default branch found: pass --base.");
  return { head, base: target };
}

/**
 * What lr review evaluates of a pull request: the user's own branch when one, evaluated against the
 * same target, is at its commit (reviewed with its analysis); else its head, fetched into lr/pr-N.
 */
function pullRequestTarget(io: Io, evals: Evals, pr: string, base: string | undefined): { head: string; base: string; number: number } {
  const ref = parsePullRequest(pr);
  if (!ref)
    throw new LrError(`--pr takes a GitHub pull request: its number or its link (…/owner/repo/pull/N), not ${pr}.${pullRequestNumber(pr) ? " GitLab merge requests are not supported yet." : ""}`);
  const root = evals.root;
  // gh tells the target when --base does not, and the repository when a bare number does not: in a fork's clone it is
  // the upstream one, not origin. With --base given, a gh that cannot answer leaves the number to origin.
  let asked: { base: string; url: string } | undefined;
  if (base === undefined || !ref.repo) {
    try {
      asked = io.pullRequest?.(root, pr);
    } catch (err) {
      if (base === undefined) throw err;
    }
  }
  const remote = g.pullRequestRemote(root, ref.repo ?? (asked ? parsePullRequest(asked.url)?.repo ?? null : null));
  let head: string;
  let target: string;
  try {
    head = g.fetchPullRequest(root, remote, ref.number);
    const into = base ?? asked?.base;
    if (!into) throw new LrError(`Pass --base: the branch pull request ${ref.number} goes into.`);
    target = g.fetchRemoteBranch(root, remote, into.startsWith(`${remote}/`) ? into.slice(remote.length + 1) : into);
  } catch (err) {
    if (!(err instanceof g.GitError)) throw err;
    throw new LrError(`Could not fetch pull request ${ref.number} or the branch it goes into from ${remote}: ${err.message.trim()}`);
  }
  const sha = g.revParse(root, head);
  const sameTarget = (b: string) => g.targetName(root, b) === g.targetName(root, target);
  const own = evals.list().find((e) => !g.isPullRequestBranch(root, e.head) && sameTarget(e.base) && g.revParse(root, `refs/heads/${e.head}`) === sha);
  return own ? { head: own.head, base: own.base, number: ref.number } : { head, base: target, number: ref.number };
}

/** Runs one lr command: it keeps what git answers to its reads (g.keepingReads), and sees the repository as it was when it first read it. */
export function main(argv: string[], terminal: Io): Promise<number> {
  return g.keepingReads(() => run(argv, terminal));
}

async function run(argv: string[], terminal: Io): Promise<number> {
  const io: Io = { ...terminal, out: (s) => terminal.out(printable(s)), err: (s) => terminal.err(printable(s)) };
  const [cmd = "help", ...rest] = argv;
  try {
    switch (cmd) {
      case "help":
      case "--help":
      case "-h":
        io.out(rest[0] === "manifest" ? MANIFEST_HELP : rest[0] === "analyze" ? `${ANALYZE_USAGE}\n${MANIFEST_HELP}` : rest[0] === "verify" ? VERIFY_USAGE : rest[0] === "split" ? SPLIT_HELP : rest[0] === "impact" ? `${IMPACT_USAGE}\n${IMPACT_HELP}` : rest[0] === "respond" ? RESPOND_HELP : USAGE);
        return 0;
      case "version":
      case "--version":
        io.out(`${VERSION}\n`);
        return 0;
      case "analyze": {
        const { values } = parseArgs({ args: rest, options: { ...CHANGE_OPTIONS, pr: { type: "string" }, json: { type: "boolean" } } });
        const evals = new Evals(io.cwd);
        evals.sweep();
        const { result, pull } = analyze(io, evals, values);
        const { evaluation: e, created, changed } = result;
        const again = naming(evals, e, g.currentBranch(io.cwd));
        const path = pageWithMedia(io, evals, e.id);
        // An evaluation lr review started has no analysis: the first one is recorded, not replaced.
        let before = null;
        for (let n = e.analysis - 1; changed && !before && n > 0; n--) before = evals.analysisOf(e.id, n);
        const done = created || (changed && !before?.manifest) ? "recorded" : changed ? "replaced: every remark and response is kept" : "unchanged: the same analysis was given";
        if (values.json) io.out(JSON.stringify({ id: e.id, head: e.head, base: e.base, headSha: e.headSha, pullRequest: pull, page: path, link: fileLink(path) }) + "\n");
        else
          io.out(
            `Analysis of ${pull ? `pull request #${pull}` : e.head} ${done}: evaluation #${e.id}, ${e.head} → ${e.base} at ${e.headSha.slice(0, 10)}.\nPage: ${path}\n      ${fileLink(path)}\n` +
              SEND_LINK +
              `\nRate the change's impact, after each analysis, with one new subagent: ${lrLine("impact", values.head !== undefined && !pull ? `--head ${values.head}` : "", targetOptions(pull, values.base))}\n` +
              `\nVerify and the reviewers are separate calls, made only when the request asks for them:\n${verifyLines(again, { pull, base: values.base })}` +
              `  ${lrLine("brief", again, "--agent RUNNER[:MODEL][@EFFORT]=CRITERIA …")}   (a reviewer, on the criteria the user picks among this evaluation's:)\n` +
              e.criteria.filter((c) => c.id !== VERIFY).map((c) => `      ${c.id.padEnd(12)} ${c.name}: ${c.question}\n`).join(""),
          );
        return 0;
      }
      case "brief": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: { agent: { type: "string", multiple: true }, verify: { type: "boolean" }, replace: { type: "boolean" }, json: { type: "boolean" }, "other-branch": { type: "boolean" } },
          allowPositionals: true,
        });
        const usage = "lr brief [<id>] [--verify | --agent RUNNER[:MODEL][@EFFORT]=CRITERIA …] [--replace] [--other-branch]";
        if (positionals.length > 1) throw new LrError(`Usage: ${usage}`);
        if (values.verify && values.agent?.length) throw new LrError("--verify runs verify alone: give the other criteria in a later lr brief.");
        if (values.replace && !values.verify && !values.agent?.length) throw new LrError("--replace drops the passes at work on the criteria of new passes: give them with --verify or --agent.");
        const evals = new Evals(io.cwd);
        const { id, again } = target(io, evals, positionals[0], values["other-branch"], usage, values.json ? io.err : io.out);
        let added: ReturnType<Evals["setAgents"]> | undefined;
        if (values.verify) {
          const spec = readConfig(home(io)).verify;
          if (!spec)
            throw new LrError(
              `No default agent for verify. Ask the user which agent runs it, then ${lrLine("brief", again, "--agent RUNNER[:MODEL][@EFFORT]=verify")}; to keep it as their default: lr config verify RUNNER[:MODEL][@EFFORT].`,
            );
          added = evals.setAgents(id, [parseAgent(`${spec}=${VERIFY}`)], values.replace);
        } else if (values.agent?.length) added = evals.setAgents(id, values.agent.map(parseAgent), values.replace);
        printBriefed(io, evals, id, again, added, values.json);
        return 0;
      }
      case "review": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: {
            criterion: { type: "string" },
            agent: { type: "string" },
            pr: { type: "string" },
            run: { type: "boolean" },
            base: CHANGE_OPTIONS.base,
            "worktree-criteria": CHANGE_OPTIONS["worktree-criteria"],
            replace: { type: "boolean" },
            json: { type: "boolean" },
          },
          allowPositionals: true,
        });
        const usage = "lr review --criterion ID[,ID…] [--agent RUNNER[:MODEL][@EFFORT]] [--pr NUMBER|URL] [--run] [--base B] [--worktree-criteria] [--replace] [--json]";
        if (positionals.length || !values.criterion) throw new LrError(`Usage: ${usage}`);
        const criteria = parseCriteria(values.criterion);
        if (!criteria.length) throw new LrError(`Usage: ${usage}`);
        if (criteria.includes(VERIFY)) throw new LrError("lr review runs a reviewer of the code; verify judges the analysis: lr verify.");
        const spec = values.agent ?? readConfig(home(io)).verify;
        if (!spec) throw new LrError("Name the reviewer's agent: --agent RUNNER[:MODEL][@EFFORT] (e.g. claude:opus@high), the one the user asks for.");
        if (spec.includes("=")) throw new LrError(`--agent takes RUNNER[:MODEL][@EFFORT] alone: the criteria go in --criterion.`);
        const agent = { ...parseAgent(`${spec}=${criteria.join(",")}`), run: values.run };
        const evals = new Evals(io.cwd);
        evals.sweep();
        const pr = values.pr === undefined ? null : pullRequestTarget(io, evals, values.pr, values.base);
        const { head, base } = pr ?? branchTarget(io, evals, values.base);
        const criteriaOf = policyOf(io, evals.root, base, values["worktree-criteria"]);
        const passes = evals.forReview({ base, head, criteria: criteriaOf, agents: [agent], createdBy: g.userName(evals.root) }, values.replace);
        const e = passes.evaluation;
        const readOnly = e.agents.some((a) => passes.added.includes(a.id) && a.readOnly);
        (values.json ? io.err : io.out)(
          `Evaluation #${e.id}${pr ? ` of pull request #${pr.number} (branch ${head})` : ""}, ${head} → ${e.base}: ${passes.created ? "new" : "kept, with its passes and remarks"}, ${
            e.manifest ? "with its analysis: the reviewer reads the intent and the decisions" : "without an analysis: the reviewer judges the changes against the base alone"
          }.${readOnly ? " The reviewer reads the pull request's code and runs none of it (--run lets it)." : ""}\n`,
        );
        printBriefed(io, evals, e.id, naming(evals, e, g.currentBranch(io.cwd)), passes, values.json);
        return 0;
      }
      case "verify": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: { agent: { type: "string" }, pr: { type: "string" }, run: { type: "boolean" }, base: CHANGE_OPTIONS.base, replace: { type: "boolean" }, json: { type: "boolean" } },
          allowPositionals: true,
        });
        if (positionals.length) throw new LrError("Usage: lr verify [--agent RUNNER[:MODEL][@EFFORT]] [--pr NUMBER|URL] [--run] [--base B] [--replace] [--json]");
        if (values.agent?.includes("=")) throw new LrError("--agent takes RUNNER[:MODEL][@EFFORT] alone: verify has no criteria to name.");
        const evals = new Evals(io.cwd);
        evals.sweep();
        const pr = values.pr === undefined ? null : pullRequestTarget(io, evals, values.pr, values.base);
        const { head, base } = pr ?? branchTarget(io, evals, values.base, "verify");
        const agent = () => {
          const spec = values.agent ?? readConfig(home(io)).verify;
          if (!spec)
            throw new LrError("No default agent for verify. Ask the user which agent runs it, then lr verify --agent RUNNER[:MODEL][@EFFORT]; to keep it as their default: lr config verify RUNNER[:MODEL][@EFFORT].");
          return { ...parseAgent(`${spec}=${VERIFY}`), run: values.run };
        };
        const passes = evals.forVerify({ head, base, agent, analyze: lrLine("analyze --manifest FILE", targetOptions(values.pr, values.base)) }, values.replace);
        const e = passes.evaluation;
        const added = e.agents.find((a) => passes.added.includes(a.id));
        const asked = evals.remarks(e).filter((r) => added?.asked.includes(r.number));
        const answered = asked.filter((r) => waitingFor(r) !== "owner").length;
        const carried = added?.carried?.length ?? 0;
        (values.json ? io.err : io.out)(
          `Verify of ${pr ? `pull request #${pr.number} (branch ${head})` : head} → ${e.base}, evaluation #${e.id} at ${e.headSha.slice(0, 10)}: ${
            asked.length ? `it judges its ${asked.length} open ${asked.length === 1 ? "remark" : "remarks"}, ${answered} answered by the owner` : "no open remark of verify's to judge"
          }${carried ? `; ${carried} evidence ${carried === 1 ? "item" : "items"} passed on this commit already and ${carried === 1 ? "is" : "are"} not run again` : ""}.${
            added?.readOnly ? " Verify reads the pull request's code and runs none of it (--run lets it)." : ""
          }\n`,
        );
        printBriefed(io, evals, e.id, naming(evals, e, g.currentBranch(io.cwd)), passes, values.json);
        return 0;
      }
      case "submit": {
        const { values, positionals } = parseArgs({ args: rest, options: { repo: { type: "string" }, "other-branch": { type: "boolean" } }, allowPositionals: true });
        const usage = "lr submit [<id>] <agent> [FILE] [--repo DIR] [--other-branch]";
        const [idText, agent, resultPath] = isId(positionals[0]) ? positionals : [undefined, ...positionals];
        if (!agent || !/^a\d+$/.test(agent)) throw new LrError(`Usage: ${usage}`);
        const evals = new Evals(values.repo ? resolve(io.cwd, values.repo) : io.cwd);
        const { id, again } = target(io, evals, idText, values["other-branch"] || values.repo !== undefined, usage, io.out);
        const file = resultPath ? resolve(io.cwd, resultPath) : evals.reviewer(id, agent).result;
        const e = evals.submit(id, agent, readText(file, "the result"));
        try {
          page(io, evals, id);
        } catch (err) {
          io.err(`Result saved, but the page could not be refreshed: ${(err as Error).message}\nRun ${lrLine("page", again)} to refresh it.\n`);
        }
        const waiting = e.agents.filter((a) => a.status === "waiting").length;
        io.out(`Result of ${agent} handed in.${waiting ? ` ${waiting} ${waiting === 1 ? "pass is" : "passes are"} still at work on evaluation #${id}.` : ""}\n`);
        return 0;
      }
      case "respond": {
        const { values, positionals } = parseArgs({ args: rest, options: { file: { type: "string" }, "other-branch": { type: "boolean" } }, allowPositionals: true });
        const usage = "lr respond [<id>] --file FILE [--other-branch]";
        if (positionals.length > 1 || !values.file) throw new LrError(`Usage: ${usage}`);
        const evals = new Evals(io.cwd);
        const { id, again } = target(io, evals, positionals[0], values["other-branch"], usage, io.out);
        const raw = readJsonFile(io, values.file, "the responses");
        const answered = evals.respond(id, raw);
        const path = page(io, evals, id);
        io.out(`${answered.length} ${answered.length === 1 ? "answer" : "answers"} recorded on evaluation #${id}:\n${answered.map((r) => `  ${r.number}. ${r.title} · ${STATE_LABEL[r.state]}\n`).join("")}`);
        const left = evals.remarks(evals.get(id)).filter((r) => waitingFor(r) === "owner");
        io.out(`${left.length ? `${left.length} open ${left.length === 1 ? "remark has" : "remarks have"} no answer yet (${lrLine("show", again)}).` : "Every open remark is answered."} The next pass of each reviewer judges the answers; a pass at work judges the remarks as it was briefed.\nPage: ${path}\n      ${fileLink(path)}\n`);
        return 0;
      }
      case "settle": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: { accept: { type: "boolean" }, refuse: { type: "boolean" }, note: { type: "string" }, "other-branch": { type: "boolean" } },
          allowPositionals: true,
        });
        const usage = "lr settle [<id>] <remark> --accept|--refuse [--note TEXT] [--other-branch]";
        const [idText, remarkText] = positionals.length === 2 ? positionals : [undefined, positionals[0]];
        if (positionals.length < 1 || positionals.length > 2 || !remarkText || !/^\d+$/.test(remarkText) || values.accept === values.refuse) throw new LrError(`Usage: ${usage}`);
        const evals = new Evals(io.cwd);
        const { id } = target(io, evals, idText, values["other-branch"], usage, io.out);
        const r = evals.settle(id, Number(remarkText), !!values.accept, values.note ?? "");
        const path = page(io, evals, id);
        const unproved = values.accept && r.criterion === VERIFY ? ` Its item stays ✗, accepted by the user unproved, and so does verify's verdict: it opens no new remark until the owner rewrites the item in the manifest.` : "";
        io.out(`Remark ${r.number} of evaluation #${id}: ${values.accept ? "dispute accepted by the user, closed" : "dispute refused by the user: the owner fixes it"}.${unproved}\nPage: ${path}\n      ${fileLink(path)}\n`);
        return 0;
      }
      case "criteria": {
        const { values, positionals } = parseArgs({ args: rest, options: { json: { type: "boolean" }, local: { type: "boolean" }, base: CHANGE_OPTIONS.base, "worktree-criteria": CHANGE_OPTIONS["worktree-criteria"] }, allowPositionals: true });
        const root = new Evals(io.cwd).root;
        if (positionals[0] === "init") {
          const dir = criteriaDirs(root, home(io))[values.local ? 0 : 1]!;
          const files = writeDefaultCriteria(dir);
          io.out(`${files.length} criteria written in ${dir}:\n${files.map((f) => `  ${f}\n`).join("")}Edit them, remove those you do not want, add your own: one Markdown file per criterion.\n`);
          return 0;
        }
        if (positionals.length) throw new LrError("Usage: lr criteria [--json] | lr criteria init [--local]");
        const base = values.base ?? g.defaultBase(root);
        if (!base && !values["worktree-criteria"]) throw new LrError("No default branch found: pass --base.");
        const set = values["worktree-criteria"] || !base ? loadCriteria(root, home(io)) : loadCriteria(root, home(io), policyCommit(root, base), base);
        if (values.json) io.out(JSON.stringify(set, null, 1) + "\n");
        else
          io.out(
            `${set.from ? `From ${set.from}` : "LoopReview's own (lr criteria init writes them out, to change them)"}:\n` +
              set.criteria.map((c) => `  ${c.id.padEnd(12)} ${c.name}: ${c.question} (blocks: ${ruleText(c.blocks)})\n`).join(""),
          );
        return 0;
      }
      case "config": {
        const { values, positionals } = parseArgs({ args: rest, options: { unset: { type: "boolean" } }, allowPositionals: true });
        const config = readConfig(home(io));
        if (!positionals.length) {
          io.out(`verify  ${config.verify ?? "not set: lr brief --verify asks for an agent"}  (the agent that runs verify)\n`);
          return 0;
        }
        if (positionals[0] !== "verify" || (values.unset ? positionals.length !== 1 : positionals.length !== 2))
          throw new LrError("Usage: lr config [verify RUNNER[:MODEL][@EFFORT] | verify --unset]");
        if (values.unset) delete config.verify;
        else {
          const spec = positionals[1]!;
          parseAgent(`${spec}=${VERIFY}`);
          config.verify = spec;
        }
        const file = writeConfig(home(io), config);
        io.out(values.unset ? `Verify has no default agent any more (${file}).\n` : `Verify runs with ${config.verify} when the user names no agent (${file}).\n`);
        return 0;
      }
      case "page": {
        const { values, positionals } = parseArgs({ args: rest, options: { open: { type: "boolean" }, "other-branch": { type: "boolean" } }, allowPositionals: true });
        const usage = "lr page [<id>] [--open] [--other-branch]";
        if (positionals.length > 1) throw new LrError(`Usage: ${usage}`);
        const evals = new Evals(io.cwd);
        const { id } = target(io, evals, positionals[0], values["other-branch"], usage, io.err);
        const path = page(io, evals, id);
        io.out(`${path}\n${fileLink(path)}\n`);
        if (values.open) io.open?.(path);
        return 0;
      }
      case "install-skills": {
        const { values } = parseArgs({ args: rest, options: { local: { type: "boolean" }, dir: { type: "string" } } });
        if (values.local && values.dir) throw new LrError("--local and --dir are mutually exclusive.");
        const root = values.local ? io.cwd : (io.home ?? defaultHome());
        const targets = values.dir ? [resolve(io.cwd, values.dir)] : skillHomes(root);
        const done = installSkills(targets);
        io.out(`Skills installed:\n${done.written.map((w) => `  ${w}\n`).join("")}`);
        if (!values.dir) io.out(`Agents installed:\n${installAgents(agentHome(root)).map((w) => `  ${w}\n`).join("")}`);
        if (done.removed.length) io.out(`Retired skills removed:\n${done.removed.map((d) => `  ${d}\n`).join("")}`);
        return 0;
      }
      case "list": {
        const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" } } });
        const evals = new Evals(io.cwd);
        const list = evals.list().map((e) => summarize(e, evals.remarks(e)));
        if (values.json) io.out(JSON.stringify(list, null, 1) + "\n");
        else if (!list.length) io.out("No evaluation yet: run lr analyze or lr review.\n");
        else
          for (const s of list) {
            const scores = Object.entries(s.scores).map(([c, v]) => `${c} ${v === undefined ? v : markText(c, v)}`).join(", ");
            io.out(`#${s.id}  ${s.head} → ${s.base}  ${s.status}${scores ? `  (${scores})` : ""}  ${s.open} open ${s.open === 1 ? "remark" : "remarks"}\n`);
          }
        return 0;
      }
      case "show": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: { json: { type: "boolean" }, markdown: { type: "boolean" }, pr: { type: "boolean" }, "other-branch": { type: "boolean" } },
          allowPositionals: true,
        });
        const usage = "lr show [<id>] [--json|--markdown|--pr] [--other-branch]";
        if (positionals.length > 1 || [values.json, values.markdown, values.pr].filter(Boolean).length > 1) throw new LrError(`Usage: ${usage}`);
        const evals = new Evals(io.cwd);
        const { id, again } = target(io, evals, positionals[0], values["other-branch"], usage, values.json || values.markdown || values.pr ? io.err : io.out);
        evals.sweep();
        const e = evals.get(id);
        const path = page(io, evals, id);
        const remarks = evals.remarks(e);
        // The remarks with their numbers, which lr respond and lr settle name.
        if (values.json) io.out(JSON.stringify({ ...e, page: path, scores: overall(latest(e)), remarks }, null, 1) + "\n");
        else if (values.markdown) io.out(remarksTable(e, remarks, (n) => fileLink(remarkFile(path, n))));
        else if (values.pr) io.out(markdownSummary(e, (name) => evals.file(id, name), evals.branchTip(e)));
        else printEval(e, remarks, again, path, evals.branchTip(e), io.out);
        return 0;
      }
      case "split": {
        const { values } = parseArgs({
          args: rest,
          options: {
            base: CHANGE_OPTIONS.base,
            head: CHANGE_OPTIONS.head,
            plan: { type: "string" },
            force: { type: "boolean" },
            link: { type: "string", multiple: true },
            markdown: { type: "boolean" },
            chunk: { type: "string" },
            json: { type: "boolean" },
          },
        });
        const evals = new Evals(io.cwd);
        const head = values.head ?? g.currentBranch(evals.root) ?? "HEAD";
        if (values.link?.length || values.markdown) {
          recordLinksAndPrintMarkdown(io, evals, head, values);
          return 0;
        }
        const base = values.base ?? g.defaultBase(evals.root);
        if (!base) throw new LrError("No default branch found: pass --base.");
        const all = listChanges(evals.root, base, head);
        if (!values.plan) {
          const branch = g.localBranchNamed(evals.root, head);
          const m = (branch ? evals.ofBranch(branch, base)?.manifest : null) ?? null;
          const analysis = m ? { intent: m.intent.request, decisions: m.decisions.map(({ id, what }) => ({ id, what })) } : null;
          if (values.json) io.out(JSON.stringify({ base, mergeBaseSha: all.mergeBaseSha, headSha: all.headSha, changes: all.changes, analysis }, null, 1) + "\n");
          else printChanges(all, m, io.out);
          return 0;
        }
        const split = createChunks(evals.root, evals.common, all, readPlan(io, values.plan), {
          force: values.force,
          sourceBranch: head,
          kept: protectedBranches(evals.root, base, head),
        });
        const shown = openBranchForSplit(io, evals, base, head);
        rewritePagesOfHead(io, evals, split.headSha);
        const path = shown?.headSha === split.headSha ? evals.pageFile(shown.id) : null;
        if (values.json) io.out(JSON.stringify(path ? { ...split, page: path, link: fileLink(path) } : split, null, 1) + "\n");
        else {
          printSplit(split, io.out);
          if (path) io.out(`\nThe branch's page shows it in its Split tab: ${path}\n      ${fileLink(path)}\n`);
        }
        return 0;
      }
      case "impact": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: { pr: { type: "string" }, head: CHANGE_OPTIONS.head, base: CHANGE_OPTIONS.base, branch: { type: "boolean" }, submit: { type: "string" } },
          allowPositionals: true,
        });
        if (positionals.length) throw new LrError("Usage: lr impact [--pr NUMBER|URL | --head H] [--base B] [--branch] | lr impact --submit FILE");
        const evals = new Evals(io.cwd);
        if (values.submit !== undefined) {
          if (values.pr !== undefined || values.head !== undefined || values.base !== undefined || values.branch) throw new LrError("lr impact --submit FILE takes the file alone: it names what it rates.");
          recordImpact(io, evals, values.submit);
        } else briefImpact(io, evals, values);
        return 0;
      }
      case "prepare":
        io.err("lr prepare was removed: lr analyze --manifest FILE records the analysis. If a skill told you to run it, install the skills of this lr again: lr install-skills.\n");
        return 2;
      default:
        io.err(`Unknown command: ${cmd}\n\n${USAGE}`);
        return 2;
    }
  } catch (e) {
    io.err(`${(e as Error).message}\n`);
    return 1;
  }
}
