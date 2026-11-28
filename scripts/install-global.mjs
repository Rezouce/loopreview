#!/usr/bin/env node
// Installs the global `lr` from origin/main, as a copy rather than a link to a checkout.
//
// Run by the SessionStart hook in .claude/settings.json, so every new session in this repository
// finds the latest main installed. It is quick when nothing changed: the installed package holds
// a marker with the commit it was built from, and the script stops when that is origin/main.
// Otherwise it exports origin/main to a temporary folder, builds it, packs it, installs the
// package globally and reinstalls the skills. A lock keeps sessions that start together from
// installing at once. Nothing here ever fails the session: errors go to the log.
//
//   node scripts/install-global.mjs           install if the global lr is not origin/main
//   node scripts/install-global.mjs --force   install anyway

import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const force = process.argv.includes("--force");
const home = process.env.LR_HOME || join(homedir(), ".loopreview");
const lockDir = join(home, "global-install.lock");
const logFile = join(home, "global-install.log");
// Written into the installed package: what the global lr was built from.
const MARKER = ".installed-from";
// An install takes seconds to a minute; a lock older than this belongs to a session that died.
const STALE_LOCK_MS = 15 * 60 * 1000;

const log = (msg) => {
  try {
    appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`);
  } catch {
    // No log is no reason to fail.
  }
};
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
// npm is npm.cmd on Windows, which only starts through cmd.exe.
const npm = (args, cwd) => (process.platform === "win32" ? run("cmd.exe", ["/d", "/s", "/c", "npm", ...args], { cwd }) : run("npm", args, { cwd }));

/** The commit the global lr was installed from by this script, or null (absent, a link, another install). */
function installedFrom(pkg) {
  try {
    if (lstatSync(pkg).isSymbolicLink()) return null; // npm link, on macOS and Linux
    return readFileSync(join(pkg, MARKER), "utf8").trim(); // A junction (npm link on Windows) has none.
  } catch {
    return null;
  }
}

/** Takes the lock, or says another session holds it. A dead session's lock is taken over. */
function takeLock() {
  try {
    mkdirSync(lockDir);
    return true;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  try {
    if (Date.now() - statSync(lockDir).mtimeMs < STALE_LOCK_MS) return false;
    // A rename succeeds for one session only. If the lock it moved is fresh, another session
    // took the stale one over first: give that lock back.
    const aside = `${lockDir}.${process.pid}`;
    renameSync(lockDir, aside);
    if (Date.now() - statSync(aside).mtimeMs < STALE_LOCK_MS) {
      renameSync(aside, lockDir);
      return false;
    }
    rmSync(aside, { recursive: true, force: true });
    mkdirSync(lockDir);
    return true;
  } catch {
    return false; // Lost a race to another session: it installs.
  }
}

function main() {
  mkdirSync(home, { recursive: true });
  const repo = run("git", ["rev-parse", "--show-toplevel"]);
  try {
    run("git", ["fetch", "--quiet", "origin", "main"], { cwd: repo, timeout: 30_000 });
  } catch (e) {
    // Offline or GitHub down: install from the origin/main already known, if it moved.
    log(`fetch failed, using the known origin/main: ${e.message.split("\n")[0]}`);
  }
  const sha = run("git", ["rev-parse", "origin/main"], { cwd: repo });
  const pkg = join(npm(["root", "--global"]), "loopreview");
  if (!force && installedFrom(pkg) === sha) return;
  if (!takeLock()) return;

  let tmp = null;
  try {
    tmp = mkdtempSync(join(tmpdir(), "lr-install-"));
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
    writeFileSync(join(pkg, MARKER), `${sha}\n`);

    log(`installed ${sha}`);
    console.log(JSON.stringify({ systemMessage: `LoopReview: global lr updated to origin/main ${sha.slice(0, 7)}.` }));
  } catch (e) {
    log(`install of ${sha} failed: ${e.stderr || e.message}`);
    console.error(`LoopReview: installing the global lr from origin/main failed, see ${logFile}`);
  } finally {
    // The lock first: a temporary folder Windows keeps busy must not hold back the next sessions.
    rmSync(lockDir, { recursive: true, force: true });
    try {
      if (tmp) rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
    } catch (e) {
      log(`could not remove ${tmp}: ${e.message}`);
    }
  }
}

try {
  main();
} catch (e) {
  log(`failed: ${e.stderr || e.message}`);
}
