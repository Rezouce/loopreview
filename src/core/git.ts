import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import type { CommitInfo } from "./model.ts";

export class GitError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

function run(cwd: string, args: string[], input?: string | Buffer, env?: Record<string, string>): Buffer {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
    cwd,
    input,
    env: env ? { ...ENV, ...env } : ENV,
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
  });
  if (r.error) throw new GitError(`Impossible de lancer git : ${r.error.message}`, null, "");
  if (r.status !== 0) {
    const stderr = r.stderr.toString("utf8").trim();
    throw new GitError(`git ${args.join(" ")} : ${stderr || `code ${r.status}`}`, r.status, stderr);
  }
  return r.stdout;
}

export function git(cwd: string, args: string[], input?: string | Buffer, env?: Record<string, string>): string {
  return run(cwd, args, input, env).toString("utf8");
}

/** Sortie brute (contenu binaire d'un blob, par exemple). */
export function gitBuffer(cwd: string, args: string[], input?: string | Buffer): Buffer {
  return run(cwd, args, input);
}

function tryGit(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch (e) {
    if (e instanceof GitError && e.status !== null) return null;
    throw e;
  }
}

export function repoRoot(cwd: string): string {
  const out = tryGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (out === null) throw new GitError("Ce dossier n'est pas dans un dépôt git.", 128, "");
  return out.trim();
}

/** Dossier git commun à tous les worktrees : les revues y sont partagées. */
export function commonDir(cwd: string): string {
  return git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim();
}

export function revParse(cwd: string, ref: string): string | null {
  if (!ref || ref.startsWith("-")) return null;
  const out = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return out ? out.trim() : null;
}

export function mergeBase(cwd: string, a: string, b: string): string {
  const out = tryGit(cwd, ["merge-base", a, b]);
  if (!out) throw new GitError(`Aucun ancêtre commun entre ${a} et ${b}.`, 1, "");
  return out.trim();
}

export function currentBranch(cwd: string): string | null {
  const out = tryGit(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return out ? out.trim() : null;
}

export interface BranchInfo {
  name: string;
  sha: string;
  date: string;
}

export function branches(cwd: string): BranchInfo[] {
  const out = git(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname:short)%09%(objectname)%09%(committerdate:iso-strict)",
    "refs/heads",
  ]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [name, sha, date] = l.split("\t");
      return { name: name!, sha: sha!, date: date! };
    });
}

/** Tête de chaque branche locale, en un seul appel. */
export function branchHeads(cwd: string): Map<string, string> {
  return new Map(branches(cwd).map((b) => [b.name, b.sha]));
}

export function defaultBase(cwd: string): string | null {
  const origin = tryGit(cwd, ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
  if (origin) {
    const name = origin.trim().replace(/^origin\//, "");
    if (revParse(cwd, name)) return name;
  }
  for (const name of ["main", "master", "develop", "trunk"]) if (revParse(cwd, name)) return name;
  return null;
}

export function userName(cwd: string): string {
  const out = tryGit(cwd, ["config", "user.name"]);
  return out?.trim() || userInfo().username;
}

/*
 * Résultats qui ne dépendent que de SHA complets, donc immuables : la vue d'une revue les redemande à
 * chaque rechargement, et sous Windows chaque processus git coûte plusieurs dizaines de millisecondes.
 * Cache borné, le plus ancien sort en premier.
 */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const memo = new Map<string, unknown>();
const MEMO_MAX = 200;
function remember<T>(key: string, compute: () => T): T {
  if (memo.has(key)) {
    const v = memo.get(key) as T;
    memo.delete(key);
    memo.set(key, v);
    return v;
  }
  const v = compute();
  memo.set(key, v);
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value!);
  return v;
}
const immutable = (...shas: string[]) => shas.every((s) => FULL_SHA.test(s));

export function diff(cwd: string, from: string, to: string, opts: { context?: number; paths?: string[] } = {}): string {
  const args = [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--full-index",
    "--find-renames",
    `-U${opts.context ?? 3}`,
    from,
    to,
  ];
  if (opts.paths?.length) args.push("--", ...opts.paths);
  return immutable(from, to) ? remember(`${cwd}\0${args.join("\0")}`, () => git(cwd, args)) : git(cwd, args);
}

export function showFile(cwd: string, sha: string, path: string): string | null {
  return tryGit(cwd, ["show", `${sha}:${path}`]);
}

export function fileLines(content: string): string[] {
  if (content === "") return [];
  const lines = content.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** Nombre de lignes de plusieurs blobs, en un seul processus git. */
const lineCounts = new Map<string, number>();
export function blobLineCounts(cwd: string, blobs: string[]): Map<string, number> {
  const res = new Map<string, number>();
  const all = [...new Set(blobs.filter((b) => b && !/^0+$/.test(b)))];
  // Un blob complet ne change jamais : son nombre de lignes est gardé (borné comme le reste).
  const wanted: string[] = [];
  for (const b of all) {
    const n = FULL_SHA.test(b) ? lineCounts.get(`${cwd}\0${b}`) : undefined;
    if (n === undefined) wanted.push(b);
    else res.set(b, n);
  }
  if (!wanted.length) return res;
  const out = run(cwd, ["cat-file", "--batch"], wanted.join("\n") + "\n");
  let pos = 0;
  for (const sha of wanted) {
    const nl = out.indexOf(10, pos);
    if (nl < 0) break;
    const header = out.subarray(pos, nl).toString("utf8");
    pos = nl + 1;
    const m = /^([0-9a-f]+) \w+ (\d+)$/.exec(header);
    if (!m) continue;
    const size = Number(m[2]);
    const body = out.subarray(pos, pos + size);
    pos += size + 1;
    let count = 0;
    for (const byte of body) if (byte === 10) count++;
    if (size > 0 && body[size - 1] !== 10) count++;
    res.set(sha, count);
    if (FULL_SHA.test(sha)) {
      lineCounts.set(`${cwd}\0${sha}`, count);
      if (lineCounts.size > 20000) lineCounts.delete(lineCounts.keys().next().value!);
    }
  }
  return res;
}

export function commitsBetween(cwd: string, from: string, to: string): CommitInfo[] {
  const args = ["log", "--format=%H%x09%s%x09%an%x09%aI", `${from}..${to}`];
  const out = immutable(from, to) ? remember(`${cwd}\0${args.join("\0")}`, () => git(cwd, args)) : git(cwd, args);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, subject, author, at] = l.split("\t");
      return { sha: sha!, subject: subject!, author: author!, at: at! };
    });
}

export function countCommits(cwd: string, from: string, to: string): number | null {
  const args = ["rev-list", "--count", `${from}..${to}`];
  // Un échec (commit absent) n'est pas gardé : il peut réussir après un fetch.
  const key = `${cwd}\0${args.join("\0")}`;
  const keep = immutable(from, to);
  if (keep && memo.has(key)) return remember(key, () => 0);
  const out = tryGit(cwd, args);
  if (out === null) return null;
  const n = Number(out.trim());
  return keep ? remember(key, () => n) : n;
}

export function isAncestor(cwd: string, a: string, b: string): boolean {
  return tryGit(cwd, ["merge-base", "--is-ancestor", a, b]) !== null;
}

/** Le commit existe dans le dépôt (une revue importée peut citer des commits pas encore récupérés). */
const knownCommits = new Set<string>();
export function hasCommit(cwd: string, sha: string): boolean {
  if (!/^[0-9a-f]{4,64}$/.test(sha)) return false;
  // Seule la présence est gardée : un commit absent peut arriver au prochain fetch.
  const key = `${cwd}\0${sha}`;
  if (knownCommits.has(key)) return true;
  const ok = tryGit(cwd, ["cat-file", "-e", `${sha}^{commit}`]) !== null;
  if (ok && FULL_SHA.test(sha)) {
    knownCommits.add(key);
    if (knownCommits.size > 20000) knownCommits.clear();
  }
  return ok;
}

/** Branches locales qui contiennent un commit (vide si le commit est absent). */
export function branchesContaining(cwd: string, sha: string): string[] {
  if (!hasCommit(cwd, sha)) return [];
  const out = tryGit(cwd, ["for-each-ref", "--contains", sha, "refs/heads", "--format=%(refname:short)"]);
  return (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

/** Références (sous les préfixes donnés, ex. refs/heads, refs/remotes) qui contiennent un commit. */
export function refsContaining(cwd: string, sha: string, prefixes: string[]): string[] {
  if (!hasCommit(cwd, sha)) return [];
  const out = tryGit(cwd, ["for-each-ref", "--contains", sha, "--format=%(refname)", ...prefixes]);
  return (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

/** Commits par lesquels une référence est passée (son reflog), vide sans reflog (désactivé ou expiré). */
export function reflog(cwd: string, ref: string): string[] {
  const out = tryGit(cwd, ["reflog", "show", "--format=%H", ref, "--"]);
  return (out ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
}

export function remotes(cwd: string): string[] {
  return git(cwd, ["remote"]).split("\n").map((l) => l.trim()).filter(Boolean);
}

/** Valeur booléenne de la configuration git (false si absente). */
export function configBool(cwd: string, key: string): boolean {
  const out = tryGit(cwd, ["config", "--type=bool", "--get", key]);
  return out?.trim() === "true";
}

export function configValue(cwd: string, key: string): string | null {
  const out = tryGit(cwd, ["config", "--get", key]);
  return out?.trim() || null;
}

/** Valeur d'une référence complète (refs/…), ou null. */
export function readRef(cwd: string, ref: string): string | null {
  const out = tryGit(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  return out ? out.trim() : null;
}

/** Contenu de plusieurs blobs, en un seul processus git. Les objets absents sont ignorés. */
export function catBlobs(cwd: string, shas: string[]): Map<string, Buffer> {
  const res = new Map<string, Buffer>();
  const wanted = [...new Set(shas)];
  if (!wanted.length) return res;
  const out = run(cwd, ["cat-file", "--batch"], wanted.join("\n") + "\n");
  let pos = 0;
  for (const sha of wanted) {
    const nl = out.indexOf(10, pos);
    if (nl < 0) break;
    const header = out.subarray(pos, nl).toString("utf8");
    pos = nl + 1;
    const m = /^([0-9a-f]+) \w+ (\d+)$/.exec(header);
    if (!m) continue;
    const size = Number(m[2]);
    res.set(sha, Buffer.from(out.subarray(pos, pos + size)));
    pos += size + 1;
  }
  return res;
}

/** Objets déjà présents dans le dépôt, parmi ceux demandés. */
export function existingObjects(cwd: string, shas: string[]): Set<string> {
  const wanted = [...new Set(shas)];
  if (!wanted.length) return new Set();
  const out = git(cwd, ["cat-file", "--batch-check"], wanted.join("\n") + "\n");
  const res = new Set<string>();
  for (const l of out.split("\n")) {
    const m = /^([0-9a-f]+) (\w+) \d+$/.exec(l);
    if (m && m[2] !== "missing") res.add(m[1]!);
  }
  return res;
}
