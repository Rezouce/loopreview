import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentResult, EvalEvent, Evaluation } from "../src/core/model.ts";
import { Evals } from "../src/core/evals.ts";
import type { CodeSource } from "../src/core/extracts.ts";

export interface Repo {
  dir: string;
  git: (...args: string[]) => string;
  write: (path: string, content: string) => void;
  commit: (msg: string) => string;
  cleanup: () => void;
}

export function makeRepo(): Repo {
  const dir = mkdtempSync(join(tmpdir(), "lr-repo-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Human Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = (msg: string) => {
    git("add", "-A");
    // No background maintenance after each commit: one git process less each time.
    git("-c", "maintenance.auto=false", "commit", "-q", "-m", msg);
    return git("rev-parse", "HEAD").trim();
  };
  return { dir, git, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

/** A repository with main and a "feature" branch that changes two files. */
export function featureRepo(): Repo {
  const r = makeRepo();
  r.write("src/a.ts", "export const a = 1;\n\nexport function f(x: number) {\n  return x;\n}\n");
  r.write("package-lock.json", '{ "lockfileVersion": 3 }\n');
  r.commit("Base");
  r.git("checkout", "-q", "-b", "feature");
  r.write("src/a.ts", "export const a = 2;\n\nexport function f(x: number) {\n  return x * 2;\n}\n");
  r.write("src/b.ts", "export const b = eval(process.argv[2]);\n");
  r.write("package-lock.json", '{ "lockfileVersion": 3, "x": 1 }\n');
  r.commit("Double f");
  return r;
}

/** The remarks a prompt asks the reviewer to judge, with their criterion. */
export const verdictsAsked = (prompt: string) =>
  (/^- `verdicts`: one entry per open remark listed above \((.+?)\):/m.exec(prompt)?.[1] ?? "")
    .split(", ")
    .filter(Boolean)
    .map((x) => {
      const [remark, criterion] = x.split(" → ");
      return { remark: Number(remark), criterion: criterion! };
    });

/** The evidence a prompt asks verify to run. */
export const runsAsked = (prompt: string) =>
  (/^- `runs`: one entry per evidence item \((.+?)\):/m.exec(prompt)?.[1] ?? "").split(", ").filter((x) => x && x !== "none");

/** Where a remark stands, as the prompt shows it: "fixed, to verify", "disputed, to judge", "new"… */
export const stateIn = (prompt: string, remark: number) => {
  const at = prompt.indexOf(`\n- ${remark} [`, prompt.indexOf("## Your open remarks"));
  return /\n  Where it stands: ([^:]+):/.exec(prompt.slice(at))?.[1] ?? "";
};

/** Where featureRepo's head multiplies f's argument, as a reviewer gives it. */
export const AT_FACTOR = { path: "src/a.ts", line_start: 4, line_end: 4, side: "head", role: "problem", note: "The factor." };

/** A location as an owner's response gives it: the lines of the head where the fix is. */
export const FIX_AT = { path: "src/a.ts", line_start: 1, line_end: 1, note: "The fix." };

/** A fake reviewer's verdict on a remark, by its number and its state as the prompt shows it. */
export type FakeVerdict = (remark: number, state: string) => "fixed" | "not_fixed" | "agree" | "disagree" | "holds" | "gone";

/** By default every fix holds, every dispute is agreed with, and every unanswered remark still holds. */
export const DEFAULT_VERDICT: FakeVerdict = (_, state) => (state === "fixed, to verify" ? "fixed" : state === "disputed, to judge" ? "agree" : "holds");

export function fakeResult(prompt: string, criteria: string[], verdict: FakeVerdict = DEFAULT_VERDICT, found = true) {
  const bugs = found && criteria.includes("bugs");
  const verdicts = verdictsAsked(prompt).map((x) => ({ ...x, verdict: verdict(x.remark, stateIn(prompt, x.remark)) }));
  // A remark the reviewer keeps open lowers its criterion, as a finding does: its summary says why. Verify's items are ✗ here: its summary says why too.
  const low = (c: string) => (c === "bugs" && bugs) || verdicts.some((v) => v.criterion === c && ["not_fixed", "disagree", "holds"].includes(v.verdict));
  return {
    summary: criteria.map((c) => ({ criterion: c, summary: low(c) || c === "verify" ? `Summary of ${c}.` : "" })),
    findings: bugs ? [{ criterion: "bugs", harm: "breaks", reach: "normal", title: "Wrong factor", detail: "Doubles.", fix: "Multiply by 3.", locations: [AT_FACTOR] }] : [],
    // Verify checks: each human proof is shown here, as every run passes and prints what it did; its other items are ✗. A reviewer scores.
    context: [...prompt.matchAll(/^  - ([a-z0-9-]+) → (.+)$/gm)].map(([, criterion, item]) =>
      criterion !== "verify"
        ? { item: item!, criterion: criterion!, score: 6, note: `Checked ${item.replace(":", " ")}.` }
        : item!.startsWith("proof:")
          ? { item: item!, criterion: criterion!, ok: true, note: "" }
          : { item: item!, criterion: criterion!, ok: false, note: `Checked ${item.replace(":", " ")}.` },
    ),
    verdicts: verdicts.map(({ remark, criterion, verdict: v }) => {
      const stillAt = (v === "not_fixed" || v === "holds") && criterion !== "verify" ? { locations: [AT_FACTOR] } : {};
      return { remark, criterion, verdict: v, note: `Judged the remark.`, ...stillAt };
    }),
    runs: runsAsked(prompt).map((evidence) => ({ evidence, result: "pass", output: `Ran ${evidence}.`, media: [], script: [] })),
    unconfirmed: [],
  } satisfies Record<keyof AgentResult, unknown>;
}

/** Briefs the passes of an evaluation still at work and hands in a fake result for each, as subagents would. */
export function review(evals: Evals, id: number, verdict?: FakeVerdict, found = true): { prompts: string[]; checkouts: string[] } {
  const ready = evals.brief(id, (a) => `lr submit ${id} ${a}`);
  const e = evals.get(id);
  const prompts = ready.map((r) => readFileSync(r.prompt, "utf8"));
  ready.forEach((r, i) => evals.submit(id, r.agent, JSON.stringify(fakeResult(prompts[i]!, e.agents.find((a) => a.id === r.agent)!.criteria, verdict, found))));
  return { prompts, checkouts: ready.map((r) => r.checkout) };
}

/** A verify item checked `ok` (✓) or not (✗), a ✗ with what fails. */
export const atCheck = <T extends { item: string; note: string }>(c: T, ok: boolean) =>
  ({ ...c, ok, note: ok ? "" : c.item.startsWith("proof:") ? "No screenshot shows it." : c.note || "It fails." });

/** The smallest valid manifest: the intent, one acceptance criterion, no invariant nor decision, and the evidence that proves the criterion. */
export const MANIFEST = {
  intent: { request: "Double f.", why: "Callers need twice the value." },
  acceptance_criteria: [{ id: "doubles", what: "f of 2 gives 4" }],
  invariants: [],
  decisions: [],
  evidence: [{ id: "doubles", proves: ["doubles"], how: "node -e f(2)", expect: "It prints 4", shows: "The command and what it prints" }],
};

/** A change with no file: no location reads from it. */
export const NO_CODE: CodeSource = { commit: (side) => (side === "head" ? "b" : "a").repeat(40), read: () => null, diff: [] };

/** The code of a repository's change from one commit to another, as lr reads a location's code. */
export const repoCode = (dir: string, baseSha: string, headSha: string, checkout?: string): CodeSource => new Evals(dir).code({ baseSha, headSha }, checkout);

/** The events that publish every pass that handed in, in the order of the evaluation's passes. */
export const passEvents = (e: Pick<Evaluation, "agents">): EvalEvent[] =>
  e.agents.filter((a) => a.status === "done").map((a, i) => ({ seq: i + 1, at: a.submittedAt ?? "", commit: a.headSha ?? "", type: "pass", agent: a.id }));
