import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * Tous les dossiers temporaires d'une exécution des tests (ceux des tests, et ceux que lr crée
 * lui-même : lr-notify-*, lr-pr-*…) vont dans un seul dossier, supprimé à la fin. Les processus
 * des tests sont lancés après cette mise en place et héritent des variables : os.tmpdir() les relit
 * à chaque appel.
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
