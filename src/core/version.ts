import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

declare const __LR_VERSION__: string | undefined;

export function packageRoot(from = dirname(fileURLToPath(import.meta.url))): string | null {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    const file = join(dir, "package.json");
    if (existsSync(file)) {
      try {
        if (JSON.parse(readFileSync(file, "utf8")).name === "loopreview") return dir;
      } catch {}
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

function sourceVersion(): string {
  const root = packageRoot();
  try {
    return root ? String(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version) : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const VERSION: string = typeof __LR_VERSION__ === "string" ? __LR_VERSION__ : sourceVersion();
