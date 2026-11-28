import { answerLabel } from "../src/core/attention.ts";
import type { AttentionAnswer, AttentionPointView } from "../src/core/model.ts";
import { esc, md } from "./util.ts";

const ANSWER_CLASS: Record<AttentionAnswer, string> = { verified: "k-ok", "not-verified": "k-warn", "out-of-scope": "k-nit" };

export function answersHTML(p: AttentionPointView | undefined, published?: number): string {
  if (!p || (!p.answers.length && !p.missing.length)) return "";
  const given = p.answers.map((a) => {
    const older = published !== undefined && a.revision < published ? `<span class="mut" title="The code may have changed since this answer">on revision ${a.revision}</span>` : "";
    return `<div class="aan"><span class="pill ${ANSWER_CLASS[a.answer]}">${answerLabel(p.kind, a.answer)}</span><b>${esc(a.name)}</b>${older}${a.note ? `<div class="desc">${md(a.note)}</div>` : ""}</div>`;
  });
  const missing = p.missing.length
    ? [`<div class="aan"><span class="pill k-warn">no answer</span><span class="mut">${p.missing.map((x) => esc(x.name)).join(", ")}</span></div>`]
    : [];
  return `<div class="aans" aria-label="Reviewers' answers">${[...given, ...missing].join("")}</div>`;
}
