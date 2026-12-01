import { spawn } from "node:child_process";
import { fileLink } from "../core/page.ts";
import { main } from "./main.ts";

function openInBrowser(path: string) {
  const url = fileLink(path);
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args as string[], { stdio: "ignore", detached: true, windowsHide: true }).unref();
  } catch {}
}

process.exitCode = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  open: openInBrowser,
  // The reviewers hand in their result with this same lr, whatever is on their PATH.
  self: `node "${process.argv[1]!.replace(/\\/g, "/")}"`,
});
