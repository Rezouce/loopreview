import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentResult } from "../src/core/model.ts";
import type { Evals } from "../src/core/evals.ts";
import type { CodeSource } from "../src/core/extracts.ts";
import { parseDiff } from "../src/core/diff.ts";
import * as g from "../src/core/git.ts";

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
    git("commit", "-q", "-m", msg);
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

/** The responses a prompt asks the reviewer to judge, with their criterion. */
export const verdictsAsked = (prompt: string) =>
  (/^- `verdicts`: one entry per open point listed above \((.+)\)\.$/m.exec(prompt)?.[1] ?? "")
    .split(", ")
    .filter(Boolean)
    .map((x) => {
      const [finding, criterion] = x.split(" → ");
      return { finding: finding!, criterion: criterion! };
    });

/** The evidence a prompt asks Acceptance to run. */
export const runsAsked = (prompt: string) =>
  (/^- `runs`: one entry per evidence item \((.+?)\):/m.exec(prompt)?.[1] ?? "").split(", ").filter((x) => x && x !== "none");

/** Whether the owner disputes this point, as the prompt shows the response. */
const disputed = (prompt: string, finding: string) => {
  const at = prompt.indexOf(`\n- ${finding} [`, prompt.indexOf("## Your open points"));
  return prompt.slice(at, prompt.indexOf("\n- ", at + 3)).includes("The owner disputes the problem");
};

/** Where featureRepo's head multiplies f's argument, as a reviewer gives it. */
export const AT_FACTOR = { path: "src/a.ts", line_start: 4, line_end: 4, side: "head", role: "problem", note: "The factor." };

/** A location as an owner's response gives it: the lines of the new head where the fix is. */
export const FIX_AT = { path: "src/a.ts", line_start: 1, line_end: 1, note: "The fix." };

/** A fake reviewer's verdict: every fix holds, every dispute is agreed with. */
export type FakeVerdict = (finding: string, disputed: boolean) => "fixed" | "not_fixed" | "agree" | "disagree";

export function fakeResult(prompt: string, criteria: string[], verdict: FakeVerdict = (_, d) => (d ? "agree" : "fixed")) {
  return {
    summary: criteria.map((c) => ({ criterion: c, score: c === "bugs" ? 2 : 10, summary: c === "bugs" ? `Summary of ${c}.` : "" })),
    findings: criteria.includes("bugs") ? [{ criterion: "bugs", score: 2, title: "Wrong factor", detail: "Doubles.", fix: "Multiply by 3.", locations: [AT_FACTOR] }] : [],
    context: [...prompt.matchAll(/^  - ([a-z0-9-]+) → (.+)$/gm)].map(([, criterion, item]) => ({ item: item!, criterion: criterion!, score: 6, note: `Checked ${item.replace(":", " ")}.` })),
    verdicts: verdictsAsked(prompt).map(({ finding, criterion }) => {
      const v = verdict(finding, disputed(prompt, finding));
      const stillAt = v === "not_fixed" && criterion !== "acceptance" ? { locations: [AT_FACTOR] } : {};
      return { finding, criterion, verdict: v, note: `Judged point ${finding.split(/[.:]/).pop()}.`, ...stillAt };
    }),
    runs: runsAsked(prompt).map((evidence) => ({ evidence, result: "pass", output: `Ran ${evidence}.`, media: [] })),
    unconfirmed: [],
  } satisfies Record<keyof AgentResult, unknown>;
}

/** Briefs the reviewers of an evaluation and hands in a fake result for each, as subagents would. */
export function review(evals: Evals, id: number, verdict?: FakeVerdict): { prompts: string[]; checkouts: string[] } {
  const ready = evals.brief(id, (a) => `lr submit ${id} ${a}`);
  const e = evals.get(id);
  const prompts = ready.map((r) => readFileSync(r.prompt, "utf8"));
  ready.forEach((r, i) => evals.submit(id, r.agent, JSON.stringify(fakeResult(prompts[i]!, e.agents.find((a) => a.id === r.agent)!.criteria, verdict))));
  return { prompts, checkouts: ready.map((r) => r.checkout) };
}

/** The smallest valid manifest: the intent, one acceptance criterion, no invariant nor decision, and the evidence that proves the criterion. */
export const MANIFEST = {
  intent: { request: "Double f.", why: "Callers need twice the value." },
  acceptance_criteria: [{ id: "doubles", what: "f of 2 gives 4" }],
  invariants: [],
  decisions: [],
  evidence: [{ id: "doubles", proves: ["doubles"], how: "node -e f(2)", expect: "It prints 4" }],
};

/** A change with no file: no location reads from it. */
export const NO_CODE: CodeSource = { commit: (side) => (side === "head" ? "b" : "a").repeat(40), read: () => null, diff: [] };

/** The code of a repository's change from one commit to another, as lr reads a location's code. */
export function repoCode(dir: string, baseSha: string, headSha: string, checkout?: string): CodeSource {
  const sha = (side: "base" | "head") => (side === "base" ? baseSha : headSha);
  return {
    commit: sha,
    checkout,
    diff: parseDiff(g.diff(dir, baseSha, headSha)),
    read: (path, side) => (g.trackedPaths(dir, sha(side)).has(path) ? g.fileAt(dir, sha(side), path) : null),
  };
}
