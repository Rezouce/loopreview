// What the tests of evals.test.ts and the files split from it share: their state, their cleanup and their helpers.
import { afterEach } from "vitest";
import { Evals, type NewEvaluation } from "../src/core/evals.ts";
import { main } from "../src/cli/main.ts";
import { FIX_AT, MANIFEST, review, type FakeVerdict, type Repo } from "./helpers.ts";

export let repo: Repo;
afterEach(() => repo?.cleanup());

export const agents = [
  { runner: "claude" as const, criteria: ["bugs" as const] },
  { runner: "codex" as const, model: " o3 ", criteria: ["security" as const, "quality" as const] },
];

export const analyze = (evals: Evals, over: Partial<NewEvaluation> = {}) => evals.analyze({ base: "main", head: "feature", createdBy: "me", manifest: MANIFEST, ...over }).evaluation;

/** Runs lr in the test repository, and gives its exit code and what it printed. */
export async function lr(...args: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await main(args, { cwd: repo.dir, env: {}, out: (s) => (out += s), err: (s) => (out += s), assets: { js: "", css: "" } });
  return { code, out };
}

/** Runs one pass of a reviewer on these criteria, at the branch's head, and gives its prompt. */
export function pass(evals: Evals, id: number, criteria: string[], verdict?: FakeVerdict, found = true): string {
  evals.setAgents(id, [{ runner: "claude", criteria }]);
  return review(evals, id, verdict, found).prompts[0]!;
}

export const fix = (remark: number | number[]) => ({ remark, status: "fixed", text: "Fixed in the head.", locations: [FIX_AT] });
export const dispute = (remark: number) => ({ remark, status: "disputed", text: "The factor is right." });
export const stateOf = (evals: Evals, id: number) => evals.remarks(evals.get(id)).map((r) => [r.number, r.state]);

/** Sets repo for the test: the test files read it, and cannot assign an import. */
export function setRepo(value: typeof repo): void {
  repo = value;
}
