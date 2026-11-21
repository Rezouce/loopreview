import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * All the temporary folders of a test run (the tests' own, and those lr creates
 * itself: lr-notify-*, lr-pr-*…) go into a single folder, deleted at the end. The test
 * processes start after this setup and inherit the variables: os.tmpdir() reads them again
 * on every call.
 */
const VARS = ["TMPDIR", "TMP", "TEMP"] as const;

export default function setup() {
  const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
  const root = mkdtempSync(join(tmpdir(), "lr-tests-"));
  for (const v of VARS) process.env[v] = root;
  return () => {
    for (const v of VARS) {
      if (saved[v] === undefined) delete process.env[v];
      else process.env[v] = saved[v];
    }
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
}
