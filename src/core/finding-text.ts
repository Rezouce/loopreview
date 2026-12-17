// A remark's text, in the form its label's family gives it: its parts in reading order, then the
// fix, with the proof apart. The page, lr show, the prompts and the Markdown for a forge comment
// all read it from here, so it reads the same everywhere.

import { FAMILY_PARTS, familyOf, type FindingPart, type Remark } from "./model.ts";

export const PART_NAME: Record<FindingPart, string> = { when: "When", result: "Result", observation: "Observation", cost: "Cost" };

type RemarkText = Pick<Remark, "label" | "when" | "result" | "observation" | "cost" | "problem">;

/** The remark's parts, named, in reading order: a verify remark has only its problem. */
export function remarkParts(r: RemarkText): [string, string][] {
  if (!r.label) return r.problem ? [["Problem", r.problem]] : [];
  return FAMILY_PARTS[familyOf(r.label)].flatMap((p) => (r[p] ? [[PART_NAME[p], r[p]] as [string, string]] : []));
}

/** A remark's label as Markdown code before its title: "`bug` ", none on verify's. */
export const labelPrefix = (r: Pick<Remark, "label">) => (r.label ? `\`${r.label}\` ` : "");

/** The remark's parts as one plain text, for a prompt or a terminal: "When: … Result: …". */
export const remarkPlain = (r: RemarkText) => remarkParts(r).map(([name, text]) => `${name}: ${text}`).join(" ");

const WORD_JOINER = "\u2060";

/**
 * A reviewer's text as Markdown words: outside its `code` spans, what the forge would read as
 * markup is escaped, and a word joiner after @ or # keeps it from notifying a user or linking an
 * issue. "`<details>` breaks *this* for @nestjs" keeps its code span and shows the rest as typed.
 */
export const markdownProse = (text: string) =>
  text
    .split(/(`[^`\n]+`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/[\\*_<>[\]~|]/g, "\\$&").replace(/(?<=[@#])/g, WORD_JOINER)))
    .join("");

/**
 * The remark as a GitHub or GitLab comment: its label and title, its parts, fix and code's place as
 * a list, and its proof folded. Only what both forges render: bold, lists, inline code, <details>.
 */
export function remarkMarkdown(r: RemarkText & Pick<Remark, "title" | "fix" | "proof" | "locations">): string {
  // Only the path and lines are code: "before the change" is read as words.
  const where = r.locations.map((l) => `\`${l.path}:${l.lineStart}${l.lineEnd !== l.lineStart ? `-${l.lineEnd}` : ""}\`${l.side === "base" ? " before the change" : ""}`).join(", ");
  const items = [...remarkParts(r), ...(r.fix ? [["Fix", r.fix] as [string, string]] : []), ...(where ? [["Where", where] as [string, string]] : [])].map(([name, text]) => `- **${name}:** ${name === "Where" ? text : markdownProse(text.replace(/\n+/g, " "))}`);
  const proof = r.proof ? `\n\n<details><summary>How we know</summary>\n\n${markdownProse(r.proof)}\n</details>` : "";
  return `${labelPrefix(r)}**${markdownProse(r.title)}**\n\n${items.join("\n")}${proof}\n`;
}
