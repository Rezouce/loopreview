// A remark's text, in the form its family gives it: the parts a reader reads in order (when and
// result for behaviour, observation and cost for structure, observation for polish), then the fix,
// with the proof apart. The page, lr show, the prompts and the Markdown for a forge comment all
// read it from here, so it reads the same everywhere.

import { FAMILY_PARTS, familyOf, type FindingPart, type Remark } from "./model.ts";

export const PART_NAME: Record<FindingPart, string> = { when: "When", result: "Result", observation: "Observation", cost: "Cost" };

type RemarkText = Pick<Remark, "label" | "when" | "result" | "observation" | "cost">;

/** The remark's parts, named, in reading order: a verify remark has only its problem. */
export function remarkParts(r: RemarkText): [string, string][] {
  if (!r.label) return r.observation ? [["Problem", r.observation]] : [];
  return FAMILY_PARTS[familyOf(r.label)].flatMap((p) => (r[p] ? [[PART_NAME[p], r[p]] as [string, string]] : []));
}

/** The remark's parts as one plain text, for a prompt or a terminal: "When: … Result: …". */
export const remarkPlain = (r: RemarkText) => remarkParts(r).map(([name, text]) => `${name}: ${text}`).join(" ");

/**
 * The remark as a GitHub or GitLab comment: its label and title, its parts and fix as a list, and
 * its proof folded. Only what both forges render: bold, lists, inline code, <details>.
 */
export function remarkMarkdown(r: RemarkText & Pick<Remark, "title" | "fix" | "proof">): string {
  const items = [...remarkParts(r), ...(r.fix ? [["Fix", r.fix] as [string, string]] : [])].map(([name, text]) => `- **${name}:** ${text.replace(/\n+/g, " ")}`);
  const proof = r.proof ? `\n\n<details><summary>How we know</summary>\n\n${r.proof}\n</details>` : "";
  return `${r.label ? `\`${r.label}\` ` : ""}**${r.title}**\n\n${items.join("\n")}${proof}\n`;
}
