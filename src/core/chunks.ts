// No Node here: the page's script reads a split too.

/** A hunk of the branch's diff, or a whole file when git cannot cut it. */
export interface Change {
  id: string;
  file: string;
  /** None for a deleted or binary file. */
  headLines: { start: number; end: number } | null;
  /** The lines of the base it replaces: none for an added or binary file, or a hunk that only adds. */
  baseLines: { start: number; end: number } | null;
  added: number;
  removed: number;
  wholeFileReason: "added" | "deleted" | "renamed" | "binary" | "mode" | null;
  firstChangedLine: string;
}

export interface SplitChunk {
  branch: string;
  title: string;
  after: string | null;
  /** The base branch, or the branch of the chunk it comes after. */
  pullRequestBase: string;
  sha: string;
  changes: Change[];
  sharedChangeIds: string[];
  added: number;
  removed: number;
  pullRequestUrl: string | null;
}

/** Kept by the head commit it was made from. */
export interface Split {
  sourceBranch: string;
  base: string;
  mergeBaseSha: string;
  headSha: string;
  createdAt: string;
  chunks: SplitChunk[];
}

export function chunksDepthFirst(split: Split): { chunk: SplitChunk; depth: number }[] {
  const ordered: { chunk: SplitChunk; depth: number }[] = [];
  const addChildrenOf = (parent: string | null, depth: number) => {
    for (const chunk of split.chunks.filter((x) => x.after === parent)) {
      ordered.push({ chunk, depth });
      addChildrenOf(chunk.branch, depth + 1);
    }
  };
  addChildrenOf(null, 0);
  return ordered;
}

export const pullRequestNumber = (url: string) => /\/(?:pull|merge_requests)\/(\d+)/.exec(url)?.[1] ?? null;

/** A pull request, as lr review is given it: its number, and for a link the repository it is in ("owner/repo"). */
export interface PullRequestRef {
  number: number;
  repo: string | null;
}

/** "12", "#12" or a GitHub pull request's link (its number read as the split's links are); null for anything else, a merge request included. */
export function parsePullRequest(arg: string): PullRequestRef | null {
  const s = arg.trim();
  const n = /^#?(\d+)$/.exec(s);
  if (n) return { number: Number(n[1]), repo: null };
  const repo = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+(?:[/?#]|$)/.exec(s)?.[1];
  const number = pullRequestNumber(s);
  return repo && number && isWebUrl(s) ? { number: Number(number), repo } : null;
}

/** Only http and https, with no user name or password: a link the page and the descriptions show must not run anything nor give a secret away. */
export function isWebUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.hostname !== "" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
