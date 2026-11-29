import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { occupant, stopServer } from "../server/claim.ts";
import { createServer, listen } from "../server/server.ts";
import { VERSION } from "../core/version.ts";
import { main } from "./main.ts";

// Every main commit carries the same package version, so the build is told apart by the code itself.
const BUILD = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex").slice(0, 12);

function webDir(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const d of [join(here, "web"), join(here, "..", "..", "dist", "web")]) if (existsSync(join(d, "index.html"))) return d;
  return null;
}

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {}
}

const code = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  stdin: () => readFileSync(0, "utf8"),
  serve: async ({ projects, me, port, open, project, updates }) => {
    const link = (p: number) => `http://127.0.0.1:${p}/${project ? `#/p/${project}` : ""}`;
    if (port !== 0) {
      const found = await occupant(port);
      if (found.kind === "loopreview" && found.info.build === BUILD) {
        process.stdout.write(`LoopReview already running: ${link(port)}  (pid ${found.info.pid})\n`);
        if (open) openBrowser(link(port));
        return;
      }
      if (found.kind === "loopreview") {
        process.stdout.write(`Stopping the lr serve of another build on port ${port} (version ${found.info.version}, pid ${found.info.pid}).\n`);
        if (!(await stopServer(port))) throw new Error(`The lr serve on port ${port} (pid ${found.info.pid}) did not stop. End that process, then run lr serve again.`);
      }
      if (found.kind === "legacy")
        throw new Error(
          `Port ${port} is held by an lr serve too old to be replaced automatically. Stop it (Ctrl+C in its terminal, or end its node process), then run lr serve again.`,
        );
    }
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => (stop = resolve));
    const local = createServer({ projects, me, webDir: webDir(), updates, identity: { version: VERSION, build: BUILD }, onStop: () => stop() });
    const actual = await listen(local.server, port);
    const n = projects.list().length;
    process.stdout.write(`LoopReview: ${link(actual)}  (${n} project${n === 1 ? "" : "s"}, Ctrl+C to stop)\n`);
    if (open) openBrowser(link(actual));
    void updates?.start();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    await stopped;
    await local.close();
  },
});
process.exitCode = code;
