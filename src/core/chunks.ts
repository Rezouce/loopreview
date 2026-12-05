// A split of a branch into chunks, as the page and the pull requests show it (lr split makes it).
// No Node here: the page's script reads it too.

/** One change the plan places in a chunk: a hunk, or a whole file when it cannot be cut. */
export interface Change {
  id: string;
  file: string;
  /** Lines of the head it covers (none for a deleted or binary file). */
  lines: { start: number; end: number } | null;
  added: number;
  removed: number;
  /** Why the whole file is one change, when it is. */
  whole: "added" | "deleted" | "renamed" | "binary" | "mode" | null;
  /** Its first changed line, to recognise it. */
  sample: string;
}

/** A chunk once made: its branch, what its pull request targets, and its changes. */
export interface SplitChunk {
  branch: string;
  title: string;
  /** The chunk it comes after, or null when it stands on the base alone. */
  after: string | null;
  /** The branch its pull request targets: the base, or the chunk it comes after. */
  target: string;
  sha: string;
  changes: Change[];
  /** Its changes that other chunks hold too. */
  shared: string[];
  added: number;
  removed: number;
  /** Its pull request, once opened (lr split --link). */
  pr: string | null;
}

/** A split of a branch, kept by the head it was made from: the page and the pull requests show it. */
export interface Split {
  /** The branch that was split. */
  source: string;
  base: string;
  from: string;
  head: string;
  createdAt: string;
  chunks: SplitChunk[];
}

/** The chunks in the order to read and merge them: each followed by those that come after it. */
export function chunkTree(split: Split): { chunk: SplitChunk; depth: number }[] {
  const out: { chunk: SplitChunk; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const c of split.chunks.filter((x) => x.after === parent)) {
      out.push({ chunk: c, depth });
      walk(c.branch, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** A pull request's number from its link (…/pull/12 → 12), or null. */
export const prNumber = (url: string) => /\/(?:pull|merge_requests)\/(\d+)/.exec(url)?.[1] ?? null;
