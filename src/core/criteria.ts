// The criteria an evaluation scores: one Markdown file each, in the repository's
// .loopreview/criteria/ or else in ~/.loopreview/criteria/; LoopReview's own where neither exists.
// The first folder found holds them all: 5 files are 5 criteria.

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { git, revParse } from "./git.ts";
import { CONTEXT_KINDS, DEFAULT_BLOCKS, DEFAULT_CRITERIA, HARMS, REACHES, VERIFY, LrError, type BlockRule, type ContextKind, type Criterion } from "./model.ts";

export const CRITERIA_DIR = join(".loopreview", "criteria");

/** A criterion's id, from its file name. */
export const CRITERION_ID = /^[a-z][a-z0-9-]*$/;

export interface CriteriaSet {
  criteria: Criterion[];
  /** The folder they come from; null for LoopReview's own. */
  from: string | null;
}

/** Where the criteria come from: the repository's folder, else the user's. */
export const criteriaDirs = (root: string, home: string) => [join(root, CRITERIA_DIR), join(home, CRITERIA_DIR)];

/** The criteria in use: from `base` (a branch or a commit, shown as `label`), else from the working tree. */
export function loadCriteria(root: string, home: string, base?: string, label = base): CriteriaSet {
  if (base !== undefined) {
    const ref = revParse(root, base);
    if (!ref) throw new LrError(`Unknown branch or commit: ${base}`);
    const folder = ".loopreview/criteria";
    const tree = git(root, ["ls-tree", ref, "--", folder]);
    if (tree.startsWith("040000 tree ")) {
      const entries = git(root, ["ls-tree", "-z", `${ref}:${folder}`]).split("\0");
      const files = entries.flatMap((entry) => {
        const match = /^100(?:644|755) blob ([a-f0-9]+)\t([a-z][a-z0-9-]*\.md)$/.exec(entry);
        return match ? [{ name: match[2]!, text: git(root, ["cat-file", "blob", match[1]!]) }] : [];
      });
      return makeSet(`${label}:${folder}`, files);
    }
    return loadFolder(join(home, CRITERIA_DIR));
  }
  const dir = criteriaDirs(root, home).find(existsSync);
  return dir ? loadFolder(dir) : { criteria: DEFAULT_CRITERIA, from: null };
}

function loadFolder(dir: string): CriteriaSet {
  if (!existsSync(dir)) return { criteria: DEFAULT_CRITERIA, from: null };
  const names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort();
  return makeSet(dir, names.map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") })));
}

function makeSet(dir: string, files: { name: string; text: string }[]): CriteriaSet {
  if (!files.length) throw new LrError(`${dir} holds no criterion: add one Markdown file per criterion, or remove the folder.`);
  const parsed = files.map(({ name, text }) => parseCriterion(name.slice(0, -3), text, `${dir}/${name}`));
  // Sorted by the order the files ask for, then by name (sort is stable).
  return { criteria: parsed.sort((a, b) => a.order - b.order).map((x) => x.criterion), from: dir };
}

/**
 * A criterion file: a front matter with its name, its question, the manifest items it judges and which findings block,
 * then what the agent does to score it.
 */
export function parseCriterion(id: string, text: string, file = `${id}.md`): { criterion: Criterion; order: number } {
  const fail = (why: string): never => {
    throw new LrError(`${file}: ${why}`);
  };
  if (!CRITERION_ID.test(id)) fail("a criterion's file name is its id: lowercase letters, digits and dashes (bugs.md).");
  if (id === VERIFY) fail("verify is LoopReview's own check (lr brief --verify), which runs before the criteria: give your criterion another file name.");
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) fail("starts with a front matter between two --- lines (name, question, judges).");
  const fields = new Map<string, string>();
  for (const line of m![1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (!kv) fail(`cannot read "${line.trim()}": expected key: value.`);
    fields.set(kv![1]!, kv![2]!.trim());
  }
  for (const k of fields.keys()) if (!["name", "question", "judges", "blocks", "reach", "order"].includes(k)) fail(`unknown field "${k}": name, question, judges, blocks, reach and order are known.`);
  const name = fields.get("name") ?? "";
  const question = fields.get("question") ?? "";
  if (!name) fail("needs a name, shown on the page (name: No new bugs).");
  if (!question) fail("needs the question the agent answers (question: Does the change introduce bugs?).");
  const judges = (fields.get("judges") ?? "").replace(/^\[|\]$/g, "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  for (const j of judges) if (!(CONTEXT_KINDS as readonly string[]).includes(j)) fail(`judges "${j}", which is no kind of manifest item: ${CONTEXT_KINDS.join(", ")}.`);
  const guide = m![2]!.trim();
  if (!guide) fail("needs, after the front matter, what the agent does to score it.");
  const order = fields.has("order") ? Number(fields.get("order")) : 0;
  if (!Number.isFinite(order)) fail("order is a number.");
  const blocks: BlockRule = {
    harms: readList(fields.get("blocks"), HARMS, DEFAULT_BLOCKS.harms, "blocks", true, fail),
    reaches: readList(fields.get("reach"), REACHES, DEFAULT_BLOCKS.reaches, "reach", false, fail),
  };
  return { criterion: { id, name, question, guide, judges: [...new Set(judges)] as ContextKind[], blocks }, order };
}

/** A list of a rule's front matter: some of `known`, `all` for every one, `none` for none where `none` is allowed; `fallback` when absent. */
function readList<T extends string>(text: string | undefined, known: readonly T[], fallback: T[], key: string, noneAllowed: boolean, fail: (why: string) => never): T[] {
  if (text === undefined) return [...fallback];
  const words = text.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean);
  if (words.length === 1 && words[0] === "all") return [...known];
  if (noneAllowed && words.length === 1 && words[0] === "none") return [];
  const unknown = words.filter((w) => !(known as readonly string[]).includes(w));
  if (!words.length || unknown.length)
    fail(`${key} lists some of ${known.join(", ")}, or all${noneAllowed ? " or none" : ""} (${key}: ${fallback.join(", ")}), not "${text}".`);
  return known.filter((k) => words.includes(k));
}

export function renderCriterion(c: Criterion, at?: number): string {
  return `---
name: ${c.name}
question: ${c.question}
# The manifest items it scores: ${CONTEXT_KINDS.join(", ")}.
judges: ${c.judges.join(", ")}
# A finding blocks the change when its harm and its reach are both listed; the others are nitpicks the owner may leave.
# Harms, worst first: ${HARMS.join(", ")} (blocks: all, every one; blocks: none, no finding blocks). Reaches: ${REACHES.join(", ")}.
blocks: ${listText(c.blocks.harms, HARMS)}
reach: ${listText(c.blocks.reaches, REACHES)}
${at === undefined ? "" : `order: ${at}\n`}---

${c.guide}
`;
}

const listText = (xs: readonly string[], known: readonly string[]) => (!xs.length ? "none" : xs.length === known.length ? "all" : xs.join(", "));

/** Writes LoopReview's criteria into a folder to start from; refuses one that holds criteria already. */
export function writeDefaultCriteria(dir: string): string[] {
  const parent = dirname(dir);
  const root = dirname(parent);
  for (const [path, name] of [[parent, ".loopreview"], [dir, join(".loopreview", "criteria")]] as const) {
    if (existsSync(path) && relative(realpathSync(root), realpathSync(path)) !== name)
      throw new LrError(`The criteria target ${path} redirects outside its expected directory.`);
  }
  if (existsSync(dir) && readdirSync(dir).some((n) => n.endsWith(".md"))) throw new LrError(`${dir} holds criteria already: edit them there.`);
  mkdirSync(dir, { recursive: true });
  return DEFAULT_CRITERIA.map((c, i) => {
    const file = join(dir, `${c.id}.md`);
    writeFileSync(file, renderCriterion(c, i + 1), { flag: "wx" });
    return file;
  });
}
