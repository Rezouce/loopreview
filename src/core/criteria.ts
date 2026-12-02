// The criteria an evaluation scores: one Markdown file each, in the repository's
// .loopreview/criteria/ or else in ~/.loopreview/criteria/; LoopReview's own where neither exists.
// The first folder found holds them all: 5 files are 5 criteria.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONTEXT_KINDS, DEFAULT_CRITERIA, LrError, type ContextKind, type Criterion } from "./model.ts";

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

export function loadCriteria(root: string, home: string): CriteriaSet {
  const dir = criteriaDirs(root, home).find(existsSync);
  if (!dir) return { criteria: DEFAULT_CRITERIA, from: null };
  const names = readdirSync(dir).filter((n) => n.endsWith(".md")).sort();
  if (!names.length) throw new LrError(`${dir} holds no criterion: add one Markdown file per criterion, or remove the folder.`);
  const parsed = names.map((n) => parseCriterion(n.slice(0, -3), readFileSync(join(dir, n), "utf8"), join(dir, n)));
  // Sorted by the order the files ask for, then by name (sort is stable).
  return { criteria: parsed.sort((a, b) => a.order - b.order).map((x) => x.criterion), from: dir };
}

/**
 * A criterion file: a front matter with its name, its question and the manifest items it judges,
 * then what the agent does to score it.
 */
export function parseCriterion(id: string, text: string, file = `${id}.md`): { criterion: Criterion; order: number } {
  const fail = (why: string): never => {
    throw new LrError(`${file}: ${why}`);
  };
  if (!CRITERION_ID.test(id)) fail("a criterion's file name is its id: lowercase letters, digits and dashes (bugs.md).");
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) fail("starts with a front matter between two --- lines (name, question, judges).");
  const fields = new Map<string, string>();
  for (const line of m![1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (!kv) fail(`cannot read "${line.trim()}": expected key: value.`);
    fields.set(kv![1]!, kv![2]!.trim());
  }
  for (const k of fields.keys()) if (!["name", "question", "judges", "order"].includes(k)) fail(`unknown field "${k}": name, question, judges and order are known.`);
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
  return { criterion: { id, name, question, guide, judges: [...new Set(judges)] as ContextKind[] }, order };
}

export function renderCriterion(c: Criterion, at?: number): string {
  return `---
name: ${c.name}
question: ${c.question}
# The manifest items it scores: ${CONTEXT_KINDS.join(", ")}.
judges: ${c.judges.join(", ")}
${at === undefined ? "" : `order: ${at}\n`}---

${c.guide}
`;
}

/** Writes LoopReview's criteria into a folder to start from; refuses one that holds criteria already. */
export function writeDefaultCriteria(dir: string): string[] {
  if (existsSync(dir) && readdirSync(dir).some((n) => n.endsWith(".md"))) throw new LrError(`${dir} holds criteria already: edit them there.`);
  mkdirSync(dir, { recursive: true });
  return DEFAULT_CRITERIA.map((c, i) => {
    const file = join(dir, `${c.id}.md`);
    writeFileSync(file, renderCriterion(c, i + 1));
    return file;
  });
}
