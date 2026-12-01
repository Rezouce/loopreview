import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Evals, type NewAgent } from "../core/evals.ts";
import * as g from "../core/git.ts";
import { contextItems } from "../core/manifest.ts";
import { CRITERIA, CRITERION_IDS, EFFORTS, LrError, RUNNERS, criterion, type CriterionId, type Evaluation, type RunnerId } from "../core/model.ts";
import { fileLink, writePage, type PageAssets } from "../core/page.ts";
import { contextNotes, evalStatus, findings, overall, scoreLabel, summarize } from "../core/scores.ts";
import { defaultHome, installSkills, skillHomes } from "../core/skills.ts";
import { VERSION } from "../core/version.ts";
import { MANIFEST_HELP } from "./manifest-help.ts";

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

export const USAGE = `lr: evaluate a branch with agents that score each part of its code.

  lr prepare --manifest FILE [--base B] [--head H] [--intent TEXT] [--json]
      Prepares an evaluation of H (the current branch) against B (the default branch) and writes
      its page, an HTML file to open in a browser: the task, the proofs and the manifest. Then ask
      the user which criteria and agents to run, and get them ready with lr brief.
        --manifest     required: what you provide besides the code, as JSON, with at least one
                       proof that the change works (see lr help manifest)

  lr brief <id> [--agent SPEC …] [--json]
      Sets the reviewers of an evaluation (the first time), and gets ready those that did not hand
      in their result: a checkout of the head and a prompt each. Launch one new subagent per
      reviewer, on its model and reasoning level, and give it only: Read <its prompt> and do what
      it says.
        --agent SPEC   one per reviewer: RUNNER[:MODEL][@EFFORT]=CRITERIA, e.g. codex@high=bugs,security
                       criteria: ${CRITERION_IDS.join(", ")}
                       levels: ${RUNNERS.map((r) => `${r.id} ${EFFORTS[r.id].join("|")}`).join("; ")}

  lr submit <id> <agent> [FILE] [--repo DIR]
      Hands in a reviewer's result (by default the file its prompt names), checks it and rewrites
      the page. The reviewers run it, with --repo: a folder of the repository evaluated.

  lr page <id> [--open]       Writes the page of an evaluation again and prints its path.
  lr list [--json]            The evaluations of this repository.
  lr show <id> [--json]       Scores and findings of an evaluation, worst first.

  lr install-skills [--local | --dir D]
      Installs the agent skill (loopreview) for every harness: ~/.claude/skills (Claude
      Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…). --local installs in this
      project, --dir in one folder.
  lr version
  lr help manifest            The format of the manifest.
`;

const NAMES: Record<string, string> = Object.fromEntries(CRITERIA.map((c) => [c.id, c.name]));

const CHANGE_OPTIONS = {
  base: { type: "string" },
  head: { type: "string" },
  intent: { type: "string" },
  manifest: { type: "string" },
} as const;

function parseCriteria(list: string): CriterionId[] {
  const ids = list.split(",").map((s) => s.trim()).filter(Boolean);
  for (const id of ids) if (!criterion(id)) throw new LrError(`Unknown criterion: ${id}. Known: ${CRITERION_IDS.join(", ")}.`);
  return ids as CriterionId[];
}

function parseRunner(r: string): RunnerId {
  if (!RUNNERS.some((x) => x.id === r)) throw new LrError(`Unknown runner: ${r}. Known: ${RUNNERS.map((x) => x.id).join(", ")}.`);
  return r as RunnerId;
}

/** "codex:o3@high=bugs,security" → an agent. */
export function parseAgent(spec: string): NewAgent {
  const m = /^([a-z]+)(?::([^=@]+))?(?:@([a-z]+))?=(.+)$/.exec(spec.trim());
  if (!m) throw new LrError(`Invalid --agent "${spec}": expected RUNNER[:MODEL][@EFFORT]=CRITERIA, e.g. claude@high=bugs,security.`);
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
  if (!path) throw new LrError("Pass --manifest: a JSON file with at least one proof that the change works. Run lr help manifest for the format.");
  const file = resolve(io.cwd, path);
  const text = readText(file, "the manifest");
  try {
    return { manifest: JSON.parse(text), manifestDir: dirname(file) };
  } catch (e) {
    throw new LrError(`The manifest is not valid JSON: ${(e as Error).message}`);
  }
}

function prepare(io: Io, evals: Evals, values: { base?: string; head?: string; intent?: string; manifest?: string }): Evaluation {
  const head = values.head ?? g.currentBranch(evals.root) ?? "HEAD";
  const base = values.base ?? g.defaultBase(evals.root);
  if (!base) throw new LrError("No default branch found: pass --base.");
  return evals.create({ base, head, intent: values.intent ?? "", createdBy: g.userName(evals.root), ...readManifest(io, values.manifest) });
}

const page = (io: Io, evals: Evals, id: number) => writePage(evals, id, io.assets === undefined ? undefined : io.assets);

const bar = (score: number | undefined) => (score === undefined ? "  –" : String(score).padStart(3));

const agentHow = (a: { runner: string; model: string | null; effort?: string | null }) =>
  [a.runner, a.model ?? "default model", a.effort ? `reasoning ${a.effort}` : "default reasoning"].join(", ");

/** The summary of the agent whose score is the criterion's (the lowest), so the two never disagree. */
export function criterionSummary(e: Evaluation, c: CriterionId): string | undefined {
  const all = e.agents.flatMap((a) => (a.status === "done" && a.criteria.includes(c) ? (a.result?.summary.filter((x) => x.criterion === c) ?? []) : []));
  return all.sort((a, b) => a.score - b.score)[0]?.summary;
}

function printEval(e: Evaluation, pagePath: string, out: (s: string) => void) {
  const scores = overall(e);
  out(`Evaluation #${e.id}: ${e.head} → ${e.base} (${evalStatus(e)})\n`);
  for (const a of e.agents) out(`  agent ${a.id} (${agentHow(a)}; ${a.criteria.join(", ")}): ${a.status}\n`);
  out("\n");
  for (const c of CRITERIA) {
    if (!e.agents.some((a) => a.criteria.includes(c.id))) continue;
    const s = scores[c.id];
    const summary = criterionSummary(e, c.id);
    out(`${bar(s)}/10  ${c.name}${s === undefined ? "" : ` (${scoreLabel(s)})`}\n`);
    if (summary) out(`        ${summary}\n`);
  }
  const found = findings(e).filter((f) => f.score < 8);
  if (found.length) {
    out("\nFindings, worst first:\n");
    for (const f of found) {
      const where = f.part ? `${f.part}${f.lineStart ? ` line ${f.lineStart}${f.lineEnd && f.lineEnd !== f.lineStart ? `–${f.lineEnd}` : ""}` : ""}` : "whole change";
      out(`${bar(f.score)}/10  [${NAMES[f.criterion]}] ${f.title} (${where})\n`);
    }
  }
  const notes = contextNotes(e);
  if (!e.manifest?.proofs.length) out("\nNo verification: nothing shows that the change works.\n");
  else {
    out("\nVerification:\n");
    for (const p of e.manifest.proofs) {
      const v = notes.get(`proof:${p.id}`) ?? [];
      out(`${bar(v.length ? Math.min(...v.map((n) => n.score)) : undefined)}/10  ${p.title}\n`);
    }
  }
  const weak = e.manifest ? contextItems(e.manifest).flatMap((x) => (notes.get(x.item) ?? []).filter((n) => n.score < 8).map((n) => ({ ...x, ...n }))) : [];
  if (weak.length) {
    out("\nWhat the owner provided, judged weak:\n");
    for (const w of weak.sort((a, b) => a.score - b.score)) out(`${bar(w.score)}/10  [${NAMES[w.criterion]}] ${w.item} ${w.title}${w.note ? `: ${w.note}` : ""}\n`);
  }
  out(`\nPage: ${pagePath}\n      ${fileLink(pagePath)}\n`);
}

function idArg(positionals: string[], usage: string): number {
  const id = Number(String(positionals[0] ?? "").replace(/^#/, ""));
  if (!Number.isInteger(id) || id < 1) throw new LrError(`Usage: ${usage}`);
  return id;
}

export async function main(argv: string[], io: Io): Promise<number> {
  const [cmd = "help", ...rest] = argv;
  try {
    switch (cmd) {
      case "help":
      case "--help":
      case "-h":
        io.out(rest[0] === "manifest" ? MANIFEST_HELP : USAGE);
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
        const path = page(io, evals, e.id);
        if (values.json) io.out(JSON.stringify({ id: e.id, page: path, link: fileLink(path) }) + "\n");
        else
          io.out(
            `Evaluation #${e.id} prepared.\nPage: ${path}\n      ${fileLink(path)}\n` +
              `Show it to the user, ask which criteria and agents to run, then: lr brief ${e.id} --agent RUNNER[:MODEL][@EFFORT]=CRITERIA …\n`,
          );
        return 0;
      }
      case "brief": {
        const { values, positionals } = parseArgs({ args: rest, options: { agent: { type: "string", multiple: true }, json: { type: "boolean" } }, allowPositionals: true });
        const id = idArg(positionals, "lr brief <id> --agent RUNNER[:MODEL][@EFFORT]=CRITERIA …");
        const evals = new Evals(io.cwd);
        if (values.agent?.length) evals.setAgents(id, values.agent.map(parseAgent));
        const self = io.self ?? "lr";
        // The repository is given: a reviewer may run the command from anywhere.
        const ready = evals.brief(id, (agent) => `${self} submit ${id} ${agent} --repo "${evals.reviewer(id, agent).checkout.replace(/\\/g, "/")}"`);
        const e = evals.get(id);
        const path = page(io, evals, id);
        const rows = ready.map((r) => ({ ...r, ...e.agents.find((a) => a.id === r.agent)! }));
        if (values.json) {
          io.out(JSON.stringify(rows.map((r) => ({ agent: r.agent, runner: r.runner, model: r.model, effort: r.effort ?? null, criteria: r.criteria, prompt: r.prompt, checkout: r.checkout })), null, 1) + "\n");
          return 0;
        }
        if (!rows.length) {
          io.out(`Every reviewer of evaluation #${id} handed in its result: lr show ${id}.\n`);
          return 0;
        }
        io.out(
          `Evaluation #${id}: ${rows.length} reviewer${rows.length > 1 ? "s" : ""} to launch, all at once, each as a new subagent (not a fork of you), on its model and reasoning level:\n\n` +
            rows.map((r) => `  ${r.agent}  ${agentHow(r)}: ${r.criteria.join(", ")}\n      Read ${r.prompt} and do what it says.\n`).join("") +
            `\nGive each one only its line "Read … and do what it says.": the prompt holds the rest. Each hands in its result with lr submit.\n` +
            `When they all have, show the user the page: ${path}\n      ${fileLink(path)}\n`,
        );
        return 0;
      }
      case "submit": {
        const { values, positionals } = parseArgs({ args: rest, options: { repo: { type: "string" } }, allowPositionals: true });
        const id = idArg(positionals, "lr submit <id> <agent> [FILE] [--repo DIR]");
        const agent = positionals[1];
        if (!agent) throw new LrError("Usage: lr submit <id> <agent> [FILE] [--repo DIR]");
        const evals = new Evals(values.repo ? resolve(io.cwd, values.repo) : io.cwd);
        const file = positionals[2] ? resolve(io.cwd, positionals[2]) : evals.reviewer(id, agent).result;
        const e = evals.submit(id, agent, readText(file, "the result"));
        page(io, evals, id);
        const done = e.agents.filter((a) => a.status === "done").length;
        io.out(`Result of ${agent} handed in: ${done} of ${e.agents.length} reviewers of evaluation #${id} done.\n`);
        return 0;
      }
      case "page": {
        const { values, positionals } = parseArgs({ args: rest, options: { open: { type: "boolean" } }, allowPositionals: true });
        const id = idArg(positionals, "lr page <id> [--open]");
        const evals = new Evals(io.cwd);
        evals.get(id);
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
            const scores = CRITERIA.filter((c) => s.scores[c.id] !== undefined).map((c) => `${c.id} ${s.scores[c.id]}`).join(", ");
            io.out(`#${s.id}  ${s.head} → ${s.base}  ${s.status}${scores ? `  (${scores})` : ""}\n`);
          }
        return 0;
      }
      case "show": {
        const { values, positionals } = parseArgs({ args: rest, options: { json: { type: "boolean" } }, allowPositionals: true });
        const id = idArg(positionals, "lr show <id>");
        const evals = new Evals(io.cwd);
        evals.sweep();
        const e = evals.get(id);
        const path = page(io, evals, id);
        if (values.json) io.out(JSON.stringify({ ...e, page: path, scores: overall(e) }, null, 1) + "\n");
        else printEval(e, path, io.out);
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
