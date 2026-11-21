import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as g from "./git.ts";
import { ReviewError } from "./reviews.ts";

/** A git repository tracked by LoopReview. Reviews stay in the repository; this is only an index. */
export interface Project {
  id: string;
  name: string;
  path: string;
  addedAt: string;
}

/** The user's config folder (LR_HOME changes it, in tests for instance). */
export function configDir(env: Record<string, string | undefined> = process.env): string {
  return env.LR_HOME || join(homedir(), ".loopreview");
}

const expand = (p: string) => resolve(p.trim().replace(/^~(?=$|[\\/])/, homedir()));

/** Stable id: a repository and its worktrees share the same common git folder, hence the same project. */
export function projectId(gitCommonDir: string): string {
  let key = resolve(gitCommonDir);
  if (process.platform === "win32") key = key.toLowerCase();
  return createHash("sha1").update(key).digest("hex").slice(0, 10);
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

  /** Registers the repository that contains `path` (any subfolder works). */
  add(path: string): { project: Project; existing: boolean } {
    if (!path.trim()) throw new ReviewError("Enter the repository path.");
    const abs = expand(path);
    if (!existsSync(abs)) throw new ReviewError(`Folder not found: ${abs}`, 404);
    let root: string;
    try {
      root = resolve(g.repoRoot(abs));
    } catch {
      throw new ReviewError(`${abs} is not a git repository.`);
    }
    const id = projectId(g.commonDir(root));
    const list = this.list();
    const found = list.find((p) => p.id === id);
    if (found) return { project: found, existing: true };
    const project: Project = { id, name: basename(root), path: root, addedAt: new Date().toISOString() };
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
  /** Subfolders not listed beyond BROWSE_LIMIT (repositories first, then by name). */
  hidden: number;
  roots: string[];
}

/** Maximum number of subfolders returned to the UI. */
export const BROWSE_LIMIT = 1000;

/** A folder's content, to pick a repository from the UI. */
export function browse(path?: string, limit = BROWSE_LIMIT): DirListing {
  const dir = path?.trim() ? expand(path) : homedir();
  if (!existsSync(dir)) throw new ReviewError(`Folder not found: ${dir}`, 404);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    throw new ReviewError(`Could not read: ${(e as Error).message}`, 403);
  }
  // Full sort before cutting: the repositories of a big folder stay at the top of the list.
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
