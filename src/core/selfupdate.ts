import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { PACKAGE, parseVersion } from "./update.ts";

type Env = Record<string, string | undefined>;

export interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: NodeJS.ErrnoException;
}

/** Lance une commande et attend sa fin (les tests la remplacent : aucune commande réelle). */
export type Exec = (cmd: string, args: string[], opts: { env: Env; shell?: boolean }) => ExecResult;

export const runCommand: Exec = (cmd, args, opts) => {
  const res = spawnSync(cmd, args, { env: opts.env, shell: opts.shell, encoding: "utf8", windowsHide: true });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "", error: res.error as NodeJS.ErrnoException | undefined };
};

/** Arguments fixes de npm : aucun texte venu de l'utilisateur ne passe par le shell. */
const SAFE_ARG = /^[\w@./=-]+$/;

/**
 * npm du PATH. Sous Windows, c'est `npm.cmd`, qui ne se lance que par le shell : la ligne est écrite
 * en entier (Node ne cite pas les arguments passés avec `shell`, et le déconseille), d'où la liste
 * fermée de caractères permis (des constantes, en pratique).
 */
export function npm(exec: Exec, args: string[], env: Env): ExecResult {
  for (const a of args) if (!SAFE_ARG.test(a)) throw new Error(`Argument npm refusé : ${a}`);
  if (process.platform === "win32") return exec(["npm.cmd", ...args].join(" "), [], { env, shell: true });
  return exec("npm", args, { env });
}

export type InstallMode =
  | { kind: "global"; root: string; npmRoot: string }
  | { kind: "dev"; root: string }
  | { kind: "local"; root: string; npmRoot: string };

const real = (p: string) => {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
};
const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/**
 * Mode d'installation de la copie de lr qui tourne (`root` : le dossier de son package.json).
 * - dev : un clone (dossier git), ou une copie hors de tout node_modules (`npm link` pointe vers le
 *   clone : Node lance le fichier réel, pas le lien) ;
 * - global : le dossier loopreview du `npm root -g` ;
 * - local : un node_modules d'un projet ou du cache de npx, que `npm install -g` ne mettrait pas à jour.
 */
export function installMode(root: string, exec: Exec, env: Env): InstallMode {
  const dir = real(root);
  if (existsSync(join(dir, ".git"))) return { kind: "dev", root: dir };
  if (!dir.split(sep).some((part) => part.toLowerCase() === "node_modules")) return { kind: "dev", root: dir };
  const res = npm(exec, ["root", "-g"], env);
  if (res.error?.code === "ENOENT") throw new Error("npm est introuvable dans le PATH : installez Node.js (avec npm), puis réessayez.");
  if (res.error) throw new Error(`Impossible de lancer npm : ${res.error.message}`);
  if (res.status !== 0) throw new Error(`npm root -g a échoué : ${res.stderr.trim() || `code ${res.status}`}`);
  const npmRoot = res.stdout.trim().split(/\r?\n/).pop()!.trim();
  if (npmRoot && same(real(join(npmRoot, PACKAGE)), dir)) return { kind: "global", root: dir, npmRoot };
  return { kind: "local", root: dir, npmRoot };
}

/** Message d'échec d'un appel à npm. */
export function npmFailure(res: ExecResult): string {
  if (res.error?.code === "ENOENT") return "npm est introuvable dans le PATH";
  if (res.error) return res.error.message;
  return res.stderr.trim() || res.stdout.trim() || `code ${res.status}`;
}

/**
 * Dernière version vue par npm lui-même (`npm view loopreview@latest version`) : même registre,
 * même proxy et même authentification (.npmrc) que l'installation qui suit.
 */
export function npmLatest(exec: Exec, env: Env): string {
  const res = npm(exec, ["view", `${PACKAGE}@latest`, "version"], env);
  if (res.error || res.status !== 0) throw new Error(`npm view ${PACKAGE}@latest version a échoué : ${npmFailure(res)}`);
  const version = res.stdout.trim().split(/\r?\n/).pop()?.trim().replace(/^['"]|['"]$/g, "") ?? "";
  if (!parseVersion(version)) throw new Error(`npm view ${PACKAGE}@latest version : réponse inattendue (${res.stdout.trim() || "vide"})`);
  return version;
}

/** Le binaire installé par npm, à lancer après la mise à jour (pas le code déjà en mémoire). */
export function installedBin(npmRoot: string): string {
  return join(npmRoot, PACKAGE, "dist", "lr.js");
}
