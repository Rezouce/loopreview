import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";
import { main, type Io } from "../src/cli/main.ts";

export interface Repo {
  dir: string;
  git: (...args: string[]) => string;
  write: (path: string, content: string) => void;
  commit: (msg: string) => string;
  cleanup: () => void;
}

/** Temporary git repository: main with a file, then a feat branch. */
export function makeRepo(): Repo {
  const dir = mkdtempSync(join(tmpdir(), "lr-test-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "", GIT_COMMITTER_DATE: "" } });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Human Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "core.autocrlf", "false");
  const write = (path: string, content: string) => {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  };
  const commit = (msg: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", msg);
    return git("rev-parse", "HEAD").trim();
  };
  return { dir, git, write, commit, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Isolated configuration: the tests never touch ~/.loopreview. Deleted at the end of the file. */
export const CONFIG_DIR = mkdtempSync(join(tmpdir(), "lr-config-"));
afterAll(() => rmSync(CONFIG_DIR, { recursive: true, force: true }));

export const lines = (n: number, prefix = "line") => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join("\n") + "\n";

/** Runs the CLI in memory and returns the exit code, output and errors. */
export async function lr(dir: string, ...argv: string[]) {
  return lrWith({}, dir, ...argv);
}

/** Notification delay in the tests: never the real 10 s. */
export const TEST_DELIVERY = { waitMs: 1500 };

/** Like lr, with environment variables, a home folder (~) or test notification delays. */
export async function lrWith(opts: { env?: Record<string, string>; home?: string; waitMs?: number }, dir: string, ...argv: string[]) {
  let out = "";
  let err = "";
  const io: Io = {
    cwd: dir,
    env: { LR_HOME: CONFIG_DIR, ...opts.env },
    home: opts.home,
    delivery: opts.waitMs === undefined ? TEST_DELIVERY : { waitMs: opts.waitMs },
    out: (s) => (out += s),
    err: (s) => (err += s),
    stdin: () => "",
  };
  const code = await main(argv, io);
  return { code, out, err, json: () => JSON.parse(out) };
}
