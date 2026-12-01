import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PORT } from "../core/projects.ts";
import { occupant, stopServer } from "../server/claim.ts";
import { createServer, listen } from "../server/server.ts";
import { VERSION } from "../core/version.ts";
import { main } from "./main.ts";

const SELF = fileURLToPath(import.meta.url);
// Every main commit carries the same package version, so the build is told apart by the code itself.
const BUILD = createHash("sha256").update(readFileSync(SELF)).digest("hex").slice(0, 12);
/** How many ports after the default one lr tries when another program holds it. */
const PORT_TRIES = 10;

function webDir(): string | null {
  const here = dirname(SELF);
  for (const d of [join(here, "web"), join(here, "..", "..", "dist", "web")]) if (existsSync(join(d, "index.html"))) return d;
  return null;
}

function openBrowser(url: string) {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {}
}

type Claim = { port: number; running: boolean };

/**
 * The port an lr serve of this build should use, from the requested one: the port itself when it is
 * free or already runs this build, after stopping an lr serve of another build there; the next free
 * port when another program holds it.
 */
async function claimPort(port: number, say: (s: string) => void): Promise<Claim> {
  for (let p = port; p < port + PORT_TRIES; p++) {
    const found = await occupant(p);
    if (found.kind === "free") return { port: p, running: false };
    if (found.kind === "loopreview" && found.info.build === BUILD) return { port: p, running: true };
    if (found.kind === "loopreview") {
      say(`Stopping the lr serve of another build on port ${p} (version ${found.info.version}, pid ${found.info.pid}).\n`);
      if (!(await stopServer(p))) throw new Error(`The lr serve on port ${p} (pid ${found.info.pid}) did not stop. End that process, then try again.`);
      return { port: p, running: false };
    }
    if (found.kind === "legacy") throw new Error(`Port ${p} is held by an older lr serve. Stop it (Ctrl+C in its terminal), then try again.`);
    say(`Port ${p} is used by another program: trying ${p + 1}.\n`);
  }
  throw new Error(`Ports ${port} to ${port + PORT_TRIES - 1} are all used by other programs: pass --port.`);
}

const code = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  serve: async ({ projects, port, open, project }) => {
    const link = (p: number) => `http://127.0.0.1:${p}/${project ? `#/p/${project}` : ""}`;
    const claim = port === 0 ? { port: 0, running: false } : await claimPort(port, (s) => process.stdout.write(s));
    if (claim.running) {
      process.stdout.write(`LoopReview already running: ${link(claim.port)}\n`);
      if (open) openBrowser(link(claim.port));
      return;
    }
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const local = createServer({ projects, webDir: webDir(), identity: { version: VERSION, build: BUILD }, onStop: () => stop() });
    const actual = await listen(local.server, claim.port);
    process.stdout.write(`LoopReview: ${link(actual)}  (Ctrl+C to stop)\n`);
    if (open) openBrowser(link(actual));
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await stopped;
    await local.close();
  },
  ensureServer: async () => {
    const claim = await claimPort(DEFAULT_PORT, (s) => process.stderr.write(s));
    if (claim.running) return claim.port;
    // An lr serve of its own, in the background, that outlives this command.
    spawn(process.execPath, [SELF, "serve", "--no-open", "--port", String(claim.port)], { cwd: process.cwd(), stdio: "ignore", detached: true, windowsHide: true }).unref();
    const until = Date.now() + 10_000;
    while (Date.now() < until) {
      const found = await occupant(claim.port);
      if (found.kind === "loopreview" && found.info.build === BUILD) return claim.port;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`lr serve did not start on port ${claim.port}: run lr serve yourself.`);
  },
});
process.exitCode = code;
