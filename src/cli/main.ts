import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { CRITERION_ID, criteriaDirs, loadCriteria, writeDefaultCriteria } from "../core/criteria.ts";
import { Evals, type NewAgent } from "../core/evals.ts";
import * as g from "../core/git.ts";
import { readConfig, writeConfig } from "../core/config.ts";
import { branchName, contestations, isContestation, pointWhere, refuses, sortPoints } from "../core/rounds.ts";
import { EFFORTS, ACCEPTANCE, weakAgent, LrError, RUNNERS, type ContextKind, type CriterionId, type Evaluation, type RoundPoint, type RunnerId } from "../core/model.ts";
import { fileLink, pointFile, readPageData, writePage, type PageAssets } from "../core/page.ts";
import { IMAGE_EXT, extOf, itemKind } from "../core/manifest.ts";
import { MAX_SCORE, minimumOf, acceptanceRuns, proofOf, contextNotes, unconfirmed, evalStatus, findings, acceptanceStatus, overall, reviewers, shownAcceptance, summarize } from "../core/scores.ts";
import { acceptanceItems } from "../core/manifest.ts";
import { defaultHome, installSkills, skillHomes } from "../core/skills.ts";
import { chunksDepthFirst, createChunks, findSplit, isWebUrl, linkPullRequests, listChanges, saveSplit, splitMarkdown, type Changes, type Protected, type Split } from "../core/split.ts";
import { VERSION } from "../core/version.ts";
import { MANIFEST_HELP } from "./manifest-help.ts";
import { SPLIT_HELP } from "./split-help.ts";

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
}

export const USAGE = `lr: evaluate a branch with agents that report the problems in its code.

  lr prepare --manifest FILE [--base B] [--head H] [--intent TEXT] [--worktree-criteria] [--fresh] [--acceptance-loop] [--json]
      Prepares an evaluation of H (the current branch) against B (the default branch) and writes
      its page, an HTML file to open in a browser: the intent, the acceptance criteria, the
      invariants, the decisions and the evidence. Then run Acceptance, which runs the evidence,
      checks the criteria and invariants and judges the decisions (lr brief --acceptance). In a review, before
      the detailed review, iterate on it alone until it scores 10; in an analysis, run it once and
      fix nothing. Once the user says it is fine, ask which of the criteria to evaluate and with
      which agents. It prints the criteria (see lr criteria). Once the branch had a detailed
      review, a round runs its reviewers without Acceptance, and Acceptance runs once when a
      series of rounds ends.
        --manifest     required: why the change exists, how to know it is done, what it must
                       not break, the choices that shaped it and what proves it works, as JSON
                       (see lr help manifest)
        --intent       a short text kept with the evaluation, for lr list --json and the
                       reviewers' prompts; the page and lr show keep the manifest's request
        --worktree-criteria  explicitly use the working tree's criteria instead of the base's
        --acceptance-loop  a round of Acceptance's own loop after a detailed review, when
                       Acceptance ended a series below 10: Acceptance alone, no earlier result shown
        --fresh        a new round 1, a fresh start that does not answer the previous round:
                       only when the user asks for one

  lr brief [<id>] [--acceptance | --agent SPEC …] [--json]
      Adds reviewers to an evaluation, and gets ready those that did not hand in their result: a
      checkout of the head and a prompt each. Launch one new subagent per reviewer, on its model
      and reasoning level, and give it only: Read <its prompt> and do what it says.
      Acceptance runs alone (--acceptance, or --agent SPEC=acceptance): first, until the branch had a
      detailed review, and the other criteria once it has; then the rounds run the other criteria
      without it, and it runs once, after them, when a series of rounds ends.
        --acceptance   Acceptance, with the user's default agent (lr config acceptance)
        --agent SPEC   one per reviewer: RUNNER[:MODEL][@EFFORT]=CRITERIA, e.g. "codex@high=bugs,security" (in quotes: PowerShell drops the commas otherwise)
                       levels: ${RUNNERS.map((r) => `${r.id} ${EFFORTS[r.id].join("|")}`).join("; ")}

  lr submit [<id>] <agent> [FILE] [--repo DIR]
      Hands in a reviewer's result (by default the file its prompt names), checks it and rewrites
      the page. The reviewers run it, with --repo: a folder of the repository evaluated.

  Without <id>, lr brief, submit, page and show take the latest evaluation of the current branch.
  From a branch, they refuse the id of another branch's evaluation, unless --other-branch is given
  (an evaluation prepared with lr prepare --head from this checkout). A detached HEAD takes any id.

  lr criteria [--base B | --worktree-criteria] [--json]  The available criteria and their source.
  lr criteria init [--local]  Writes LoopReview's criteria into ~/.loopreview/criteria (--local: this
                              repository's), one Markdown file each, to edit, remove or add to.
                              The base branch's folder wins over yours; with neither, LoopReview's apply.
  lr config [acceptance SPEC | acceptance --unset]
                              The user's settings: the agent that runs Acceptance when the
                              user names none, as RUNNER[:MODEL][@EFFORT] (e.g. claude:opus@medium).
  lr page [<id>] [--open]     Writes the page of an evaluation again and prints its path.
  lr list [--json]            The evaluations of this repository.
  lr show [<id>] [--json|--markdown|--pr]  An evaluation's verdict: Acceptance with the decisions, the coverage,
                              the criteria, the invariants and each evidence run, then the review: the
                              points to fix, worst first, each with its number, status, id and fix, the
                              minor ones, the points closed in this round, and the contestations the
                              user may settle by number.
                              --markdown: the round's points as a table to send the user as is: each
                              open point (minor ones included) and each point closed in this round,
                              its number linking to the point's page.
                              --pr: a pull request's description, without the evaluation: the
                              intent, the departing decisions, the criteria and invariants with
                              their evidence's runs, and the screenshots' paths.

A round evaluates the branch. From the second round on, lr prepare refuses a manifest that does
not answer every point the previous round left: each finding, each fix the reviewers did not
accept, and each contestation the user refused (see lr help manifest: responses, declined).

  lr split [--base B] [--head H] [--json]
      Lists the changes of H (the current branch) against B, numbered C1, C2…, to group them
      into chunks: one pull request each, reviewable and mergeable on its own.
  lr split --plan FILE [--base B] [--head H] [--force] [--json]
      Makes one branch per chunk of the plan, from the merge base, or from the branch of the chunk
      it comes after. The current branch stays as it is. --force replaces branches that exist.
      The evaluation pages of this head show the split. lr help split gives the plan's format.
  lr split --link BRANCH=URL [--link BRANCH=URL …]
      Records the pull request of each chunk (http or https).
  lr split --markdown [--chunk BRANCH]
      Prints the split as a section of a pull request's description, the pull request of --chunk
      marked. Both work on the split branch or on one of its chunks.

  lr install-skills [--local | --dir D]
      Installs the agent skill (loopreview) for every harness: ~/.claude/skills (Claude
      Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…). --local installs in this
      project, --dir in one folder.
  lr version
  lr help manifest            The format of the manifest.\n`;

const CHANGE_OPTIONS = {
  base: { type: "string" },
  head: { type: "string" },
  intent: { type: "string" },
  manifest: { type: "string" },
  "worktree-criteria": { type: "boolean" },
  fresh: { type: "boolean" },
  "acceptance-loop": { type: "boolean" },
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

function readManifest(io: Io, path: string | undefined): { manifest: unknown; manifestDir: string } {
  if (!path) throw new LrError("Pass --manifest: a JSON file with the intent, the acceptance criteria, the invariants, the decisions and the evidence. Run lr help manifest for the format.");
  const file = resolve(io.cwd, path);
  const text = readText(file, "the manifest");
  try {
    return { manifest: JSON.parse(text), manifestDir: dirname(file) };
  } catch (e) {
    throw new LrError(`The manifest is not valid JSON: ${(e as Error).message}`);
  }
}

const home = (io: Io) => io.home ?? defaultHome();

/**
 * The base commit lr prepare would read the policy from for the current branch: the local base,
 * or its upstream when that one is ahead (see git.pickBase). The base ref itself with no common history.
 */
function policyCommit(root: string, base: string): string {
  const ref = g.resolveBase(root, base);
  const head = g.revParse(root, "HEAD");
  return (head && g.pickBase(root, ref, head)?.tip) || ref;
}

function prepare(io: Io, evals: Evals, values: { base?: string; head?: string; intent?: string; manifest?: string; "worktree-criteria"?: boolean; fresh?: boolean; "acceptance-loop"?: boolean }): Evaluation {
  const head = values.head ?? g.currentBranch(evals.root) ?? "HEAD";
  const base = values.base ?? g.defaultBase(evals.root);
  if (!base) throw new LrError("No default branch found: pass --base.");
  // The policy comes from the base commit the diff starts from, unless the user asks for the working tree's.
  const criteria = values["worktree-criteria"] ? loadCriteria(evals.root, home(io)).criteria : (tip: string) => loadCriteria(evals.root, home(io), tip, base).criteria;
  return evals.create({ base, head, intent: values.intent ?? "", criteria, createdBy: g.userName(evals.root), fresh: values.fresh, acceptanceLoop: values["acceptance-loop"], ...readManifest(io, values.manifest) });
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

/** The reviewers in one line: identical ones grouped ("claude, opus, reasoning low ×7"). */
export function agentsLine(e: Evaluation): string {
  const groups = new Map<string, number>();
  for (const a of e.agents) groups.set(agentHow(a), (groups.get(agentHow(a)) ?? 0) + 1);
  const waiting = e.agents.filter((a) => a.status !== "done").length;
  return `${e.agents.length} ${e.agents.length === 1 ? "agent" : "agents"} (${[...groups].map(([how, n]) => (n > 1 ? `${how} ×${n}` : how)).join("; ")})${waiting ? `, ${waiting} still at work` : ""}`;
}

const criterionName = (e: Evaluation, c: CriterionId) => e.criteria.find((d) => d.id === c)?.name ?? c;

/** A cell of a Markdown table: on one line, its pipes escaped. */
const cell = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();

/**
 * The round's points as a Markdown table, to send the user as is: every point still open, minor
 * ones included, then those closed in this round, each number linking to the point's page.
 */
export function pointsTable(e: Evaluation, points: RoundPoint[] | null, link: (n: number) => string): string {
  if (!points) return "No points yet: the reviewers are still at work.\n";
  if (!points.length) return "No points: the reviewers found nothing.\n";
  const rows = points.map((p) => `| [${p.number}](${link(p.number)}) | ${p.score} | ${cell(criterionName(e, p.criterion))} | ${cell(p.title)} | ${p.status} |`);
  return ["| Id | Score | Criterion | Title | Status |", "|---|---|---|---|---|", ...rows].join("\n") + "\n";
}

/**
 * A pull request's description, for its reader: the intent, the decisions that depart from it,
 * the criteria and invariants with their evidence's runs, and the screenshots to upload. Nothing
 * about the evaluation itself.
 */
export function markdownSummary(e: Evaluation, fileOf: (name: string) => string): string {
  const m = e.manifest;
  if (!m) return "";
  const out = [m.intent.request.split("\n").map((l) => `> ${l}`).join("\n") + (m.intent.link ? `\n>\n> ${m.intent.link}` : ""), m.intent.why];
  const departs = m.decisions.filter((d) => d.departs);
  if (departs.length) {
    out.push(
      "### Where the change departs from the request\n\n" +
        departs.map((d) => `- **${d.what}**: ${d.why}${d.agreed ? `\n  Agreed: ${d.agreed}` : ""}`).join("\n"),
    );
  }
  const runs = acceptanceRuns(shownAcceptance(e).e);
  const MARK = { pass: "✅", fail: "❌", not_run: "⏸️", waiting: "⏳" } as const;
  const mark = (id: string) => MARK[proofOf(m, id, runs)];
  out.push("### Acceptance criteria\n\n" + m.acceptance_criteria.map((c) => `- ${mark(c.id)} ${c.what}`).join("\n"));
  if (m.invariants.length) out.push("### Invariants\n\n" + m.invariants.map((x) => `- ${mark(x.id)} ${x.what}`).join("\n"));
  const shots = m.evidence.flatMap((x) => (runs.get(x.id)?.media ?? []).map((name) => `- ${x.expect}: ${fileOf(name)}`));
  if (shots.length) out.push(`### Screenshots\n\n${shots.join("\n")}`);
  return out.join("\n\n") + "\n";
}

/** How lr show names each kind of Acceptance item. */
const ITEM_KIND: Partial<Record<ContextKind, string>> = { decision: "Decision", acceptance_criterion: "Criterion", invariant: "Invariant", evidence: "Evidence expects" };

/** lr show and lr prepare name the last round that had a detailed review by the command that shows it, which ends with its reviewers. */
function showReviewed(evals: Evals, e: Evaluation, branch: string | null): string {
  return e.reviewedBefore ? lrLine("show", naming(evals, evals.get(e.reviewedBefore), branch) || String(e.reviewedBefore)) : "";
}

function printEval(e: Evaluation, points: RoundPoint[] | null, again: string, reviewed: string, pagePath: string, out: (s: string) => void) {
  const scores = overall(e);
  const name = (c: CriterionId) => criterionName(e, c);
  out(`Evaluation #${e.id}: ${e.head} → ${e.base} (${evalStatus(e)})${e.agents.length ? ` · ${agentsLine(e)}` : ""}\n`);
  const numbered = new Map((points ?? []).map((p) => [p.id, p] as const));
  const pointLine = (p: RoundPoint) =>
    out(`${bar(p.score)}/10  ${`${p.number}.`.padEnd(4)} [${name(p.criterion)}] ${p.title} (${pointWhere(p)}) · ${p.status} · ${p.id}\n`);
  /** What the owner does next for a point to fix: answer what the reviewers still say of the previous answer, else apply the fix. */
  const nextStepLine = (p: RoundPoint) => {
    const said = (p.verdicts ?? []).filter(refuses).map((v) => v.note).filter(Boolean).join(" ");
    if (said) out(`        ${said}\n`);
    else if (p.fix) out(`        → ${p.fix}\n`);
  };
  const { e: shown, from } = shownAcceptance(e);
  const acceptance = acceptanceStatus(shown);
  const hasAcceptance = e.criteria.some((c) => c.id === ACCEPTANCE);
  if (hasAcceptance) {
    if (acceptance === "none") out(`\nAcceptance: not run yet. Run it first: ${lrLine("brief", again, "--acceptance")} (or --agent RUNNER[:MODEL][@EFFORT]=acceptance).\n`);
    else if (acceptance === "running") out("\nAcceptance: at work.\n");
    else {
      const s = overall(shown)[ACCEPTANCE];
      const summary = criterionSummary(shown, ACCEPTANCE);
      const earlier = from ? ` (from evaluation #${from}: this round has not run Acceptance; its points below need no answer)` : "";
      out(`\nAcceptance: ${s ?? "–"}/10${earlier}${summary && (s ?? 0) < MAX_SCORE ? `. ${summary}` : ""}\n`);
      const runs = acceptanceRuns(shown);
      const toConfirm = unconfirmed(shown);
      const notes = contextNotes(shown);
      const RUN = { pass: "passed", fail: "failed", not_run: "not run" } as const;
      for (const t of e.manifest ? acceptanceItems(e.manifest) : []) {
        const v = (notes.get(t.item) ?? []).filter((n) => n.criterion === ACCEPTANCE);
        const low = v.length ? Math.min(...v.map((n) => n.score)) : undefined;
        const kind = itemKind(t.item);
        const id = t.item.slice(kind.length + 1);
        const run = kind === "evidence" ? runs.get(id) : undefined;
        const departs = kind === "decision" && !!e.manifest?.decisions.find((d) => d.id === id)?.departs;
        const label = departs ? "Departs" : ITEM_KIND[kind];
        const named = label ? `${label}: ${t.title}` : t.title;
        if (departs && toConfirm.has(id)) {
          out(`   ?    ${named} (to confirm by the user: no evidence that they agreed)\n`);
          continue;
        }
        const ran = run ? ` (${RUN[run.result]})` : "";
        if (low === undefined || low >= MAX_SCORE) {
          out(`${bar(low)}/10  ${named}${ran}\n`);
          continue;
        }
        // An earlier round's Acceptance shows its notes, but its items are no points of this round.
        const point = numbered.get(t.item);
        const ref = from ? "" : ` [${[point && `point ${point.number}`, t.item, point && point.status !== "new" && point.status].filter(Boolean).join(", ")}]`;
        out(`${bar(low)}/10  ${named}${ran}${ref}\n        ${v.map((n) => n.note).filter(Boolean).join(" ")}\n`);
      }
    }
  }
  if (!reviewers(e).length) {
    // The reviewers' points the owner answered wait for a detailed review: each is answered again.
    const waiting = (points ?? []).filter((p) => p.open && p.criterion !== ACCEPTANCE);
    if (waiting.length) {
      out("\nWaiting for a reviewer's verdict (answer each one again in the next round):\n");
      for (const p of waiting) pointLine(p);
    }
    out(
      e.acceptanceLoop
        ? "\nNo detailed review in this round: it is one of Acceptance's own loop, which runs Acceptance alone. Once the loop stops, show the result; the next round of the detailed review runs the reviewers of the last round that had them.\n"
        : e.reviewedBefore
        ? `\nNo detailed review in this round yet: the branch had one, so run the reviewers of the last round that had them, as they were (${reviewed} ends with them: leave Acceptance's out).\n`
        : !hasAcceptance || acceptance === "done"
        ? "\nNo detailed review yet: in a review, before the detailed review, run next rounds of Acceptance alone until it scores 10 (stop after 3 rounds without progress, for a point the user must decide, or for a dispute Acceptance rejects); in an analysis, stop here. Once the user says Acceptance is fine, ask which criteria and agents to run, then lr brief.\n"
        : "\nNo detailed review yet: it comes after Acceptance.\n",
    );
  } else if (!points) out("\nReview: the reviewers are at work.\n");
  else {
    const { toFix, minor } = sortPoints(e, points);
    const open = [...toFix, ...minor];
    const contested = open.filter(isContestation);
    out(`\nReview: ${toFix.length} to fix · ${minor.length} minor${contested.length ? ` · ${contested.length} contested` : ""}\n\n`);
    const asked = e.criteria.filter((c) => c.id !== ACCEPTANCE && reviewers(e).some((a) => a.criteria.includes(c.id)));
    out(`${asked.map((c) => `${c.id} ${scores[c.id] ?? "–"} (minimum ${c.minimum})`).join(" · ")}\n`);
    for (const c of asked) {
      const s = scores[c.id];
      const summary = criterionSummary(e, c.id);
      if (s !== undefined && s < minimumOf(e, c.id) && summary) out(`  ${c.id} ${s}: ${summary}\n`);
    }
    if (toFix.length) {
      out("\nTo fix, below their criterion's minimum, worst first (a next round answers each one):\n");
      for (const p of toFix) {
        pointLine(p);
        nextStepLine(p);
      }
    }
    if (minor.length) {
      out("\nMinor, at or above their criterion's minimum (a next round answers them too; fixing them is optional):\n");
      for (const p of minor) pointLine(p);
    }
  }
  const { closed } = sortPoints(e, points ?? []);
  if (closed.length) {
    out("\nClosed in this round:\n");
    for (const p of closed) pointLine(p);
  }
  const settle = contestations(e, points ?? []);
  if (settle.length)
    out(`\nContestations the user may settle when asking for the next round, by number: ${settle.map((p) => p.number).join(", ")}. Refused, the owner fixes it; accepted, it is closed. Not settled, the owner answers again.\n`);
  if (e.agents.length) out(`\nThe same reviewers, for a next round: ${e.agents.map((a) => `--agent "${agentSpec(a)}"`).join(" ")}\n`);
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

const latestOf = (evals: Evals, branch: string) => evals.list().find((e) => branchName(e.head) === branch) ?? null;

/** The arguments that name an evaluation again from this checkout: none for the branch's latest. */
function naming(evals: Evals, e: Evaluation, branch: string | null): string {
  if (branch && latestOf(evals, branch)?.id === e.id) return "";
  return branch && branchName(e.head) !== branch ? `${e.id} --other-branch` : String(e.id);
}

const lrLine = (...words: string[]) => ["lr", ...words].filter(Boolean).join(" ");

/** What lr prepare tells the owner to do next: in Acceptance's loop before the first detailed review, in a round of the detailed review, or in a round of Acceptance's own loop after one. */
function nextSteps(evals: Evals, e: Evaluation, again: string, branch: string | null): string {
  const send = "\nSend the user the page's link with a short summary (do not display the page inline; in Acceptance's loop, send it at its first round and when it stops, not between its rounds).";
  const criteria = e.criteria.filter((c) => c.id !== ACCEPTANCE).map((c) => `  ${c.id.padEnd(12)} ${c.name}: ${c.question}\n`).join("");
  const brief = `then: ${lrLine("brief", again, "--agent RUNNER[:MODEL][@EFFORT]=CRITERIA …")}\n`;
  if (!e.reviewedBefore)
    return (
      `${send} Then run Acceptance, which runs the evidence, checks the acceptance criteria and invariants and judges the decisions. In a review, before the detailed review, iterate on it alone until it scores 10, stopping after 3 rounds without progress, for a point the user must decide, or for a dispute Acceptance rejects; in an analysis, run it once and fix nothing:\n${acceptanceLines(again)}` +
      `\nOnce the user says Acceptance is fine, ask for each criterion whether to evaluate it and with which agent, recommending none, with its reason, for each one that finds nothing to judge in this project and this change (no tests to check, no docs to keep in sync):\n${criteria}${brief}`
    );
  const show = showReviewed(evals, e, branch);
  if (e.acceptanceLoop)
    return (
      `${send} This round is one of Acceptance's own loop: run Acceptance alone, with the same agent:\n${acceptanceLines(again)}` +
      `Iterate until it is back to 10 or its loop stops (step 3 of the skill), each round prepared with lr prepare --acceptance-loop, then show the result. The next round of the detailed review, prepared without --acceptance-loop, runs the reviewers of the last round that had them (${show} ends with them).\n`
    );
  return (
    `${send} The branch had a detailed review, so this round runs its reviewers without Acceptance: the reviewers of the last round that had them, as they were (${show} ends with them: leave Acceptance's out), unless the user names a change; take out a criterion this round no longer has. This round's criteria:\n${criteria}${brief}` +
    `\nWhen the series of rounds ends (nothing blocks, the rounds asked for are done, or you stop), run Acceptance once on its last round, after its reviewers:\n${acceptanceLines(again)}Below 10, its own loop takes over: prepare each of its rounds with lr prepare --acceptance-loop.\n`
  );
}

/** The two ways to brief Acceptance, as lr prepare prints them. */
const acceptanceLines = (again: string) =>
  `  ${lrLine("brief", again, "--acceptance")}                                (the user's default agent: lr config)\n  ${lrLine("brief", again, "--agent RUNNER[:MODEL][@EFFORT]=acceptance")}   (the agent the user names)\n`;

interface Target {
  id: number;
  again: string;
}

/**
 * The evaluation a command acts on: the id given, or the latest evaluation of the current branch.
 * Several sessions share a repository's evaluations, so from a branch an id of another branch's
 * evaluation is refused unless the owner says it is meant (--other-branch).
 */
function target(io: Io, evals: Evals, arg: string | undefined, otherBranch: boolean | undefined, usage: string, say: (s: string) => void): Target {
  const branch = g.currentBranch(io.cwd);
  if (arg === undefined) {
    if (!branch) throw new LrError(`No current branch (detached HEAD): name the evaluation. Usage: ${usage}`);
    const latest = latestOf(evals, branch);
    if (!latest) throw new LrError(`No evaluation of branch ${branch}: run lr prepare, or name the evaluation. Usage: ${usage}`);
    say(`Evaluation #${latest.id}: the latest of branch ${branch}.\n`);
    return { id: latest.id, again: "" };
  }
  const e = evals.get(idArg(arg, usage));
  if (branch && branchName(e.head) !== branch && !otherBranch) {
    const own = latestOf(evals, branch);
    throw new LrError(
      `Evaluation #${e.id} is of branch ${e.head}, and this checkout is on ${branch}` +
        (own ? `, whose latest evaluation is #${own.id}: run the command without an id to use it.` : `, which has no evaluation.`) +
        ` To use #${e.id} anyway (a branch prepared from this checkout with lr prepare --head), add --other-branch.`,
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

function printChanges(all: Changes, out: (s: string) => void): void {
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
      `\nCheck that each one builds and passes its tests on its own, then push them and open one pull request each, into the branch shown.` +
      `\nRecord them with lr split --link BRANCH=URL [--link BRANCH=URL …], then put lr split --markdown --chunk BRANCH in each description.\n`,
  );
}

function rewritePagesOfHead(io: Io, evals: Evals, headSha: string): void {
  for (const e of evals.list()) if (e.headSha === headSha) page(io, evals, e.id);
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
  const headSha = g.revParse(evals.root, head);
  if (!headSha) throw new LrError(`Unknown head: ${head}.`);
  const branch = g.revParse(evals.root, `refs/heads/${head}`) ? head : g.currentBranch(evals.root);
  let split = findSplit(evals.common, headSha, branch);
  if (!split) throw new LrError(`${head} was not split at its current commit, and is no chunk of a split: run lr split --plan FILE on the branch to split.`);
  if (values.link?.length) {
    split = linkPullRequests(split, values.link);
    saveSplit(evals.common, split);
    rewritePagesOfHead(io, evals, split.headSha);
    if (!values.markdown) io.out(`Pull requests recorded:\n${split.chunks.map((c) => `  ${c.branch}  ${!c.pullRequestUrl ? "none yet" : isWebUrl(c.pullRequestUrl) ? c.pullRequestUrl : "invalid address"}\n`).join("")}`);
  }
  if (values.markdown) io.out(splitMarkdown(split, values.chunk));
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

export async function main(argv: string[], terminal: Io): Promise<number> {
  const io: Io = { ...terminal, out: (s) => terminal.out(printable(s)), err: (s) => terminal.err(printable(s)) };
  const [cmd = "help", ...rest] = argv;
  try {
    switch (cmd) {
      case "help":
      case "--help":
      case "-h":
        io.out(rest[0] === "manifest" ? MANIFEST_HELP : rest[0] === "split" ? SPLIT_HELP : USAGE);
        return 0;
      case "version":
      case "--version":
        io.out(`${VERSION}\n`);
        return 0;
      case "prepare": {
        const { values } = parseArgs({ args: rest, options: { ...CHANGE_OPTIONS, json: { type: "boolean" } } });
        const evals = new Evals(io.cwd);
        evals.sweep();
        const e = prepare(io, evals, values);
        const again = naming(evals, e, g.currentBranch(io.cwd));
        const path = page(io, evals, e.id);
        const heavy = notEmbedded(path);
        if (heavy.length)
          io.err(
            `Too large to embed in the page: ${heavy.join(", ")}. A harness preview shows the page alone and cannot load them: crop each screenshot to what it proves, and keep it small.` + String.fromCharCode(10),
          );
        if (values.json) io.out(JSON.stringify({ id: e.id, page: path, link: fileLink(path), criteria: e.criteria.map(({ id, name, question }) => ({ id, name, question })) }) + "\n");
        else
          io.out(
            `Evaluation #${e.id} prepared.\nPage: ${path}\n      ${fileLink(path)}\n` +
              (e.previous
                ? `\nIt answers evaluation #${e.previous}.\n`
                : e.fresh
                  ? "\nA fresh start: a new round 1 that answers no earlier round, whose reviewers do not get the rounds before it.\n"
                  : "\nFirst round of this branch, with nothing to answer yet.\n") +
              nextSteps(evals, e, again, g.currentBranch(io.cwd)),
          );
        return 0;
      }
      case "brief": {
        const { values, positionals } = parseArgs({
          args: rest,
          options: { agent: { type: "string", multiple: true }, acceptance: { type: "boolean" }, json: { type: "boolean" }, "other-branch": { type: "boolean" } },
          allowPositionals: true,
        });
        const usage = "lr brief [<id>] [--acceptance | --agent RUNNER[:MODEL][@EFFORT]=CRITERIA …] [--other-branch]";
        if (positionals.length > 1) throw new LrError(`Usage: ${usage}`);
        if (values.acceptance && values.agent?.length) throw new LrError("--acceptance runs Acceptance alone: give the other criteria in a later lr brief.");
        const evals = new Evals(io.cwd);
        const { id, again } = target(io, evals, positionals[0], values["other-branch"], usage, values.json ? io.err : io.out);
        if (values.acceptance) {
          const spec = readConfig(home(io)).acceptance;
          if (!spec)
            throw new LrError(
              `No default agent for Acceptance. Ask the user which agent runs it, then ${lrLine("brief", again, "--agent RUNNER[:MODEL][@EFFORT]=acceptance")}; to keep it as their default: lr config acceptance RUNNER[:MODEL][@EFFORT].`,
            );
          evals.setAgents(id, [parseAgent(`${spec}=${ACCEPTANCE}`)]);
        } else if (values.agent?.length) evals.setAgents(id, values.agent.map(parseAgent));
        const self = io.self ?? "lr";
        const ready = evals.brief(id, (agent) => `${self} submit ${id} ${agent}`);
        const e = evals.get(id);
        const path = page(io, evals, id);
        const rows = ready.map((r) => ({ ...r, ...e.agents.find((a) => a.id === r.agent)! }));
        if (values.json) {
          io.out(JSON.stringify(rows.map((r) => ({ agent: r.agent, runner: r.runner, model: r.model, effort: r.effort ?? null, criteria: r.criteria, prompt: r.prompt, checkout: r.checkout })), null, 1) + "\n");
          return 0;
        }
        if (!rows.length) {
          io.out(`Every reviewer of evaluation #${id} handed in its result: ${lrLine("show", again)}.\n`);
          return 0;
        }
        const weak = rows.filter(weakAgent);
        io.out(
          `Evaluation #${id}: ${rows.length} reviewer${rows.length > 1 ? "s" : ""} to launch, all at once, each as a new subagent (not a fork of you), on its model and reasoning level:\n\n` +
            rows.map((r) => `  ${r.agent}  ${agentHow(r)}: ${r.criteria.join(", ")}\n      Read ${r.prompt} and do what it says.\n`).join("") +
            (weak.length
              ? `\nWarning, tell the user: ${weak.map((r) => `${r.agent} (${agentHow(r)})`).join(", ")} ${weak.length > 1 ? "run" : "runs"} on a small model or a low reasoning level. It may miss points, and reaching a good score may take more rounds.\n`
              : "") +
            `\nGive each one only its line "Read … and do what it says.": the prompt holds the rest. Each hands in its result with lr submit.\n` +
            `When they all have, send the user the page's link with a short summary: ${path}\n      ${fileLink(path)}\n`,
        );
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
        const done = e.agents.filter((a) => a.status === "done").length;
        io.out(`Result of ${agent} handed in: ${done} of ${e.agents.length} reviewers of evaluation #${id} done.\n`);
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
              set.criteria.map((c) => `  ${c.id.padEnd(12)} ${c.name}: ${c.question}${c.judges.length ? ` (judges ${c.judges.join(", ")}; minimum ${c.minimum})` : ` (minimum ${c.minimum})`}\n`).join(""),
          );
        return 0;
      }
      case "config": {
        const { values, positionals } = parseArgs({ args: rest, options: { unset: { type: "boolean" } }, allowPositionals: true });
        const config = readConfig(home(io));
        if (!positionals.length) {
          io.out(`acceptance  ${config.acceptance ?? "not set: lr brief --acceptance asks for an agent"}  (the agent that runs Acceptance)\n`);
          return 0;
        }
        if (positionals[0] !== "acceptance" || (values.unset ? positionals.length !== 1 : positionals.length !== 2))
          throw new LrError("Usage: lr config [acceptance RUNNER[:MODEL][@EFFORT] | acceptance --unset]");
        if (values.unset) delete config.acceptance;
        else {
          const spec = positionals[1]!;
          parseAgent(`${spec}=${ACCEPTANCE}`);
          config.acceptance = spec;
        }
        const file = writeConfig(home(io), config);
        io.out(values.unset ? `Acceptance has no default agent any more (${file}).\n` : `Acceptance runs with ${config.acceptance} when the user names no agent (${file}).\n`);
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
        const targets = values.dir ? [resolve(io.cwd, values.dir)] : skillHomes(values.local ? io.cwd : (io.home ?? defaultHome()));
        const done = installSkills(targets);
        io.out(`Skills installed:\n${done.written.map((w) => `  ${w}\n`).join("")}`);
        if (done.removed.length) io.out(`Retired skills removed:\n${done.removed.map((d) => `  ${d}\n`).join("")}`);
        return 0;
      }
      case "list": {
        const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" } } });
        const list = new Evals(io.cwd).list().map(summarize);
        if (values.json) io.out(JSON.stringify(list, null, 1) + "\n");
        else if (!list.length) io.out("No evaluation yet: run lr prepare.\n");
        else
          for (const s of list) {
            const scores = Object.entries(s.scores).map(([c, v]) => `${c} ${v}`).join(", ");
            io.out(`#${s.id}  ${s.head} → ${s.base}  ${s.status}${scores ? `  (${scores})` : ""}\n`);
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
        const points = evals.points(e);
        const shown = shownAcceptance(e);
        // The findings with their ids, which a next round's responses name, and the round's numbered points.
        if (values.json) io.out(JSON.stringify({ ...e, page: path, scores: overall(shown.e), acceptanceFrom: shown.from, findings: findings(e), points }, null, 1) + "\n");
        else if (values.markdown) io.out(pointsTable(e, points, (n) => fileLink(pointFile(path, n))));
        else if (values.pr) io.out(markdownSummary(e, (name) => evals.file(id, name)));
        else printEval(e, points, again, showReviewed(evals, e, g.currentBranch(io.cwd)), path, io.out);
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
          if (values.json) io.out(JSON.stringify({ base, mergeBaseSha: all.mergeBaseSha, headSha: all.headSha, changes: all.changes }, null, 1) + "\n");
          else printChanges(all, io.out);
          return 0;
        }
        const split = createChunks(evals.root, evals.common, all, readPlan(io, values.plan), {
          force: values.force,
          sourceBranch: head,
          kept: protectedBranches(evals.root, base, head),
        });
        rewritePagesOfHead(io, evals, split.headSha);
        if (values.json) io.out(JSON.stringify(split, null, 1) + "\n");
        else printSplit(split, io.out);
        return 0;
      }
      default:
        io.err(`Unknown command: ${cmd}\n\n${USAGE}`);
        return 2;
    }
  } catch (e) {
    io.err(`${(e as Error).message}\n`);
    return 1;
  }
}
