import { spawn, spawnSync } from "node:child_process";
import { fileLink } from "../core/page.ts";
import { main } from "./main.ts";

function openInBrowser(path: string) {
  const url = fileLink(path);
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {}
}

/** A pull request's link and the branch it goes into, as gh reads them (lr review --pr). */
function pullRequest(root: string, pr: string): { base: string; url: string } {
  const r = spawnSync("gh", ["pr", "view", pr, "--json", "baseRefName,url"], { cwd: root, encoding: "utf8", windowsHide: true });
  let read: { baseRefName?: unknown; url?: unknown } = {};
  try {
    if (r.status === 0) read = JSON.parse(r.stdout);
  } catch {}
  if (typeof read.baseRefName !== "string" || !read.baseRefName || typeof read.url !== "string")
    throw new Error(`gh could not tell which branch pull request ${pr} goes into${r.error ? " (is gh installed?)" : `: ${(r.stderr ?? "").trim()}`}. Pass --base.`);
  return { base: read.baseRefName, url: read.url };
}

// Quote the installed path for PowerShell on Windows and POSIX shells elsewhere.
const script = process.argv[1]!.replace(/\\/g, "/");
const quotedScript = process.platform === "win32" ? `'${script.replace(/'/g, "''")}'` : `'${script.replace(/'/g, "'\\''")}'`;

process.exitCode = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  open: openInBrowser,
  pullRequest,
  // The reviewers hand in their result with this same lr, whatever is on their PATH.
  self: `node ${quotedScript}`,
});
