#!/usr/bin/env node
// Installs the global `lr` from origin/main, as a copy rather than a link to a checkout.
//
// Run by the SessionStart hook in .claude/settings.json, so every new session in this repository
// finds the latest main installed. It is quick when nothing changed: it compares the origin/main
// commit with the one it installed last (the stamp) and stops there. Otherwise it exports
// origin/main to a temporary folder, builds it, packs it, installs the package globally and
// reinstalls the skills. A lock keeps sessions that start together from installing at once.
//
//   node scripts/install-global.mjs           install if origin/main moved
//   node scripts/install-global.mjs --force   install even if the stamp matches

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const force = process.argv.includes("--force");
const home = process.env.LR_HOME || join(homedir(), ".loopreview");
const stampFile = join(home, "global-install.json");
const lockDir = join(home, "global-install.lock");
const logFile = join(home, "global-install.log");
// An install takes seconds to a minute; a lock older than this belongs to a session that died.
const STALE_LOCK_MS = 15 * 60 * 1000;

mkdirSync(home, { recursive: true });

const log = (msg) => appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`);
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
// npm is npm.cmd on Windows, which only starts through cmd.exe.
const npm = (args, cwd) => (process.platform === "win32" ? run("cmd.exe", ["/d", "/s", "/c", "npm", ...args], { cwd }) : run("npm", args, { cwd }));

const repo = run("git", ["rev-parse", "--show-toplevel"]);
try {
  run("git", ["fetch", "--quiet", "origin", "main"], { cwd: repo, timeout: 30_000 });
} catch (e) {
  // Offline or GitHub down: install from the origin/main already known, if it moved.
  log(`fetch failed, using the known origin/main: ${e.message.split("\n")[0]}`);
}
const sha = run("git", ["rev-parse", "origin/main"], { cwd: repo });

const installed = (() => {
  try {
    return JSON.parse(readFileSync(stampFile, "utf8")).sha;
  } catch {
    return null;
  }
})();
if (installed === sha && !force) process.exit(0);

try {
  mkdirSync(lockDir);
} catch {
  if (Date.now() - statSync(lockDir).mtimeMs < STALE_LOCK_MS) process.exit(0); // Another session is installing.
  rmSync(lockDir, { recursive: true, force: true });
  mkdirSync(lockDir);
}

const tmp = mkdtempSync(join(tmpdir(), "lr-install-"));
try {
  const src = join(tmp, "src");
  // Export origin/main through a throwaway index, so the repository's own index is untouched.
  const env = { ...process.env, GIT_INDEX_FILE: join(tmp, "index") };
  run("git", ["read-tree", sha], { cwd: repo, env });
  run("git", ["checkout-index", "--all", `--prefix=${src}/`], { cwd: repo, env });

  npm(["ci", "--no-audit", "--no-fund"], src);
  run(process.execPath, ["build.mjs"], { cwd: src });
  const tgz = npm(["pack", "--silent", "--pack-destination", tmp], src).split("\n").pop();
  npm(["install", "--global", "--no-audit", "--no-fund", join(tmp, tgz)], src);
  run(process.execPath, [join(src, "dist", "lr.js"), "install-skills", "--global"]);

  writeFileSync(stampFile, JSON.stringify({ sha, at: new Date().toISOString() }, null, 2) + "\n");
  log(`installed ${sha}`);
  console.log(JSON.stringify({ systemMessage: `LoopReview: global lr updated to origin/main ${sha.slice(0, 7)}.` }));
} catch (e) {
  log(`install of ${sha} failed: ${e.stderr || e.message}`);
  console.error(`LoopReview: installing the global lr from origin/main failed, see ${logFile}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
  rmSync(lockDir, { recursive: true, force: true });
}
