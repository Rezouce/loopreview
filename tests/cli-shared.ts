// What the tests of cli.test.ts and the files split from it share: their state, their cleanup and their helpers.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { main } from "../src/cli/main.ts";
import { featureRepo, type Repo } from "./helpers.ts";

/** A stand-in for the built UI, inlined in the pages the tests write. */
export const ASSETS = { js: "/*app*/", css: "" };

export let repo: Repo;
export let home: string;
afterEach(() => {
  repo?.cleanup();
  rmSync(home, { recursive: true, force: true });
});

export async function lr(...argv: string[]) {
  let out = "";
  let err = "";
  const opened: string[] = [];
  const code = await main(argv, { cwd: repo.dir, env: {}, home, out: (s) => (out += s), err: (s) => (err += s), assets: ASSETS, open: (p) => opened.push(p) });
  return { code, out, err, opened };
}

export const setUp = () => {
  repo = featureRepo();
  home = mkdtempSync(join(tmpdir(), "lr-home-"));
};
