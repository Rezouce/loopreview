import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AXES, AXIS_NAMES, chunksDepthFirst, isWebUrl, pullRequestNumber, ratingLine, type Change, type Rating, type Split, type SplitChunk } from "./chunks.ts";
import { hunkCoordinates, pathsFromHeader, stripPrefix, unquote } from "./diff.ts";
import { writeJson } from "./evals.ts";
import * as g from "./git.ts";
import { fenceFor } from "./markdown.ts";
import { LrError } from "./model.ts";

export { chunksDepthFirst, isWebUrl, type Change, type Split, type SplitChunk };

// The diff is held as a latin1 string, one character per byte, so that a patch written back is
// byte for byte the diff whatever the files' encoding. Text shown to people is decoded as UTF-8.
const BYTES = "latin1";
const decode = (raw: string) => Buffer.from(raw, BYTES).toString("utf8");

interface Hunk {
  change: Change;
  patchLines: string[];
}

interface FileSection {
  header: string[];
  hunks: Hunk[];
}

export interface Changes {
  base: string;
  mergeBaseSha: string;
  headSha: string;
  changes: Change[];
  sections: FileSection[];
}

function parsePatchSections(raw: string): { header: string[]; body: string[] }[] {
  return raw
    .split(/^(?=diff --git )/m)
    .filter((block) => block.startsWith("diff --git "))
    .map((block) => {
      const lines = block.split("\n");
      if (lines.at(-1) === "") lines.pop();
      const at = lines.findIndex((l) => l.startsWith("@@"));
      return at < 0 ? { header: lines, body: [] } : { header: lines.slice(0, at), body: lines.slice(at) };
    });
}

function wholeFileReason(header: string[], hasHunks: boolean): Change["wholeFileReason"] {
  const has = (prefix: string) => header.some((l) => l.startsWith(prefix));
  if (has("GIT binary patch") || has("Binary files ")) return "binary";
  if (has("new file mode")) return "added";
  if (has("deleted file mode")) return "deleted";
  if (has("rename from ") || has("copy from ")) return "renamed";
  if (has("old mode ") || !hasHunks) return "mode";
  return null;
}

function fileName(header: string[]): string {
  const path = (line: string | undefined, prefix: string) => (line && line !== `${prefix}/dev/null` ? stripPrefix(decode(line.slice(prefix.length))) : null);
  const renamedTo = header.find((l) => l.startsWith("rename to "));
  return (
    path(header.find((l) => l.startsWith("+++ ")), "+++ ") ??
    path(header.find((l) => l.startsWith("--- ")), "--- ") ??
    (renamedTo ? unquote(decode(renamedTo.slice("rename to ".length))) : pathsFromHeader(decode(header[0]!.slice("diff --git ".length)))[1])
  );
}

function headLineSpan(lines: string[]): Change["headLines"] {
  const headers = lines.map(hunkCoordinates).filter((h) => h !== null);
  if (!headers.length) return null;
  const firstHeadLine = headers[0]!.newStart;
  const last = headers.at(-1)!;
  const lastHeadLine = last.newStart + last.newCount - 1;
  return { start: firstHeadLine, end: Math.max(firstHeadLine, lastHeadLine) };
}

/** The lines of the base a change replaces, from its hunks' headers: none when it only adds lines. */
function baseLineSpan(lines: string[]): Change["baseLines"] {
  const headers = lines.map(hunkCoordinates).filter((h) => h !== null && h.oldCount > 0);
  if (!headers.length) return null;
  const last = headers.at(-1)!;
  return { start: headers[0]!.oldStart, end: last.oldStart + last.oldCount - 1 };
}

const countChangedLines = (patchBody: string[]) => ({
  added: patchBody.filter((l) => l.startsWith("+")).length,
  removed: patchBody.filter((l) => l.startsWith("-")).length,
});

function firstAddedElseRemovedLine(lines: string[]): string {
  const notBlank = (sign: string) => lines.find((l) => l.startsWith(sign) && l.slice(1).trim());
  return decode((notBlank("+") ?? notBlank("-"))?.slice(1) ?? "").trim().slice(0, 70);
}

function cutAtHunkHeaders(patchBody: string[]): string[][] {
  const pieces: string[][] = [];
  for (const l of patchBody) {
    if (l.startsWith("@@")) pieces.push([l]);
    else pieces.at(-1)!.push(l);
  }
  return pieces;
}

function describeChange(id: string, file: string, patchLines: string[], reason: Change["wholeFileReason"]): Change {
  return {
    id,
    file,
    headLines: reason === "deleted" || reason === "binary" ? null : headLineSpan(patchLines),
    baseLines: reason === "added" || reason === "binary" ? null : baseLineSpan(patchLines),
    ...countChangedLines(patchLines),
    wholeFileReason: reason,
    firstChangedLine: firstAddedElseRemovedLine(patchLines),
  };
}

/** The changes of head against its merge base with base, numbered C1, C2… in the diff's order. */
export function listChanges(root: string, base: string, head: string): Changes {
  const headSha = g.revParse(root, head);
  if (!headSha) throw new LrError(`Unknown head: ${head}.`);
  const mergeBaseSha = g.pickBase(root, g.resolveBase(root, base), headSha)?.sha;
  if (!mergeBaseSha) throw new LrError(`${head} has no common history with ${base}.`);
  const raw = g
    .gitBytes(root, ["diff", ...g.BRANCH_DIFF_OPTIONS, "--binary", "--src-prefix=a/", "--dst-prefix=b/", mergeBaseSha, headSha])
    .toString(BYTES);
  let n = 0;
  const sections = parsePatchSections(raw).map(({ header, body }): FileSection => {
    const file = fileName(header);
    const reason = wholeFileReason(header, body.length > 0);
    const pieces = reason ? [body] : cutAtHunkHeaders(body);
    return { header, hunks: pieces.map((patchLines) => ({ patchLines, change: describeChange(`C${++n}`, file, patchLines, reason) })) };
  });
  return { base, mergeBaseSha, headSha, changes: sections.flatMap((s) => s.hunks.map((h) => h.change)), sections };
}

/** A change id (C3), or a file path for all the changes of that file. */
export type ChangeRef = string;

export interface PlanChunk {
  branch: string;
  title: string;
  body: string;
  changes: ChangeRef[];
  after: string | null;
}

interface ResolvedChunk {
  chunk: PlanChunk;
  changeIds: string[];
}

export interface CheckedChunk extends ResolvedChunk {
  expectedBranchSha: string | null;
}

const planProblems = (problems: string[]) => new LrError(`The plan does not hold:\n${problems.map((x) => `  - ${x}`).join("\n")}`);

export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function planChunksWithCheckedFields(plan: unknown, all: Changes): PlanChunk[] {
  const p = plan as { head?: unknown; chunks?: unknown } | null;
  if (!p || typeof p !== "object" || !Array.isArray(p.chunks) || !p.chunks.length) throw new LrError('The plan needs "head" and a non-empty "chunks" list (lr help split).');
  if (typeof p.head !== "string" || p.head.length < 7 || !all.headSha.startsWith(p.head))
    throw new LrError(`The plan was written for head ${String(p.head)}, but the branch is at ${all.headSha}: run lr split again and update the plan.`);
  const problems: string[] = [];
  const chunks: PlanChunk[] = [];
  (p.chunks as unknown[]).forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      problems.push(`Chunk ${i + 1} is not an object.`);
      return;
    }
    const c = raw as Record<string, unknown>;
    const branch = typeof c.branch === "string" && c.branch ? c.branch : null;
    const title = typeof c.title === "string" && c.title.trim() ? oneLine(c.title) : null;
    const body = c.body == null ? "" : typeof c.body === "string" ? c.body.trim() : null;
    const changes = Array.isArray(c.changes) && c.changes.length && c.changes.every((x) => typeof x === "string") ? (c.changes as string[]) : null;
    const after = c.after == null ? null : typeof c.after === "string" ? c.after : undefined;
    const where = branch ? `Chunk ${branch}` : `Chunk ${i + 1}`;
    if (branch === null) problems.push(`${where} has no "branch".`);
    if (title === null) problems.push(`${where} has no "title".`);
    if (body === null) problems.push(`${where}: "body" is not text.`);
    if (changes === null) problems.push(`${where} has no "changes", or one that is not text.`);
    if (after === undefined) problems.push(`${where}: "after" is not a branch name.`);
    if (branch !== null && title !== null && body !== null && changes !== null && after !== undefined) chunks.push({ branch, title, body, changes, after });
  });
  if (problems.length) throw planProblems(problems);
  return chunks;
}

/** Branches a plan may never replace, even with --force: the one split, its base, the one you are on. */
export interface Protected {
  branches: Set<string>;
  checkedOut: Set<string>;
}

const oneNestsTheOther = (a: string, b: string) => a !== b && (a.startsWith(`${b}/`) || b.startsWith(`${a}/`));

function branchProblems(root: string, chunks: PlanChunk[], current: Map<string, string | null>, force: boolean, kept: Protected): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const names = chunks.map((c) => c.branch);
  const existing = g.branches(root).map((b) => b.name);
  // On a file system that ignores case (Windows, macOS), Main and main are one file in .git/refs.
  const keptBranch = new Map([...kept.branches].map((b) => [b.toLowerCase(), b]));
  const checkedOut = new Map([...kept.checkedOut].map((b) => [b.toLowerCase(), b]));
  for (const { branch: name } of chunks) {
    const where = `Chunk ${name}`;
    const clashing = [...names, ...existing].find((other) => oneNestsTheOther(name, other));
    const valid = g.validBranchName(root, name);
    const aliasOf = valid ? g.symbolicTarget(root, `refs/heads/${name}`) : null;
    if (seen.has(name)) problems.push(`Two chunks use the branch ${name}.`);
    else if (!valid) problems.push(`${where}: "${name}" is not a valid branch name.`);
    else if (keptBranch.has(name.toLowerCase())) problems.push(`${where} would replace ${keptBranch.get(name.toLowerCase())}, the branch split or its base.`);
    else if (checkedOut.has(name.toLowerCase())) problems.push(`${where}: ${name} is in use in a worktree (checked out, or being rebased or bisected); move that worktree off it first.`);
    else if (clashing) problems.push(`${where}: git cannot hold both ${name} and ${clashing}; rename one of them.`);
    else if (aliasOf) problems.push(`${where}: ${name} is a symbolic ref to ${aliasOf}; pick another name.`);
    else if (!force && current.get(name)) problems.push(`${where}: the branch already exists (pass --force to replace it).`);
    seen.add(name);
  }
  for (const c of chunks) if (c.after !== null && !seen.has(c.after)) problems.push(`Chunk ${c.branch} comes after ${c.after}, which is no chunk of the plan.`);
  return problems;
}

function resolveChangeRefs(all: Changes, chunks: PlanChunk[]): { resolved: ResolvedChunk[]; problems: string[] } {
  const problems: string[] = [];
  const known = new Set(all.changes.map((c) => c.id));
  const placed = new Set<string>();
  const resolved = chunks.map((chunk) => {
    const changeIds: string[] = [];
    for (const ref of chunk.changes) {
      const matched = known.has(ref) ? [ref] : all.changes.filter((x) => x.file === ref).map((x) => x.id);
      if (!matched.length) problems.push(`Chunk ${chunk.branch}: "${ref}" is neither a change id nor a changed file.`);
      for (const id of matched) if (!changeIds.includes(id)) changeIds.push(id);
    }
    changeIds.forEach((id) => placed.add(id));
    return { chunk, changeIds };
  });
  const left = all.changes.filter((c) => !placed.has(c.id));
  if (left.length) problems.push(`In no chunk: ${left.map((c) => `${c.id} (${c.file})`).join(", ")}.`);
  return { resolved, problems };
}

function sortChunksByDependency(resolved: ResolvedChunk[]): ResolvedChunk[] {
  const order: ResolvedChunk[] = [];
  const done = new Set<string>();
  let rest = resolved;
  while (rest.length) {
    const ready = rest.filter(({ chunk }) => chunk.after === null || done.has(chunk.after));
    if (!ready.length) throw new LrError(`The chunks depend on each other in a circle: ${rest.map(({ chunk }) => chunk.branch).join(", ")}.`);
    for (const r of ready) {
      order.push(r);
      done.add(r.chunk.branch);
    }
    rest = rest.filter(({ chunk }) => !done.has(chunk.branch));
  }
  return order;
}

/** A chunk's branch already holds its ancestors' changes: the same change applied again would not apply. */
function changesAlreadyInAncestors(order: ResolvedChunk[]): string[] {
  const byBranch = new Map(order.map((r) => [r.chunk.branch, r]));
  const problems: string[] = [];
  for (const { chunk, changeIds } of order) {
    for (let up = chunk.after; up !== null; up = byBranch.get(up)!.chunk.after) {
      const ancestor = up;
      const again = changeIds.filter((id) => byBranch.get(ancestor)!.changeIds.includes(id));
      if (again.length) problems.push(`${again.join(", ")} ${again.length > 1 ? "are" : "is"} in ${chunk.branch} and in ${ancestor}, which it comes after: keep ${again.length > 1 ? "them" : "it"} in ${ancestor} only.`);
    }
  }
  return problems;
}

export function checkPlan(root: string, all: Changes, plan: unknown, force: boolean, kept: Protected): CheckedChunk[] {
  const chunks = planChunksWithCheckedFields(plan, all);
  const current = new Map(chunks.map((c) => [c.branch, g.revParse(root, `refs/heads/${c.branch}`)]));
  const { resolved, problems } = resolveChangeRefs(all, chunks);
  problems.unshift(...branchProblems(root, chunks, current, force, kept));
  if (problems.length) throw planProblems(problems);
  const order = sortChunksByDependency(resolved);
  const repeated = changesAlreadyInAncestors(order);
  if (repeated.length) throw planProblems(repeated);
  return order.map((r) => ({ ...r, expectedBranchSha: current.get(r.chunk.branch) ?? null }));
}

function patchOf(all: Changes, selectedChangeIds: Set<string>): string {
  const lines: string[] = [];
  for (const section of all.sections) {
    const picked = section.hunks.filter((h) => selectedChangeIds.has(h.change.id));
    if (picked.length) lines.push(...section.header, ...picked.flatMap((h) => h.patchLines));
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}

function doesNotApply(what: string, gitMessage: string, advice?: string): LrError {
  const sentences = [`The changes of ${what} do not apply, so no branch was made.`, advice].filter(Boolean).join(" ");
  return new LrError(`${sentences}\n${gitMessage.trim()}`);
}

const NEEDS_ANOTHER_CHUNK =
  "It needs a change held by another chunk, for example the removal of a file it replaces with a folder: put that change in it too, or make it come after that chunk.";

/** Git commands on a temporary index of its own: no checkout, no hook, and splits can run side by side. */
class ScratchIndex {
  private readonly env: Record<string, string>;
  constructor(
    private readonly root: string,
    readonly file: string,
  ) {
    this.env = { GIT_INDEX_FILE: file };
  }

  treeWithChanges(parentSha: string, all: Changes, changeIds: Set<string>, what: string, advice?: string): string {
    g.git(this.root, [...g.NO_HOOKS, "read-tree", parentSha], { env: this.env });
    try {
      g.gitBytes(this.root, [...g.NO_HOOKS, "apply", "--cached", "--whitespace=nowarn", "-"], { input: Buffer.from(patchOf(all, changeIds), BYTES), env: this.env });
    } catch (e) {
      throw doesNotApply(what, (e as Error).message, advice);
    }
    return g.git(this.root, [...g.NO_HOOKS, "write-tree"], { env: this.env }).trim();
  }

  commit(tree: string, parentSha: string, message: string): string {
    return g.git(this.root, [...g.NO_HOOKS, "commit-tree", tree, "-p", parentSha, "-F", "-"], { input: message, env: this.env }).trim();
  }
}

function verifyChangesGiveHead(index: ScratchIndex, root: string, all: Changes): void {
  const tree = index.treeWithChanges(all.mergeBaseSha, all, new Set(all.changes.map((c) => c.id)), "the whole branch");
  if (tree !== g.git(root, ["rev-parse", `${all.headSha}^{tree}`]).trim())
    throw new LrError("The changes together do not give the head back, so no branch was made. Report this to LoopReview.");
}

function commitChunks(index: ScratchIndex, all: Changes, order: CheckedChunk[]): SplitChunk[] {
  const timesPlaced = new Map<string, number>();
  for (const { changeIds } of order) for (const id of changeIds) timesPlaced.set(id, (timesPlaced.get(id) ?? 0) + 1);
  const shaOf = new Map<string, string>();
  return order.map(({ chunk, changeIds }) => {
    const parentSha = chunk.after ? shaOf.get(chunk.after)! : all.mergeBaseSha;
    const tree = index.treeWithChanges(
      parentSha,
      all,
      new Set(changeIds),
      `chunk ${chunk.branch}`,
      NEEDS_ANOTHER_CHUNK,
    );
    const sha = index.commit(tree, parentSha, chunk.body ? `${chunk.title}\n\n${chunk.body}\n` : `${chunk.title}\n`);
    shaOf.set(chunk.branch, sha);
    const changes = all.changes.filter((c) => changeIds.includes(c.id));
    return {
      branch: chunk.branch,
      title: chunk.title,
      after: chunk.after,
      pullRequestBase: chunk.after ?? all.base,
      sha,
      changes,
      sharedChangeIds: changeIds.filter((id) => timesPlaced.get(id)! > 1),
      added: changes.reduce((s, c) => s + c.added, 0),
      removed: changes.reduce((s, c) => s + c.removed, 0),
      pullRequestUrl: null,
      rating: null,
    };
  });
}

/**
 * One git transaction, with no hook of the repository: every branch moves, or none does. Each one
 * must still be where the plan saw it (absent, or at its expected commit), and a symbolic ref
 * is replaced, never followed to the branch it names.
 */
export function publishBranches(root: string, chunks: { branch: string; sha: string; expectedBranchSha: string | null }[]): void {
  const update = (c: (typeof chunks)[number]) => `update refs/heads/${c.branch} ${c.sha} ${c.expectedBranchSha ?? "0".repeat(c.sha.length)}`;
  const commands = ["start", ...chunks.map(update), "prepare", "commit"];
  try {
    g.git(root, [...g.NO_HOOKS, "update-ref", "--no-deref", "--stdin"], { input: commands.join("\n") + "\n" });
  } catch (e) {
    throw new LrError(`Git refused the branches, so none moved: ${(e as Error).message}`);
  }
}

export function createChunks(root: string, common: string, all: Changes, plan: unknown, opts: { force?: boolean; sourceBranch: string; kept: Protected }): Split {
  const order = checkPlan(root, all, plan, opts.force ?? false, opts.kept);
  const dir = splitWorkDir(common);
  mkdirSync(dir, { recursive: true });
  const index = new ScratchIndex(root, join(dir, `index-${randomUUID()}`));
  let chunks: SplitChunk[];
  try {
    verifyChangesGiveHead(index, root, all);
    chunks = commitChunks(index, all, order);
  } finally {
    rmSync(index.file, { force: true });
  }
  const expected = new Map(order.map((c) => [c.chunk.branch, c.expectedBranchSha]));
  publishBranches(root, chunks.map((c) => ({ branch: c.branch, sha: c.sha, expectedBranchSha: expected.get(c.branch)! })));
  const split: Split = { sourceBranch: opts.sourceBranch, base: all.base, mergeBaseSha: all.mergeBaseSha, headSha: all.headSha, createdAt: new Date().toISOString(), chunks };
  saveSplit(common, split);
  return split;
}

const splitsDir = (common: string) => join(common, "loopreview", "splits");

/** Where a split's work files go: its scratch index. */
export const splitWorkDir = (common: string) => join(common, "loopreview", "split");

export function saveSplit(common: string, split: Split): void {
  mkdirSync(splitsDir(common), { recursive: true });
  writeJson(join(splitsDir(common), `${split.headSha}.json`), split);
}

function readSplitFile(file: string): Split | null {
  if (!existsSync(file)) return null;
  const split = JSON.parse(readFileSync(file, "utf8")) as Split;
  for (const chunk of split.chunks) if (!chunk.rating?.focus) chunk.rating = null;
  return split;
}

export const loadSplit = (common: string, headSha: string) => readSplitFile(join(splitsDir(common), `${headSha}.json`));

export const findSplit = (common: string, headSha: string, branch: string | null): Split | null =>
  loadSplit(common, headSha) ?? latestSplitWithChunkAt(common, headSha, branch);

function latestSplitWithChunkAt(common: string, sha: string, branch: string | null): Split | null {
  if (!existsSync(splitsDir(common))) return null;
  const holding = readdirSync(splitsDir(common))
    .filter((f) => f.endsWith(".json"))
    .map((f) => readSplitFile(join(splitsDir(common), f))!)
    .filter((s) => s.chunks.some((c) => c.sha === sha || (branch !== null && c.branch === branch)));
  return holding.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

export function linkPullRequests(split: Split, links: string[]): Split {
  const urls = checkedLinks(split, links);
  return { ...split, chunks: split.chunks.map((c) => (urls.has(c.branch) ? { ...c, pullRequestUrl: urls.get(c.branch)! } : c)) };
}

function checkedLinks(split: Split, links: string[]): Map<string, string> {
  const urls = new Map<string, string>();
  for (const link of links) {
    const parts = /^(?<branch>[^=]+)=(?<url>.*)$/.exec(link.trim())?.groups;
    if (!parts) throw new LrError("Invalid --link: expected BRANCH=URL, such as split/parser=https://github.com/o/r/pull/12.");
    const { branch, url } = parts as { branch: string; url: string };
    if (!split.chunks.some((c) => c.branch === branch)) throw new LrError(`No chunk on the branch ${branch}: ${split.chunks.map((c) => c.branch).join(", ")}.`);
    if (!isWebUrl(url)) throw new LrError(`Invalid --link for ${branch}: the pull request must be an http or https address, with no user name or password in it.`);
    urls.set(branch, url);
  }
  return urls;
}

const WORD_JOINER = "\u2060";

/**
 * Text a pull request's description shows as written, on one line: no list, link, mention or emphasis
 * of its own. GitHub links `@name`, `#12` and emails despite a backslash: a word joiner after `@` and
 * `#` stops it. `\:` and `www\.` stop bare addresses from becoming links.
 */
export const escapeMarkdown = (text: string) =>
  oneLine(text)
    .replace(/[\\`*_{}[\]()<>#|~!@:]/g, "\\$&")
    .replace(/(?<=[@#])/g, WORD_JOINER)
    .replace(/\b(www)\./gi, "$1\\.");

/** The check and the independent reasons a reviewer sees in a pull request description. */
export function ratingMarkdown(r: Rating): string {
  const axes = AXES.map((a) => `- ${AXIS_NAMES[a]}, ${r[a].level}: ${escapeMarkdown(r[a].why)}`);
  return `**Check first** ${escapeMarkdown(r.focus)}\n\n${axes.join("\n")}`;
}

const codeSpan = (text: string) => {
  const fence = fenceFor(text, 1);
  return fence.length > 1 ? `${fence} ${text} ${fence}` : `\`${text}\``;
};

const linkTarget = (url: string) => url.replace(/[()<>\s]/g, (c) => ({ "(": "%28", ")": "%29" })[c] ?? encodeURIComponent(c));

export function splitMarkdown(split: Split, currentBranch?: string): string {
  if (currentBranch && !split.chunks.some((c) => c.branch === currentBranch))
    throw new LrError(`No chunk on the branch ${currentBranch}: ${split.chunks.map((c) => c.branch).join(", ")}.`);
  const chained = split.chunks.some((c) => c.after);
  const rows = chunksDepthFirst(split).map(({ chunk: c, depth }) => {
    const url = c.pullRequestUrl && isWebUrl(c.pullRequestUrl) ? c.pullRequestUrl : null;
    const num = url ? pullRequestNumber(url) : null;
    const title = escapeMarkdown(c.title);
    const name = url ? `[${num ? `#${num}` : "pull request"}](${linkTarget(url)}) ${title}` : title;
    const shared = c.sharedChangeIds.length ? `, shares ${c.sharedChangeIds.length === 1 ? "a change" : `${c.sharedChangeIds.length} changes`} with another pull request` : "";
    const mark = c.branch === currentBranch ? " **← this pull request**" : "";
    const rated = c.rating ? `, ${ratingLine(c.rating)}` : "";
    return `${"  ".repeat(depth)}- ${name} (${codeSpan(c.branch)} → ${codeSpan(c.pullRequestBase)}, +${c.added} −${c.removed}${shared}${rated})${mark}`;
  });
  const rating = split.chunks.find((c) => c.branch === currentBranch)?.rating;
  const why = rating ? `\n**This pull request's ratings:**\n\n${ratingMarkdown(rating)}\n` : "";
  return (
    `### Split\n\n` +
    `${codeSpan(split.sourceBranch)} is split into ${split.chunks.length} pull requests, each reviewable on its own.` +
    (chained ? " One under another comes after it: it targets that branch, and is merged after it." : " Each one can be merged on its own, in any order.") +
    `\n\n${rows.join("\n")}\n${why}`
  );
}
