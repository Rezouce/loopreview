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
  /** How much care its pull request needs, as an agent rated it with lr impact; null until one did. */
  rating: Rating | null;
}

/** The three axes a change is rated on: how far a fault reaches, how hard it is to get right, how bad it is where it lands. */
export const AXES = ["blast_radius", "complexity", "damage"] as const;
export type Axis = (typeof AXES)[number];
export const AXIS_NAMES: Record<Axis, string> = { blast_radius: "Blast radius", complexity: "Behavioral complexity", damage: "Potential damage" };
export const LEVELS = ["low", "medium", "high"] as const;
export type Level = (typeof LEVELS)[number];

/** Lines of a file at the rated change's commit (head) or at the one it starts from (base), that a rating is based on. */
export interface RatedCode {
  path: string;
  lineStart: number;
  lineEnd: number;
  side: "head" | "base";
  commit: string;
  note: string;
}

export interface AxisRating {
  level: Level;
  /** Why this level, in a sentence or two. */
  why: string;
  /** The code it is based on: one place at least. */
  code: RatedCode[];
}

/** How much care a change needs: a level on each axis, with why and the code it is based on. */
export type Rating = Record<Axis, AxisRating>;

/** A branch's change as an agent rated it with lr impact, at the commits it read. */
export interface BranchImpact {
  baseSha: string;
  headSha: string;
  ratedAt: string;
  rating: Rating;
}

/** Whether the branch's rating is of the commit its branch is at now: one of an older head is shown as such, and kept out of a pull request's description. */
export const ratesTip = (impact: BranchImpact | null | undefined, tip: string): boolean => impact?.headSha === tip;

/** A change's three levels in a few words, as the terminal and a pull request's description show them. */
export const ratingLine = (r: Rating) => AXES.map((a) => `${AXIS_NAMES[a].toLowerCase()} ${r[a].level}`).join(", ");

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
