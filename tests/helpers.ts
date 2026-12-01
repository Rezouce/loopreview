import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentResult } from "../src/core/model.ts";
import type { Launch, LaunchSpec } from "../src/core/runner.ts";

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

/** A fake agent: answers with a score per part and criterion, from the part ids found in the prompt. */
export function fakeLaunch(score = (part: string, criterion: string) => (part === "P1" && criterion === "bugs" ? 3 : 10)): Launch & { calls: LaunchSpec[] } {
  const calls: LaunchSpec[] = [];
  const launch = async (spec: LaunchSpec) => {
    calls.push(spec);
    const parts = [...new Set([...spec.prompt.matchAll(/^### (P\d+) ·/gm)].map((m) => m[1]!))];
    const criteria = (spec.schema as any).properties.summary.items.properties.criterion.enum as string[];
    const result: any = {
      summary: criteria.map((c) => ({ criterion: c, score: Math.min(...parts.map((p) => score(p, c))), summary: `Summary of ${c}.` })),
      parts: parts.map((p) => ({ part: p, scores: criteria.map((c) => ({ criterion: c, score: score(p, c), note: score(p, c) < 10 ? `Note on ${p}.` : "" })) })),
      findings: criteria.includes("bugs") ? [{ part: "P1", criterion: "bugs", score: 2, line_start: 4, line_end: 4, title: "Wrong factor", detail: "Doubles." }] : [],
      context: [...new Set([...spec.prompt.matchAll(/^- ((?:decision|risk|proof|check|diagram|note|file):[\w.-]+)/gm)].map((m) => m[1]!))].map((item) => ({ item, criterion: criteria[0]!, score: 6, note: `Checked ${item}.` })),
    } satisfies Record<keyof AgentResult, unknown>;
    return { output: result, costUsd: 0.01 };
  };
  return Object.assign(launch, { calls });
}

/** The smallest valid manifest: one proof that the change works. */
export const MANIFEST = { task: "Double f.", proofs: [{ id: "doubles", kind: "command", title: "f(2) is 4", command: "node -e f(2)", output: "4" }] };
