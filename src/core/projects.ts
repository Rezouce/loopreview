import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as g from "./git.ts";
import { ReviewError } from "./reviews.ts";

export interface Project {
  id: string;
  name: string;
  path: string;
  addedAt: string;
}

export function configDir(env: Record<string, string | undefined> = process.env): string {
  return env.LR_HOME || join(homedir(), ".loopreview");
}

const expand = (p: string) => resolve(p.trim().replace(/^~(?=$|[\\/])/, homedir()));

export function projectId(gitCommonDir: string): string {
  let key = resolve(gitCommonDir);
  if (process.platform === "win32") key = key.toLowerCase();
  return createHash("sha1").update(key).digest("hex").slice(0, 10);
}

export interface ProjectName {
  name: string;
  /** The folder of the checkout when it is a linked worktree, null for the main checkout. */
  worktree: string | null;
}

const trimSlashes = (p: string) => p.replace(/[\\/]+$/, "");
const leaf = (p: string) => trimSlashes(p).split(/[\\/]/).pop() ?? "";
const parentOf = (p: string) => trimSlashes(p).replace(/[\\/][^\\/]*$/, "");
const samePath = (a: string, b: string) => {
  const n = (p: string) => trimSlashes(p).replace(/\\/g, "/").toLowerCase();
  return n(a) === n(b);
};

/** The repository name in a remote URL: its last path segment without ".git" (HTTPS, SSH, scp-like or a local path). */
export function repoNameFromUrl(url: string | null | undefined): string | null {
  const last = trimSlashes((url ?? "").trim()).split(/[\\/:]/).pop() ?? "";
  return last.replace(/\.git$/i, "") || null;
}

/**
 * The name a human sees for a project, from the repository rather than the checkout folder
 * (ADR 0029): the origin remote's repository name, else the main checkout's folder, else the
 * folder itself. A linked worktree also gives its folder, to tell it apart.
 */
export function projectName(repo: { root: string; common: string; gitDir: string; origin: string | null }): ProjectName {
  const worktree = repo.gitDir && !samePath(repo.gitDir, repo.common) ? leaf(repo.root) || null : null;
  const main = !worktree
    ? leaf(repo.root)
    : leaf(repo.common).toLowerCase() === ".git"
      ? leaf(parentOf(repo.common))
      : leaf(repo.common).replace(/\.git$/i, "");
  return { name: repoNameFromUrl(repo.origin) || main || leaf(repo.root), worktree };
}

/** projectName() for the repository at this path. */
export function describeProject(path: string): ProjectName {
  return projectName(g.repoIdentity(path));
}

export const DEFAULT_PORT = 4747;

/** Link to a review in the web UI served by lr serve on its default port. */
export function reviewUrl(reviews: { commonDir: string }, id: number, port = DEFAULT_PORT): string {
  return `http://127.0.0.1:${port}/#/p/${projectId(reviews.commonDir)}/r/${id}`;
}

export class Projects {
  readonly file: string;

  constructor(dir: string) {
    this.file = join(dir, "projects.json");
  }

  list(): Project[] {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as { projects?: Project[] };
      return Array.isArray(data.projects) ? data.projects : [];
    } catch {
      return [];
    }
  }

  get(id: string): Project | null {
    return this.list().find((p) => p.id === id) ?? null;
  }

  require(id: string): Project {
    const p = this.get(id);
    if (!p) throw new ReviewError("Unknown project.", 404);
    return p;
  }

  add(path: string): { project: Project; existing: boolean } {
    if (!path.trim()) throw new ReviewError("Enter the repository path.");
    const abs = expand(path);
    if (!existsSync(abs)) throw new ReviewError(`Folder not found: ${abs}`, 404);
    let repo: g.RepoIdentity;
    try {
      repo = g.repoIdentity(abs);
    } catch {
      throw new ReviewError(`${abs} is not a git repository.`);
    }
    const root = resolve(repo.root);
    const id = projectId(repo.common);
    const list = this.list();
    const found = list.find((p) => p.id === id);
    if (found) return { project: found, existing: true };
    const project: Project = { id, name: projectName(repo).name, path: root, addedAt: new Date().toISOString() };
    this.save([...list, project]);
    return { project, existing: false };
  }

  remove(id: string): void {
    const list = this.list();
    if (!list.some((p) => p.id === id)) throw new ReviewError("Unknown project.", 404);
    this.save(list.filter((p) => p.id !== id));
  }

  private save(projects: Project[]) {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ projects }, null, 1));
    renameSync(tmp, this.file);
  }
}

export interface DirListing {
  path: string;
  parent: string | null;
  repo: boolean;
  dirs: { name: string; path: string; repo: boolean }[];
  hidden: number;
  roots: string[];
}

export const BROWSE_LIMIT = 1000;

export function browse(path?: string, limit = BROWSE_LIMIT): DirListing {
  const dir = path?.trim() ? expand(path) : homedir();
  if (!existsSync(dir)) throw new ReviewError(`Folder not found: ${dir}`, 404);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    throw new ReviewError(`Could not read: ${(e as Error).message}`, 403);
  }
  const all = entries
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !d.name.startsWith("$") && d.name !== "node_modules")
    .map((d) => {
      const p = join(dir, d.name);
      return { name: d.name, path: p, repo: existsSync(join(p, ".git")) };
    })
    .sort((a, b) => Number(b.repo) - Number(a.repo) || a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  const dirs = all.slice(0, limit);
  const parent = dirname(dir) !== dir ? dirname(dir) : null;
  const roots =
    process.platform === "win32"
      ? "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => `${l}:\\`).filter((r) => existsSync(r))
      : ["/"];
  return { path: dir, parent, repo: existsSync(join(dir, ".git")), dirs, hidden: all.length - dirs.length, roots };
}
