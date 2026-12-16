// What the tests of split.test.ts and the files split from it share: their state, their cleanup and their helpers.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { main } from "../src/cli/main.ts";
import { type Change } from "../src/core/split.ts";
import { makeRepo, type Repo } from "./helpers.ts";

export let repo: Repo;
export let home: string;
afterEach(() => {
  repo?.cleanup();
  rmSync(home, { recursive: true, force: true });
});

export async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: { js: "", css: "" } });
  return { code, out, err };
}

export const numberedLines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

export function branchWithEveryKindOfChange(): Repo {
  const r = makeRepo();
  r.write("src/shared.ts", numberedLines(40));
  r.write("old.txt", "going away\n");
  writeFileSync(join(r.dir, "latin.txt"), Buffer.from("caf\xe9\n", "latin1"));
  r.write("tail.txt", "no end");
  r.write("schema.sql", "select 1;\n-- a comment to drop\nselect 2;\n");
  r.commit("Base");
  r.git("checkout", "-q", "-b", "feature");
  const shared = numberedLines(40).split("\n");
  shared[2] = "parser change";
  shared[35] = "ui change";
  r.write("src/shared.ts", shared.join("\n"));
  r.write("src/parser.ts", "export const parse = 1;\n");
  rmSync(join(r.dir, "old.txt"));
  writeFileSync(join(r.dir, "logo.bin"), Buffer.from([0, 1, 2, 255, 0, 3]));
  writeFileSync(join(r.dir, "latin.txt"), Buffer.from("caf\xe9 cr\xe8me\n", "latin1"));
  r.write("tail.txt", "still no end");
  r.write("schema.sql", "select 1;\nselect 2;\n");
  r.commit("Parser and UI");
  return r;
}

export const setUp = () => {
  repo = branchWithEveryKindOfChange();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
};

export const writePlan = (head: string, chunks: unknown[]) => {
  const file = join(home, "plan.json");
  writeFileSync(file, JSON.stringify({ head, chunks }));
  return file;
};

export async function changes(): Promise<{ changes: Change[]; headSha: string; byFile: (file: string) => string[] }> {
  const listed = JSON.parse((await lr("split", "--base", "main", "--json")).out) as { changes: Change[]; headSha: string };
  return { ...listed, byFile: (file) => listed.changes.filter((c) => c.file === file).map((c) => c.id) };
}

export const MANIFEST = {
  intent: { request: "Parse dates, then show them.", why: "Users need both." },
  acceptance_criteria: [{ id: "parses", what: "The parser parses" }],
  invariants: [],
  assumptions: [],
  decisions: [{ id: "d1", what: "The parser comes first, the UI after it.", why: "The UI reads its output." }],
  evidence: [{ id: "t", proves: ["parses"], how: "npm test", expect: "It passes", shows: "The test report" }],
};

export const treeOf = (ref: string) => repo.git("rev-parse", `${ref}^{tree}`).trim();

/** Sets repo for the test: the test files read it, and cannot assign an import. */
export function setRepo(value: typeof repo): void {
  repo = value;
}

/** Sets home for the test: the test files read it, and cannot assign an import. */
export function setHome(value: typeof home): void {
  home = value;
}
