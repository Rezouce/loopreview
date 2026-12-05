import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentResult } from "../src/core/model.ts";
import type { Evals } from "../src/core/evals.ts";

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
  (/^- `verdicts`: one entry per response listed above for your criteria \((.+)\)\.$/m.exec(prompt)?.[1] ?? "")
    .split(", ")
    .filter(Boolean)
    .map((x) => {
      const [finding, criterion] = x.split(" → ");
      return { finding: finding!, criterion: criterion! };
    });

/** The verifications a prompt asks Acceptance to run. */
export const runsAsked = (prompt: string) =>
  (/^- `runs`: one entry per verification \((.+?)\):/m.exec(prompt)?.[1] ?? "").split(", ").filter((x) => x && x !== "none");

/** Whether the owner disputes this point, as the prompt shows the response. */
const disputed = (prompt: string, finding: string) => {
  const at = prompt.indexOf(`\n- ${finding} [`, prompt.indexOf("## The owner's responses"));
  return prompt.slice(at, prompt.indexOf("\n- ", at + 3)).includes("The owner disputes the problem");
};

/** A fake reviewer's answer: a score per part and criterion, from the part ids found in its prompt. */

/** A fake reviewer's verdict: every fix holds, every dispute is agreed with. */
export type FakeVerdict = (finding: string, disputed: boolean) => "fixed" | "not_fixed" | "agree" | "disagree";

export function fakeResult(
  prompt: string,
  criteria: string[],
  score: (part: string, criterion: string) => number = (part, criterion) => (part === "P1" && criterion === "bugs" ? 3 : 10),
  verdict: FakeVerdict = (_, d) => (d ? "agree" : "fixed"),
) {
  const parts = [...new Set([...prompt.matchAll(/^### (P\d+) ·/gm)].map((m) => m[1]!))];
  return {
    summary: criteria.map((c) => ({ criterion: c, score: Math.min(10, ...parts.map((p) => score(p, c))), summary: `Summary of ${c}.` })),
    parts: parts.map((p) => ({ part: p, scores: criteria.map((c) => ({ criterion: c, score: score(p, c), note: score(p, c) < 10 ? `Note on part ${p.slice(1)}.` : "" })) })),
    findings: criteria.includes("bugs") ? [{ part: "P1", criterion: "bugs", score: 2, line_start: 4, line_end: 4, title: "Wrong factor", detail: "Doubles.", fix: "Multiply by 3." }] : [],
    context: [...prompt.matchAll(/^  - ([a-z0-9-]+) → (.+)$/gm)].map(([, criterion, item]) => ({ item: item!, criterion: criterion!, score: 6, note: `Checked ${item.replace(":", " ")}.` })),
    verdicts: verdictsAsked(prompt).map(({ finding, criterion }) => ({ finding, criterion, verdict: verdict(finding, disputed(prompt, finding)), note: `Judged point ${finding.split(/[.:]/).pop()}.` })),
    runs: runsAsked(prompt).map((verification) => ({ verification, result: "pass", output: `Ran ${verification}.`, media: [] })),
    requirements: [...prompt.matchAll(/^  - acceptance → verification:(.+)$/gm)].map(([, verification]) => ({ asks: `It does what ${verification} shows`, verification, shown: true, note: "" })),
    unconfirmed: [],
  } satisfies Record<keyof AgentResult, unknown>;
}

/** Briefs the reviewers of an evaluation and hands in a fake result for each, as subagents would. */
export function review(evals: Evals, id: number, score?: (part: string, criterion: string) => number, verdict?: FakeVerdict): { prompts: string[]; checkouts: string[] } {
  const ready = evals.brief(id, (a) => `lr submit ${id} ${a}`);
  const e = evals.get(id);
  const prompts = ready.map((r) => readFileSync(r.prompt, "utf8"));
  ready.forEach((r, i) => evals.submit(id, r.agent, JSON.stringify(fakeResult(prompts[i]!, e.agents.find((a) => a.id === r.agent)!.criteria, score, verdict))));
  return { prompts, checkouts: ready.map((r) => r.checkout) };
}

/** The smallest valid manifest: the request, no deviation, and one verification. */
export const MANIFEST = {
  request: { text: "Double f." },
  deviations: [],
  verifications: [{ id: "doubles", shows: "f of 2 gives 4", how: "node -e f(2)", expect: "It prints 4" }],
};
