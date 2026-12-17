// What the tests of review.test.ts and the files split from it share: their state, their cleanup and their helpers.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect } from "vitest";
import { main } from "../src/cli/main.ts";
import { featureRepo, type Repo, fakeResult } from "./helpers.ts";

export const ASSETS = { js: "/*app*/", css: "" };

export let repo: Repo;
export let home: string;
export let scratch: string;
afterEach(() => {
  repo?.cleanup();
  for (const dir of [home, scratch]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

export const setUp = () => {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
  scratch = mkdtempSync(join(tmpdir(), "lr-scratch-"));
};

/** The pull requests lr review asked gh about: gh is not called in tests, all are in acme/api and go into main. */
export let basesAsked: string[] = [];

export async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const pullRequest = (_root: string, pr: string) => {
    basesAsked.push(pr);
    return { base: "main", url: `https://github.com/acme/api/pull/${/\d+$/.exec(pr)![0]}` };
  };
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, pullRequest });
  return { code, out, err };
}

export const promptOf = (out: string) => readFileSync(/Read (.+?) and do what it says\./.exec(out)![1]!, "utf8");

/** Hands in a result with lr submit, as the reviewer does from its checkout. */
export async function submit(id: number, agent: string, result: unknown) {
  const file = join(scratch, `${agent}.json`);
  writeFileSync(file, JSON.stringify(result));
  const r = await lr("submit", String(id), agent, file, "--other-branch");
  expect(r.err).toBe("");
  return r;
}

/** A security reviewer that finds the `eval` of the input. */
export const securityResult = (prompt: string) => ({
  ...fakeResult(prompt, ["security"]),
  summary: [{ criterion: "security", summary: "Any input runs as code." }],
  findings: [
    {
      criterion: "security",
      harm: "breaks",
      reach: "normal",
      title: "The input runs as code",
      label: "bug", when: "A user runs it.", result: "Whatever the user passes is evaluated.", observation: "", cost: "", proof: "The input reaches `eval` unchanged.",
      fix: "Parse the number instead.",
      locations: [{ path: "src/b.ts", line_start: 1, line_end: 1, side: "head", role: "problem", note: "The evaluation of the input." }],
    },
  ],
});

/** A bare remote at …/acme/api.git with main, and the feature branch as pull request 7. */
export function withRemote(): void {
  const remote = join(scratch, "acme", "api.git");
  mkdirSync(remote, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", remote]);
  repo.git("remote", "add", "origin", remote);
  repo.git("push", "-q", "origin", "main", "feature:refs/pull/7/head");
}

/** Sets basesAsked for the test: the test files read it, and cannot assign an import. */
export function setBasesAsked(value: typeof basesAsked): void {
  basesAsked = value;
}
