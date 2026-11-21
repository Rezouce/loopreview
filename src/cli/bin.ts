import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, listen } from "../server/server.ts";
import { main } from "./main.ts";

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
    const local = createServer({ projects, me, webDir: webDir(), updates });
    const actual = await listen(local.server, port);
    const url = `http://127.0.0.1:${actual}/${project ? `#/p/${project}` : ""}`;
    const n = projects.list().length;
    process.stdout.write(`LoopReview : ${url}  (${n} projet${n > 1 ? "s" : ""}, Ctrl+C pour arrêter)\n`);
    if (open) openBrowser(url);
    // Après l'adresse : l'annonce d'une nouvelle version vient en dessous.
    void updates?.start();
    await new Promise<void>((resolve) => {
      const stop = () => local.close().then(resolve);
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  },
});
process.exitCode = code;
