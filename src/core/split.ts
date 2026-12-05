// Split: cuts a branch's changes into chunks, each on its own branch, so that each becomes a
// pull request reviewable (and mergeable) on its own. The branch itself is left as it is.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as g from "./git.ts";
import { chunkTree, prNumber, type Change, type Split, type SplitChunk } from "./chunks.ts";
import { LrError } from "./model.ts";

export { chunkTree, type Change, type Split, type SplitChunk };

interface FileSection {
  file: string;
  header: string[];
  /** Raw hunks (their @@ line first); a whole-file section has one holding its whole body. */
  hunks: string[][];
  changes: Change[];
}

export interface Changes {
  base: string;
  /** The commit every chunk starts from (the merge base). */
  from: string;
  head: string;
  changes: Change[];
  files: FileSection[];
}

/**
 * Git's output as bytes held in a latin1 string, so that a patch written back is byte for byte the
 * diff, whatever the files' encoding.
 */
function gitRaw(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], { cwd, maxBuffer: 512 * 1024 * 1024, windowsHide: true });
  if (r.error) throw new LrError(`Could not run git: ${r.error.message}`);
  if (r.status !== 0) throw new LrError(`git ${args.join(" ")}: ${r.stderr.toString("utf8").trim()}`);
  return r.stdout.toString("latin1");
}

const text = (raw: string) => Buffer.from(raw, "latin1").toString("utf8");

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

function wholeKind(header: string[]): Change["whole"] {
  const has = (p: string) => header.some((l) => l.startsWith(p));
  if (has("GIT binary patch") || has("Binary files ")) return "binary";
  if (has("new file mode")) return "added";
  if (has("deleted file mode")) return "deleted";
  if (has("rename from ") || has("copy from ")) return "renamed";
  if (has("old mode ")) return "mode";
  return null;
}

/** The changes of head against the merge base with base, numbered C1, C2… in the diff's order. */
export function listChanges(root: string, base: string, head: string): Changes {
  const headSha = g.revParse(root, head);
  if (!headSha) throw new LrError(`Unknown head: ${head}.`);
  const from = g.pickBase(root, g.resolveBase(root, base), headSha)?.sha;
  if (!from) throw new LrError(`${head} has no common history with ${base}.`);
  const raw = gitRaw(root, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--full-index", "--binary", "--find-renames", "-U3", from, headSha]);
  const files: FileSection[] = [];
  let n = 0;
  for (const block of raw.split(/^(?=diff --git )/m).filter((b) => b.startsWith("diff --git "))) {
    const lines = block.split("\n");
    if (lines.at(-1) === "") lines.pop();
    const at = lines.findIndex((l) => l.startsWith("@@"));
    const header = at < 0 ? lines : lines.slice(0, at);
    const file = fileName(header);
    const whole = wholeKind(header) ?? (at < 0 ? "mode" : null);
    const counts = (body: string[]) => ({
      added: body.filter((l) => l.startsWith("+") && !l.startsWith("+++ ")).length,
      removed: body.filter((l) => l.startsWith("-") && !l.startsWith("--- ")).length,
    });
    // The first added line that is not blank, else the first removed one.
    const first = (body: string[], sign: string) => body.find((l) => l.startsWith(sign) && l.slice(1).trim());
    const sample = (body: string[]) => text((first(body, "+") ?? first(body, "-"))?.slice(1) ?? "").trim().slice(0, 70);
    if (whole) {
      const body = at < 0 ? [] : lines.slice(at);
      const range = whole === "deleted" || whole === "binary" || at < 0 ? null : spanOf(body);
      files.push({ file, header, hunks: [body], changes: [{ id: `C${++n}`, file, lines: range, ...counts(body), whole, sample: sample(body) }] });
      continue;
    }
    const hunks: string[][] = [];
    for (const l of lines.slice(at)) {
      if (l.startsWith("@@")) hunks.push([l]);
      else hunks.at(-1)!.push(l);
    }
    files.push({ file, header, hunks, changes: hunks.map((h) => ({ id: `C${++n}`, file, lines: spanOf(h), ...counts(h), whole: null, sample: sample(h) })) });
  }
  return { base, from, head: headSha, changes: files.flatMap((f) => f.changes), files };
}

/** The head's lines a hunk (or several) covers. */
function spanOf(body: string[]): { start: number; end: number } | null {
  const heads = body.map((l) => HUNK.exec(l)).filter((m) => m !== null);
  if (!heads.length) return null;
  const start = +heads[0]![1]!;
  const last = heads.at(-1)!;
  const end = +last[1]! + (last[2] === undefined ? 1 : +last[2]) - 1;
  return { start, end: Math.max(start, end) };
}

function fileName(header: string[]): string {
  const plus = header.find((l) => l.startsWith("+++ ") && l !== "+++ /dev/null");
  if (plus) return text(plus.slice(4)).replace(/^"?b\//, "").replace(/"$/, "").replace(/\t$/, "");
  const minus = header.find((l) => l.startsWith("--- ") && l !== "--- /dev/null");
  if (minus) return text(minus.slice(4)).replace(/^"?a\//, "").replace(/"$/, "").replace(/\t$/, "");
  const to = header.find((l) => l.startsWith("rename to "));
  if (to) return text(to.slice(10));
  return text(header[0]!).replace(/^diff --git "?a\/(.+?)"? "?b\/.*$/, "$1");
}

export interface PlanChunk {
  branch: string;
  title: string;
  /** The commit message's body. */
  body?: string;
  /** Change ids (C3) or file paths (all the changes of the file). */
  changes: string[];
  /** The branch of the chunk this one needs, when it cannot be merged without it. */
  after?: string | null;
}

export interface Plan {
  head: string;
  chunks: PlanChunk[];
}

/**
 * Checks a plan: every change in a chunk, known dependencies, no cycle. A change may sit in two
 * chunks that do not come one after the other: git merges the same change made twice cleanly.
 * Returns the chunks in creation order.
 */
export function checkPlan(root: string, all: Changes, plan: unknown, force: boolean): { chunk: PlanChunk; ids: string[] }[] {
  const p = plan as Plan;
  if (!p || typeof p !== "object" || !Array.isArray(p.chunks) || !p.chunks.length) throw new LrError('The plan needs "head" and a non-empty "chunks" list (lr help split).');
  if (typeof p.head !== "string" || !all.head.startsWith(p.head) || p.head.length < 7)
    throw new LrError(`The plan was written for head ${String(p.head)}, but the branch is at ${all.head}: run lr split again and update the plan.`);
  const problems: string[] = [];
  const byId = new Map(all.changes.map((c) => [c.id, c]));
  const placed = new Set<string>();
  const branches = new Set<string>();
  const resolved = new Map<string, string[]>();
  for (const [i, c] of p.chunks.entries()) {
    const name = typeof c?.branch === "string" ? c.branch : "";
    const where = name ? `Chunk ${name}` : `Chunk ${i + 1}`;
    if (!name) problems.push(`${where} has no "branch".`);
    else if (branches.has(name)) problems.push(`Two chunks use the branch ${name}.`);
    else if (!validBranch(root, name)) problems.push(`${where}: "${name}" is not a valid branch name.`);
    else if (!force && g.revParse(root, `refs/heads/${name}`)) problems.push(`${where}: the branch already exists (pass --force to replace it).`);
    if (name === g.currentBranch(root)) problems.push(`${where} would replace the branch you are on.`);
    branches.add(name);
    if (typeof c?.title !== "string" || !c.title.trim()) problems.push(`${where} has no "title".`);
    if (!Array.isArray(c?.changes) || !c.changes.length) problems.push(`${where} has no "changes".`);
    const ids: string[] = [];
    for (const ref of Array.isArray(c?.changes) ? c.changes : []) {
      const matched = byId.has(ref) ? [ref] : all.changes.filter((x) => x.file === ref).map((x) => x.id);
      if (!matched.length) problems.push(`${where}: "${ref}" is neither a change id nor a changed file.`);
      for (const id of matched) if (!ids.includes(id)) ids.push(id);
    }
    ids.forEach((id) => placed.add(id));
    resolved.set(name, ids);
  }
  const left = all.changes.filter((c) => !placed.has(c.id));
  if (left.length) problems.push(`In no chunk: ${left.map((c) => `${c.id} (${c.file})`).join(", ")}.`);
  for (const c of p.chunks) if (c.after != null && !branches.has(c.after)) problems.push(`Chunk ${c.branch} comes after ${c.after}, which is no chunk of the plan.`);
  if (problems.length) throw new LrError(`The plan does not hold:\n${problems.map((x) => `  - ${x}`).join("\n")}`);

  const order: PlanChunk[] = [];
  const done = new Set<string>();
  let rest = [...p.chunks];
  while (rest.length) {
    const ready = rest.filter((c) => c.after == null || done.has(c.after));
    if (!ready.length) throw new LrError(`The chunks depend on each other in a circle: ${rest.map((c) => c.branch).join(", ")}.`);
    for (const c of ready) {
      order.push(c);
      done.add(c.branch);
    }
    rest = rest.filter((c) => !done.has(c.branch));
  }
  // A chunk already holds what the chunks it comes after hold: the same change again would not apply.
  const byBranch = new Map(p.chunks.map((c) => [c.branch, c]));
  for (const c of order) {
    for (let up = c.after; up != null; up = byBranch.get(up)!.after ?? null) {
      const again = resolved.get(c.branch)!.filter((id) => resolved.get(up!)!.includes(id));
      if (again.length) problems.push(`${again.join(", ")} ${again.length > 1 ? "are" : "is"} in ${c.branch} and in ${up}, which it comes after: keep ${again.length > 1 ? "them" : "it"} in ${up} only.`);
    }
  }
  if (problems.length) throw new LrError(`The plan does not hold:\n${problems.map((x) => `  - ${x}`).join("\n")}`);
  return order.map((chunk) => ({ chunk, ids: resolved.get(chunk.branch)! }));
}

function validBranch(root: string, name: string): boolean {
  if (name.startsWith("-")) return false;
  return spawnSync("git", ["check-ref-format", "--branch", name], { cwd: root, windowsHide: true }).status === 0;
}

/** The patch of a set of changes, in the diff's order. */
function patchOf(all: Changes, ids: Set<string>): string {
  const out: string[] = [];
  for (const f of all.files) {
    const picked = f.hunks.filter((_, i) => ids.has(f.changes[i]!.id));
    if (!picked.length) continue;
    out.push(...f.header, ...picked.flat());
  }
  return out.length ? out.join("\n") + "\n" : "";
}

const NO_HOOKS = ["-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`];

/**
 * Creates one branch per chunk: from the merge base, or from the branch of the chunk it comes
 * after, with one commit holding its changes, and keeps the split for the page and the pull
 * requests. Checks first that all the changes together give the head.
 */
export function createChunks(root: string, common: string, all: Changes, plan: unknown, force = false): Split {
  const order = checkPlan(root, all, plan, force);
  const dir = join(common, "loopreview", "split");
  const work = join(dir, "checkout");
  mkdirSync(dir, { recursive: true });
  const patchFile = join(dir, "chunk.patch");
  const apply = (ids: Set<string>, what: string) => {
    writeFileSync(patchFile, patchOf(all, ids), "latin1");
    try {
      gitRaw(work, ["apply", "--index", "--whitespace=nowarn", patchFile]);
    } catch (e) {
      throw new LrError(`The changes of ${what} do not apply: ${(e as Error).message}`);
    }
  };
  const count = new Map<string, number>();
  for (const { ids } of order) for (const id of ids) count.set(id, (count.get(id) ?? 0) + 1);
  const chunks: SplitChunk[] = [];
  const shaOf = new Map<string, string>();
  try {
    // All the changes together must give back the head, to the byte, before any branch is made.
    g.addWorktree(root, work, all.from);
    apply(new Set(all.changes.map((c) => c.id)), "the whole branch");
    if (g.git(work, ["write-tree"]).trim() !== g.git(root, ["rev-parse", `${all.head}^{tree}`]).trim())
      throw new LrError("The changes together do not give the head back, so no branch was made. Report this to LoopReview.");
    for (const { chunk, ids } of order) {
      g.moveWorktree(work, chunk.after ? shaOf.get(chunk.after)! : all.from);
      apply(new Set(ids), `chunk ${chunk.branch}`);
      const message = chunk.body?.trim() ? `${chunk.title.trim()}\n\n${chunk.body.trim()}\n` : `${chunk.title.trim()}\n`;
      g.git(work, [...NO_HOOKS, "commit", "-q", "--no-verify", "-F", "-"], message);
      const sha = g.git(work, ["rev-parse", "HEAD"]).trim();
      shaOf.set(chunk.branch, sha);
      const changes = all.changes.filter((c) => ids.includes(c.id));
      chunks.push({
        branch: chunk.branch,
        title: chunk.title.trim(),
        after: chunk.after ?? null,
        target: chunk.after ?? all.base,
        sha,
        changes,
        shared: ids.filter((id) => count.get(id)! > 1),
        added: changes.reduce((s, c) => s + c.added, 0),
        removed: changes.reduce((s, c) => s + c.removed, 0),
        pr: null,
      });
    }
  } finally {
    g.removeWorktree(root, work);
  }
  // The branches only once every chunk applied: a plan that fails leaves none half made.
  for (const c of chunks) g.git(root, ["branch", "-f", c.branch, c.sha]);
  const split: Split = { source: g.currentBranch(root) ?? all.head.slice(0, 12), base: all.base, from: all.from, head: all.head, createdAt: new Date().toISOString(), chunks };
  saveSplit(common, split);
  return split;
}

const splitFile = (common: string, head: string) => join(common, "loopreview", "splits", `${head}.json`);

export function saveSplit(common: string, split: Split): void {
  const file = splitFile(common, split.head);
  mkdirSync(join(common, "loopreview", "splits"), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(split, null, 1));
  renameSync(`${file}.tmp`, file);
}

/** The split made from this head, if any. */
export function loadSplit(common: string, head: string): Split | null {
  const file = splitFile(common, head);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Split) : null;
}

/** Records the pull request of each chunk named: BRANCH=URL. */
export function linkPullRequests(common: string, head: string, links: string[]): Split {
  const split = loadSplit(common, head);
  if (!split) throw new LrError("This head was not split: run lr split --plan FILE first.");
  for (const link of links) {
    const m = /^([^=]+)=(.+)$/.exec(link.trim());
    if (!m) throw new LrError(`Invalid --link "${link}": expected BRANCH=URL.`);
    const chunk = split.chunks.find((c) => c.branch === m[1]);
    if (!chunk) throw new LrError(`No chunk on the branch ${m[1]}: ${split.chunks.map((c) => c.branch).join(", ")}.`);
    chunk.pr = m[2]!;
  }
  saveSplit(common, split);
  return split;
}

/**
 * The split as a section of a pull request's description: every pull request of the split, each
 * under the one it comes after, with the one being described marked.
 */
export function splitMarkdown(split: Split, current?: string): string {
  if (current && !split.chunks.some((c) => c.branch === current)) throw new LrError(`No chunk on the branch ${current}: ${split.chunks.map((c) => c.branch).join(", ")}.`);
  const chained = split.chunks.some((c) => c.after);
  const rows = chunkTree(split).map(({ chunk: c, depth }) => {
    const num = c.pr ? prNumber(c.pr) : null;
    const name = c.pr ? `[${num ? `#${num}` : "pull request"}](${c.pr}) ${c.title}` : c.title;
    const shared = c.shared.length ? `, shares ${c.shared.length === 1 ? "a change" : `${c.shared.length} changes`} with another pull request` : "";
    const mark = c.branch === current ? " **← this pull request**" : "";
    return `${"  ".repeat(depth)}- ${name} (\`${c.branch}\` → \`${c.target}\`, +${c.added} −${c.removed}${shared})${mark}`;
  });
  return (
    `### Split\n\n` +
    `\`${split.source}\` is split into ${split.chunks.length} pull requests, each reviewable on its own.` +
    (chained ? " One under another comes after it: it targets that branch, and is merged after it." : " Each one can be merged on its own, in any order.") +
    `\n\n${rows.join("\n")}\n`
  );
}
