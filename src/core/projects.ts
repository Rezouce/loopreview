import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import * as g from "./git.ts";
import { ReviewError } from "./reviews.ts";

/** Un dépôt git suivi par LoopReview. Les revues restent dans le dépôt ; ceci n'est qu'un index. */
export interface Project {
  id: string;
  name: string;
  path: string;
  addedAt: string;
}

/** Dossier de configuration de l'utilisateur (LR_HOME pour le changer, notamment dans les tests). */
export function configDir(env: Record<string, string | undefined> = process.env): string {
  return env.LR_HOME || join(homedir(), ".loopreview");
}

const expand = (p: string) => resolve(p.trim().replace(/^~(?=$|[\\/])/, homedir()));

/** Identifiant stable : un dépôt et ses worktrees partagent le même dossier git commun, donc le même projet. */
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
    if (!p) throw new ReviewError("Projet inconnu.", 404);
    return p;
  }

  /** Enregistre le dépôt qui contient `path` (n'importe quel sous-dossier convient). */
  add(path: string): { project: Project; existing: boolean } {
    if (!path.trim()) throw new ReviewError("Indiquez le chemin du dépôt.");
    const abs = expand(path);
    if (!existsSync(abs)) throw new ReviewError(`Dossier introuvable : ${abs}`, 404);
    let root: string;
    try {
      root = resolve(g.repoRoot(abs));
    } catch {
      throw new ReviewError(`${abs} n'est pas un dépôt git.`);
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
    if (!list.some((p) => p.id === id)) throw new ReviewError("Projet inconnu.", 404);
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
  /** Sous-dossiers non listés au-delà de BROWSE_LIMIT (dépôts d'abord, puis par nom). */
  hidden: number;
  roots: string[];
}

/** Nombre maximal de sous-dossiers renvoyés à l'interface. */
export const BROWSE_LIMIT = 1000;

/** Contenu d'un dossier, pour choisir un dépôt depuis l'interface. */
export function browse(path?: string, limit = BROWSE_LIMIT): DirListing {
  const dir = path?.trim() ? expand(path) : homedir();
  if (!existsSync(dir)) throw new ReviewError(`Dossier introuvable : ${dir}`, 404);
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    throw new ReviewError(`Lecture impossible : ${(e as Error).message}`, 403);
  }
  // Tri complet avant de couper : les dépôts d'un gros dossier restent en tête de liste.
  const all = entries
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !d.name.startsWith("$") && d.name !== "node_modules")
    .map((d) => {
      const p = join(dir, d.name);
      return { name: d.name, path: p, repo: existsSync(join(p, ".git")) };
    })
    .sort((a, b) => Number(b.repo) - Number(a.repo) || a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
  const dirs = all.slice(0, limit);
  const parent = dirname(dir) !== dir ? dirname(dir) : null;
  const roots =
    process.platform === "win32"
      ? "CDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((l) => `${l}:\\`).filter((r) => existsSync(r))
      : ["/"];
  return { path: dir, parent, repo: existsSync(join(dir, ".git")), dirs, hidden: all.length - dirs.length, roots };
}
