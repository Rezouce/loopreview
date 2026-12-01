import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { contextItems } from "../core/manifest.ts";
import { MANIFEST_HELP } from "./manifest-help.ts";
import { defaultHome, installSkills, rememberTargets, skillHomes } from "../core/skills.ts";
import { Evals, type NewAgent } from "../core/evals.ts";
import * as g from "../core/git.ts";
import { CRITERIA, CRITERION_IDS, LrError, RUNNERS, criterion, type CriterionId, type Evaluation, type RunnerId } from "../core/model.ts";
import { configDir, DEFAULT_PORT, evalUrl, Projects } from "../core/projects.ts";
import { launchAgent, type Launch } from "../core/runner.ts";
import { contextNotes, evalStatus, findings, overall, scoreLabel, summarize } from "../core/scores.ts";
import { VERSION } from "../core/version.ts";

export interface Io {
  cwd: string;
  env: Record<string, string | undefined>;
  out: (s: string) => void;
  err: (s: string) => void;
  launch?: Launch;
  /** The home folder the skills install into (tests set it). */
  home?: string;
  serve?: (o: { projects: Projects; port: number; open: boolean; project: string | null }) => Promise<void>;
}

export const USAGE = `lr: evaluate a branch with agents that score each part of its code.

  lr serve [--port N] [--no-open]
      Opens the web UI (http://127.0.0.1:${DEFAULT_PORT}).

  lr eval --manifest FILE [--base B] [--head H] [--intent TEXT] [--criteria LIST] [--one-agent]
          [--runner claude|codex] [--model M] [--agent RUNNER[:MODEL]=LIST]... [--json]
      Runs an evaluation of H (the current branch) against B (the default branch) and waits
      for its agents. By default one agent per criterion, on every criterion.
        --manifest     required: what you provide besides the code, as JSON, with at least one
                       proof that the change works (see lr help manifest)
        --criteria     criteria to evaluate, comma separated: ${CRITERION_IDS.join(", ")}
        --one-agent    one agent for all the criteria instead of one per criterion
        --agent        an agent and its criteria, e.g. --agent codex=bugs,security (repeatable,
                       replaces --criteria and --one-agent)

  lr list [--json]             The evaluations of this repository.
  lr show <id> [--json]        Scores and findings of an evaluation, worst first.
  lr install-skills [--local | --dir D]
      Installs the agent skill (loopreview) for every harness: ~/.claude/skills (Claude
      Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…). --local installs in this
      project, --dir in one folder.
  lr version
  lr help manifest             The format of the manifest.
`;

const MESSAGES: Record<string, string> = Object.fromEntries(CRITERIA.map((c) => [c.id, c.name]));

function parseCriteria(list: string): CriterionId[] {
  const ids = list.split(",").map((s) => s.trim()).filter(Boolean);
  for (const id of ids) if (!criterion(id)) throw new LrError(`Unknown criterion: ${id}. Known: ${CRITERION_IDS.join(", ")}.`);
  return ids as CriterionId[];
}

function parseRunner(r: string): RunnerId {
  if (!RUNNERS.some((x) => x.id === r)) throw new LrError(`Unknown runner: ${r}. Known: ${RUNNERS.map((x) => x.id).join(", ")}.`);
  return r as RunnerId;
}

/** "codex:o3=bugs,security" → an agent. */
export function parseAgent(spec: string): NewAgent {
  const m = /^([a-z]+)(?::([^=]+))?=(.+)$/.exec(spec.trim());
  if (!m) throw new LrError(`Invalid --agent "${spec}": expected RUNNER[:MODEL]=CRITERIA, e.g. claude=bugs,security.`);
  return { runner: parseRunner(m[1]!), model: m[2] ?? null, criteria: parseCriteria(m[3]!) };
}

const bar = (score: number | undefined) => (score === undefined ? "  –" : String(score).padStart(3));

function printEval(e: Evaluation, url: string, out: (s: string) => void) {
  const scores = overall(e);
  out(`Evaluation #${e.id}: ${e.head} → ${e.base} (${evalStatus(e)})\n`);
  for (const a of e.agents) {
    out(`  agent ${a.id} (${a.runner}${a.model ? ` ${a.model}` : ""}, ${a.criteria.join(", ")}): ${a.status}${a.error ? ` — ${a.error}` : ""}\n`);
  }
  out("\n");
  for (const c of CRITERIA) {
    if (!e.agents.some((a) => a.criteria.includes(c.id))) continue;
    const s = scores[c.id];
    const summary = e.agents.flatMap((a) => a.result?.summary.filter((x) => x.criterion === c.id) ?? [])[0]?.summary;
    out(`${bar(s)}/10  ${c.name}${s === undefined ? "" : ` (${scoreLabel(s)})`}\n`);
    if (summary) out(`        ${summary}\n`);
  }
  const found = findings(e).filter((f) => f.score < 8);
  if (found.length) {
    out(`\nFindings, worst first:\n`);
    for (const f of found) {
      const where = f.part ? `${f.part}${f.lineStart ? ` line ${f.lineStart}${f.lineEnd && f.lineEnd !== f.lineStart ? `–${f.lineEnd}` : ""}` : ""}` : "whole change";
      out(`${bar(f.score)}/10  [${MESSAGES[f.criterion]}] ${f.title} (${where})\n`);
    }
  }
  const notes = contextNotes(e);
  if (!e.manifest?.proofs.length) out(`
No verification: nothing shows that the change works.
`);
  else {
    out(`
Verification:
`);
    for (const p of e.manifest.proofs) {
      const v = notes.get(`proof:${p.id}`) ?? [];
      out(`${bar(v.length ? Math.min(...v.map((n) => n.score)) : undefined)}/10  ${p.title}
`);
    }
  }
  const weakItems = e.manifest
    ? contextItems(e.manifest).flatMap((x) => (notes.get(x.item) ?? []).filter((n) => n.score < 8).map((n) => ({ ...x, ...n })))
    : [];
  if (weakItems.length) {
    out(`\nWhat the owner provided, judged weak:\n`);
    for (const w of weakItems.sort((a, b) => a.score - b.score)) out(`${bar(w.score)}/10  [${MESSAGES[w.criterion]}] ${w.item} ${w.title}${w.note ? `: ${w.note}` : ""}\n`);
  }
  out(`\n${url}\n`);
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
      case "serve": {
        const { values } = parseArgs({ args: rest, options: { port: { type: "string" }, "no-open": { type: "boolean" } } });
        const projects = new Projects(configDir(io.env));
        let project: string | null = null;
        try {
          project = projects.add(io.cwd).project.id;
        } catch {}
        if (!io.serve) throw new Error("lr serve is not available here.");
        await io.serve({ projects, port: values.port ? Number(values.port) : DEFAULT_PORT, open: !values["no-open"], project });
        return 0;
      }
      case "eval": {
        const { values } = parseArgs({
          args: rest,
          options: {
            base: { type: "string" },
            head: { type: "string" },
            intent: { type: "string" },
            manifest: { type: "string" },
            criteria: { type: "string" },
            "one-agent": { type: "boolean" },
            runner: { type: "string" },
            model: { type: "string" },
            agent: { type: "string", multiple: true },
            json: { type: "boolean" },
          },
        });
        const evals = new Evals(io.cwd);
        const head = values.head ?? g.currentBranch(evals.root) ?? "HEAD";
        const base = values.base ?? g.defaultBase(evals.root);
        if (!base) throw new LrError("No default branch found: pass --base.");
        let agents: NewAgent[];
        if (values.agent?.length) agents = values.agent.map(parseAgent);
        else {
          const criteria = values.criteria ? parseCriteria(values.criteria) : CRITERION_IDS;
          const runner = parseRunner(values.runner ?? "claude");
          const model = values.model ?? null;
          agents = values["one-agent"] ? [{ runner, model, criteria }] : criteria.map((c) => ({ runner, model, criteria: [c] }));
        }
        let manifest: unknown;
        let manifestDir: string | undefined;
        if (!values.manifest) throw new LrError("Pass --manifest: a JSON file with at least one proof that the change works. Run lr help manifest for the format.");
        {
          const file = resolve(io.cwd, values.manifest);
          let text: string;
          try {
            text = readFileSync(file, "utf8");
          } catch {
            throw new LrError(`Cannot read the manifest ${file}.`);
          }
          try {
            manifest = JSON.parse(text);
          } catch (e) {
            throw new LrError(`The manifest is not valid JSON: ${(e as Error).message}`);
          }
          manifestDir = dirname(file);
        }
        const e = evals.create({ base, head, intent: values.intent ?? "", agents, createdBy: g.userName(evals.root), manifest, manifestDir });
        new Projects(configDir(io.env)).add(evals.root);
        const url = evalUrl(evals.common, e.id);
        if (!values.json) io.err(`Evaluation #${e.id} started with ${e.agents.length} agent${e.agents.length > 1 ? "s" : ""}: ${url}\n`);
        let last = "";
        const done = await evals.run(e.id, {
          launch: io.launch ?? launchAgent,
          onChange: () => {
            if (values.json) return;
            const now = evals.get(e.id).agents.map((a) => `${a.id} ${a.status}`).join(", ");
            if (now !== last) io.err(`  ${(last = now)}\n`);
          },
        });
        if (values.json) io.out(JSON.stringify({ ...done, url, scores: overall(done) }, null, 1) + "\n");
        else printEval(done, url, io.out);
        return done.agents.some((a) => a.status === "done") ? 0 : 1;
      }
      case "install-skills": {
        const { values } = parseArgs({ args: rest, options: { local: { type: "boolean" }, dir: { type: "string" } } });
        if (values.local && values.dir) throw new LrError("--local and --dir are mutually exclusive.");
        const targets = values.dir ? [resolve(io.cwd, values.dir)] : skillHomes(values.local ? io.cwd : (io.home ?? defaultHome()));
        const done = installSkills(targets);
        rememberTargets(io.env, targets);
        io.out(`Skills installed:
${done.written.map((w) => `  ${w}
`).join("")}`);
        if (done.removed.length) io.out(`Retired skills removed:
${done.removed.map((d) => `  ${d}
`).join("")}`);
        return 0;
      }
      case "list": {
        const { values } = parseArgs({ args: rest, options: { json: { type: "boolean" } } });
        const list = new Evals(io.cwd).list().map(summarize);
        if (values.json) io.out(JSON.stringify(list, null, 1) + "\n");
        else if (!list.length) io.out("No evaluation yet: run lr eval.\n");
        else
          for (const s of list) {
            const scores = CRITERIA.filter((c) => s.scores[c.id] !== undefined).map((c) => `${c.id} ${s.scores[c.id]}`).join(", ");
            io.out(`#${s.id}  ${s.head} → ${s.base}  ${s.status}${scores ? `  (${scores})` : ""}\n`);
          }
        return 0;
      }
      case "show": {
        const { values, positionals } = parseArgs({ args: rest, options: { json: { type: "boolean" } }, allowPositionals: true });
        const id = Number(String(positionals[0] ?? "").replace(/^#/, ""));
        if (!Number.isInteger(id) || id < 1) throw new LrError("Usage: lr show <id>");
        const evals = new Evals(io.cwd);
        const e = evals.get(id);
        const url = evalUrl(evals.common, id);
        if (values.json) io.out(JSON.stringify({ ...e, url, scores: overall(e) }, null, 1) + "\n");
        else printEval(e, url, io.out);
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
