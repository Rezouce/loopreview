// The name a human sees for a repository on an evaluation's page.

import * as g from "./git.ts";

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
 * The name of a repository rather than of the checkout folder: the origin remote's repository
 * name, else the main checkout's folder, else the folder itself. A linked worktree also gives its
 * folder, to tell it apart.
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
