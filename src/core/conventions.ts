// The conventions a repository writes for the agents that work on it (its AGENTS.md and CLAUDE.md
// files), read at the change's base: a change cannot rewrite the rules it is judged by.

import { git, regularFiles } from "./git.ts";

/** The conventions files lr reads, in each folder. */
export const CONVENTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export interface ConventionFile {
  /** Its path from the root of the repository. */
  path: string;
  text: string;
}

/** The root and every folder that holds, at any depth, a path the change touches: the root first. */
export function touchedFolders(paths: string[]): string[] {
  const folders = new Set<string>([""]);
  for (const path of paths) {
    const parts = path.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  return [...folders].sort();
}

/** The conventions files of the root and of the folders `paths` lie in, as they are at `commit`: the root's first, empty ones left out. */
export function loadConventions(root: string, commit: string, paths: string[]): ConventionFile[] {
  const wanted = touchedFolders(paths).flatMap((folder) => CONVENTION_FILES.map((name) => (folder ? `${folder}/${name}` : name)));
  // One read of the whole tree, as trackedPaths does: no path goes on the command line. Regular
  // files only: a link could point anywhere, a folder named AGENTS.md holds no rules.
  const blobs = new Map(regularFiles(git(root, ["ls-tree", "-r", "-z", "--full-tree", commit])).map(({ blob, path }) => [path, blob]));
  return wanted.flatMap((path) => {
    const blob = blobs.get(path);
    const text = blob ? git(root, ["cat-file", "blob", blob]).trim() : "";
    return text ? [{ path, text }] : [];
  });
}
