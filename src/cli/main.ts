import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cancelAll, Evals, type NewAgent } from "../core/evals.ts";
import * as g from "../core/git.ts";
import { contextItems } from "../core/manifest.ts";
import { CRITERIA, CRITERION_IDS, EFFORTS, LrError, RUNNERS, criterion, type CriterionId, type Evaluation, type RunnerId } from "../core/model.ts";
import { fileLink, writePage, type PageAssets } from "../core/page.ts";
import { launchAgent, type Launch } from "../core/runner.ts";
import { contextNotes, evalStatus, findings, overall, scoreLabel, summarize } from "../core/scores.ts";
import { defaultHome, installSkills, skillHomes } from "../core/skills.ts";
import { VERSION } from "../core/version.ts";
import { MANIFEST_HELP } from "./manifest-help.ts";

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  out: (s: string) => void;
  err: (s: string) => void;
  launch?: Launch;
  /** The home folder the skills install into (tests set it). */
  home?: string;
  /** Opens a file in the default browser (lr page --open). */
  open?: (path: string) => void;
  /** The built UI to inline in pages; tests pass their own. Undefined loads it from the build. */
  assets?: PageAssets | null;
  /** How often `lr wait` looks at the evaluation (tests shorten it). */
  pollMs?: number;
}

export const USAGE = `lr: evaluate a branch with agents that score each part of its code.

  lr prepare --manifest FILE [--base B] [--head H] [--intent TEXT] [--json]
      Prepares an evaluation of H (the current branch) against B (the default branch) and writes
      its page, an HTML file to open in a browser: the task, the proofs and the manifest. Then ask
      the user which agents to run, and run them with lr run.
        --manifest     required: what you provide besides the code, as JSON, with at least one
                       proof that the change works (see lr help manifest)

  lr run <id> [AGENTS] [--again IDS] [--json]
      Runs the agents of a prepared evaluation and waits for them, rewriting its page as they end;
      then prints the result. --again a1,a3 runs those agents of the evaluation again.

  lr wait <id> [--timeout MINUTES] [--json]
      Waits until the agents of an evaluation have all ended (when lr run runs elsewhere).

  lr eval --manifest FILE [--base B] [--head H] [--intent TEXT] [AGENTS] [--json]
      prepare and run in one go.

  lr page <id> [--open]       Writes the page of an evaluation again and prints its path.
  lr list [--json]            The evaluations of this repository.
  lr show <id> [--json]       Scores and findings of an evaluation, worst first.

  AGENTS (by default one claude agent per criterion, on every criterion):
        --criteria LIST    criteria to evaluate, comma separated: ${CRITERION_IDS.join(", ")}
        --one-agent        one agent for all the criteria instead of one per criterion
        --runner R         claude or codex
        --model M          the runner's model
        --effort E         reasoning level: ${RUNNERS.map((r) => `${r.id} ${EFFORTS[r.id].join("|")}`).join("; ")}
        --agent SPEC       RUNNER[:MODEL][@EFFORT]=CRITERIA, e.g. --agent codex@high=bugs,security
                           (repeatable, replaces the options above)

  lr install-skills [--local | --dir D]
      Installs the agent skill (loopreview) for every harness: ~/.claude/skills (Claude
      Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…). --local installs in this
      project, --dir in one folder.
  lr version
  lr help manifest            The format of the manifest.
`;

const NAMES: Record<string, string> = Object.fromEntries(CRITERIA.map((c) => [c.id, c.name]));

const AGENT_OPTIONS = {
  criteria: { type: "string" },
  "one-agent": { type: "boolean" },
  runner: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  agent: { type: "string", multiple: true },
} as const;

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

type AgentValues = { criteria?: string; "one-agent"?: boolean; runner?: string; model?: string; effort?: string; agent?: string[] };

export function agentsFrom(values: AgentValues): NewAgent[] {
  if (values.agent?.length) return values.agent.map(parseAgent);
  const criteria = values.criteria ? parseCriteria(values.criteria) : CRITERION_IDS;
  const base = { runner: parseRunner(values.runner ?? "claude"), model: values.model ?? null, effort: values.effort ?? null };
  return values["one-agent"] ? [{ ...base, criteria }] : criteria.map((c) => ({ ...base, criteria: [c] }));
}

function readManifest(io: Io, path: string | undefined): { manifest: unknown; manifestDir: string } {
  if (!path) throw new LrError("Pass --manifest: a JSON file with at least one proof that the change works. Run lr help manifest for the format.");
  const file = resolve(io.cwd, path);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new LrError(`Cannot read the manifest ${file}.`);
  }
  try {
    return { manifest: JSON.parse(text), manifestDir: dirname(file) };
  } catch (e) {
    throw new LrError(`The manifest is not valid JSON: ${(e as Error).message}`);
  }
}

function prepare(io: Io, evals: Evals, values: { base?: string; head?: string; intent?: string; manifest?: string }, agents?: NewAgent[]): Evaluation {
  const head = values.head ?? g.currentBranch(evals.root) ?? "HEAD";
  const base = values.base ?? g.defaultBase(evals.root);
  if (!base) throw new LrError("No default branch found: pass --base.");
  return evals.create({ base, head, intent: values.intent ?? "", agents, createdBy: g.userName(evals.root), ...readManifest(io, values.manifest) });
}

const page = (io: Io, evals: Evals, id: number) => writePage(evals, id, io.assets === undefined ? undefined : io.assets);

const bar = (score: number | undefined) => (score === undefined ? "  –" : String(score).padStart(3));

/** The summary of the agent whose score is the criterion's (the lowest), so the two never disagree. */
function criterionSummary(e: Evaluation, c: CriterionId): string | undefined {
  const all = e.agents.flatMap((a) => (a.status === "done" && a.criteria.includes(c) ? (a.result?.summary.filter((x) => x.criterion === c) ?? []) : []));
  return all.sort((a, b) => a.score - b.score)[0]?.summary;
}

function printEval(e: Evaluation, pagePath: string, out: (s: string) => void) {
  const scores = overall(e);
  out(`Evaluation #${e.id}: ${e.head} → ${e.base} (${evalStatus(e)})\n`);
  for (const a of e.agents) {
    const how = [a.runner, a.model, a.effort && `effort ${a.effort}`].filter(Boolean).join(" ");
    out(`  agent ${a.id} (${how}, ${a.criteria.join(", ")}): ${a.status}${a.error ? ` — ${a.error}` : ""}\n`);
  }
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

function report(io: Io, e: Evaluation, pagePath: string, json: boolean | undefined): number {
  if (json) io.out(JSON.stringify({ ...e, page: pagePath, scores: overall(e) }, null, 1) + "\n");
  else printEval(e, pagePath, io.out);
  return e.agents.some((a) => a.status === "done") ? 0 : 1;
}

/** Runs the agents in this process, rewriting the page as they end; Ctrl+C cancels them before lr exits. */
async function runHere(io: Io, evals: Evals, id: number, json: boolean | undefined, only?: string[]): Promise<Evaluation> {
  let last = "";
  const stop = () => cancelAll();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    return await evals.run(
      id,
      {
        launch: io.launch ?? launchAgent,
        onChange: () => {
          const now = evals.get(id).agents.map((a) => `${a.id} ${a.status}`).join(", ");
          if (now === last) return;
          last = now;
          page(io, evals, id);
          if (!json) io.err(`  ${now}\n`);
        },
      },
      only,
    );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

function idArg(positionals: string[], usage: string): number {
  const id = Number(String(positionals[0] ?? "").replace(/^#/, ""));
  if (!Number.isInteger(id) || id < 1) throw new LrError(`Usage: ${usage}`);
  return id;
}

const ended = (e: Evaluation) => e.agents.length > 0 && !e.agents.some((a) => a.status === "running" || a.status === "queued");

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
        const e = prepare(io, evals, values);
        const path = page(io, evals, e.id);
        if (values.json) io.out(JSON.stringify({ id: e.id, page: path, link: fileLink(path) }) + "\n");
        else
          io.out(
            `Evaluation #${e.id} prepared.\nPage: ${path}\n      ${fileLink(path)}\n` +
              `Show it to the user, ask which criteria and agents to run, then: lr run ${e.id} --agent RUNNER[:MODEL][@EFFORT]=CRITERIA …\n`,
          );
        return 0;
      }
      case "run": {
        const { values, positionals } = parseArgs({ args: rest, options: { ...AGENT_OPTIONS, again: { type: "string" }, json: { type: "boolean" } }, allowPositionals: true });
        const id = idArg(positionals, "lr run <id> [--criteria …] [--again a1,a2]");
        const evals = new Evals(io.cwd);
        let only: string[] | undefined;
        if (values.again) only = values.again.split(",").map((s) => s.trim()).filter(Boolean);
        else evals.setAgents(id, agentsFrom(values));
        const done = await runHere(io, evals, id, values.json, only);
        return report(io, done, page(io, evals, id), values.json);
      }
      case "eval": {
        const { values } = parseArgs({ args: rest, options: { ...CHANGE_OPTIONS, ...AGENT_OPTIONS, json: { type: "boolean" } } });
        const evals = new Evals(io.cwd);
        const e = prepare(io, evals, values, agentsFrom(values));
        const path = page(io, evals, e.id);
        if (!values.json) io.err(`Evaluation #${e.id} started with ${e.agents.length} agent${e.agents.length > 1 ? "s" : ""}: ${path}\n`);
        const done = await runHere(io, evals, e.id, values.json);
        return report(io, done, page(io, evals, e.id), values.json);
      }
      case "wait": {
        const { values, positionals } = parseArgs({ args: rest, options: { timeout: { type: "string" }, json: { type: "boolean" } }, allowPositionals: true });
        const id = idArg(positionals, "lr wait <id> [--timeout MINUTES]");
        const minutes = values.timeout === undefined ? Infinity : Number(values.timeout);
        if (!(minutes > 0)) throw new LrError(`--timeout takes a number of minutes, not "${values.timeout}".`);
        const evals = new Evals(io.cwd);
        const until = Date.now() + minutes * 60_000;
        let e = evals.get(id);
        while (!ended(e)) {
          if (Date.now() > until) {
            io.err(`Evaluation #${id} is still ${e.agents.length ? "running" : "waiting for its agents"} after ${values.timeout} min.\n`);
            return 3;
          }
          await new Promise((r) => setTimeout(r, io.pollMs ?? 2000));
          e = evals.get(id);
        }
        return report(io, e, page(io, evals, id), values.json);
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
        const e = evals.get(id);
        report(io, e, evals.pageFile(id), values.json);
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
