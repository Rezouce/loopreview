// The rules a repository writes for the agents that work on it, read at the change's base: its
// reviewers judge the change against them. The branch's own version is never read, so a change
// cannot rewrite the rules it is judged by.

import { git } from "./git.ts";

/** The agent guides lr reads, in each folder. */
export const CONVENTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

export interface ConventionFile {
  /** Its path from the root of the repository. */
  path: string;
  text: string;
}

/** The root and every folder that holds, at any depth, a path the change touches. */
export function touchedFolders(paths: string[]): string[] {
  const folders = new Set<string>([""]);
  for (const path of paths) {
    const parts = path.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  return [...folders].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
}

/** The characters of paths one git command takes: Windows refuses a command line over 32,767. */
const CHARS_PER_CALL = 16_000;

/** `paths` in groups whose total length, a space each, stays within `max` characters. */
export function batches(paths: string[], max = CHARS_PER_CALL): string[][] {
  const out: string[][] = [];
  let size = 0;
  for (const path of paths) {
    if (!out.length || size + path.length + 1 > max) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(path);
    size += path.length + 1;
  }
  return out;
}

/** The agent guides of the root and of the folders `paths` lie in, as they are at `commit`: the root's first. */
export function loadConventions(root: string, commit: string, paths: string[]): ConventionFile[] {
  const wanted = touchedFolders(paths).flatMap((folder) => CONVENTION_FILES.map((name) => (folder ? `${folder}/${name}` : name)));
  const blobs = new Map<string, string>();
  for (const batch of batches(wanted)) {
    const out = git(root, ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", commit, "--", ...batch]);
    for (const entry of out.split("\0")) {
      // A file only: a link could point anywhere, a folder named AGENTS.md holds no rules.
      const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
      if (match) blobs.set(match[2]!, match[1]!);
    }
  }
  return wanted.flatMap((path) => {
    const blob = blobs.get(path);
    const text = blob ? git(root, ["cat-file", "blob", blob]).trim() : "";
    return text ? [{ path, text }] : [];
  });
}
