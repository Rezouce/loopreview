import { counted, displayName, publications, reviewersOf } from "./approval.ts";
import { kindOf } from "./manifest.ts";
import type {
  AttentionAnswer, AttentionKind, AttentionLevel, AttentionPointView, AttentionReply, Manifest, ManifestAttention, ManifestVersion, Participant, Review, Round, Uid, Verdict,
} from "./model.ts";
import { ATTENTION_ANSWERS } from "./model.ts";

export const ANSWER_LABEL: Record<AttentionAnswer, string> = {
  verified: "verified",
  "not-verified": "not verified",
  "out-of-scope": "out of scope",
};

// On a decision the human decides: an agent's answer is an opinion on the owner's choice, and "verified"
// would read as "settled". The stored values stay the same; only what the UI says changes.
export const DECISION_ANSWER_LABEL: Record<AttentionAnswer, string> = {
  verified: "agrees with the choice",
  "not-verified": "doubts the choice",
  "out-of-scope": "no opinion",
};

export const answerLabel = (kind: AttentionKind, a: AttentionAnswer) => (kind === "decision" ? DECISION_ANSWER_LABEL : ANSWER_LABEL)[a];

export const NOTE_MAX = 1000;

export const ANSWER_SYNTAX = ATTENTION_ANSWERS.join(", ");

// `options` and `refs` may come along (a manifest point) but never count.
type PointId = { kind?: AttentionKind; level?: AttentionLevel | null; text: string; choice?: string | null; options?: string[]; refs?: string[] };
const flat = (s: string) => s.replace(/\s+/g, " ").trim();

// A point is identified by its kind, its level, its text (whitespace collapsed) and, for a decision, the
// owner's choice; never by its index, its refs or a decision's options. Rewording, re-levelling or re-kinding
// a point, or changing the owner's choice, asks for a new answer; moving it or editing its refs or options
// does not. A risk keeps the key it had before kinds existed, so its answers carry over.
export function pointKey(a: PointId): string {
  const kind = kindOf(a);
  if (kind === "risk") return `${a.level ?? "risk"}\n${flat(a.text)}`;
  return [kind, a.level ?? "", flat(a.text), kind === "decision" ? flat(a.choice ?? "") : ""].join("\n");
}

// A note tells the reviewers something and asks nothing: it takes no answer. Decisions and risks do.
export const takesAnswer = (a: { kind?: AttentionKind }) => kindOf(a) !== "note";

// What a round stores of the point it answers, so that the answer is found again in later manifests.
export function replyId(a: ManifestAttention): Pick<AttentionReply, "kind" | "level" | "text" | "choice"> {
  const decision = kindOf(a) === "decision";
  return {
    ...(decision ? { kind: "decision" as const } : {}),
    ...(a.level ? { level: a.level } : {}),
    text: a.text,
    ...(decision && a.choice ? { choice: a.choice } : {}),
  };
}

// Verdicts that judge the publication: they need an answer to every attention point that takes one.
export const needsAnswers = (v: Verdict) => v === "approve" || v === "changes";

type Rounds = Pick<Review, "rounds">;

// The latest answer of a participant to each point, carried over from all their rounds.
export function answersOf(r: Rounds, pid: Uid): Map<string, { reply: AttentionReply; round: Round }> {
  const out = new Map<string, { reply: AttentionReply; round: Round }>();
  for (const x of r.rounds) {
    if (x.role !== "reviewer" || x.author.pid !== pid) continue;
    for (const a of x.attention ?? []) out.set(pointKey(a), { reply: a, round: x });
  }
  return out;
}

// Indices of the manifest's points that take an answer and have none from this participant, given the keys
// answered now.
export function unanswered(r: Rounds, pid: Uid, m: Manifest | null | undefined, now: Iterable<string> = []): number[] {
  const known = new Set([...answersOf(r, pid).keys(), ...now]);
  return (m?.attention ?? []).flatMap((a, i) => (!takesAnswer(a) || known.has(pointKey(a)) ? [] : [i]));
}

const waitedOn = (r: Review, p: Participant) => !p.stopped && counted(r, p);

// When the point took its current form: the date of the first manifest version of the latest run of versions
// that all hold a point with this key. A manifest that only changes other points keeps the date; a point
// removed then added back starts again. Null when no stored version holds it.
export function pointSince(r: Pick<Review, "manifests">, key: string): string | null {
  let since: string | null = null;
  for (let i = r.manifests.length - 1; i >= 0; i--) {
    const v = r.manifests[i]!;
    if ((v.data.attention ?? []).some((a) => pointKey(a) === key)) since = v.at;
    else if (since) break;
  }
  return since;
}

// The manifest a publication asked the reviewers to read: the latest version stored when it was sent.
export function manifestOfPublication(r: Pick<Review, "manifests">, pub: Pick<Round, "at">): ManifestVersion | null {
  return r.manifests.filter((m) => m.at <= pub.at).at(-1) ?? null;
}

// The owner's publication a reviewer's round judged: the one it names, or, for a round sent before rounds
// named it, the last publication before it.
function reviewedPublication(r: Review, x: Round): Round | null {
  const pubs = publications(r);
  if (x.publication) return pubs.find((p) => p.uid === x.publication) ?? null;
  const at = r.rounds.indexOf(x);
  return pubs.filter((p) => r.rounds.indexOf(p) < at).at(-1) ?? null;
}

// Reviewers who approved or requested changes on a publication whose manifest held this point and never answered
// it. Since ADR 0022, lr refuses such a round while a point of the reviewed manifest has no answer from this
// reviewer, so the round can only come from an lr that did not ask for answers yet: the missing answer is not
// a skipped check, and the human is told so.
function unaskedBy(r: Review, key: string, answered: (pid: Uid) => boolean): { pid: Uid; name: string }[] {
  const out = new Map<Uid, string>();
  for (const x of r.rounds) {
    const pid = x.author.pid;
    if (x.role !== "reviewer" || !pid || !needsAnswers(x.verdict) || answered(pid) || out.has(pid)) continue;
    const pub = reviewedPublication(r, x);
    const m = pub ? manifestOfPublication(r, pub) : null;
    if (m?.data.attention?.some((a) => takesAnswer(a) && pointKey(a) === key)) out.set(pid, displayName(r, x.author));
  }
  return [...out].map(([pid, name]) => ({ pid, name }));
}

// Each attention point of the manifest with every reviewer's current answer, the active reviewers who have not
// answered it yet (nobody, for a note), and those who judged it with an lr that did not ask for answers. Shared by the context (owner and reviewer) and the review view.
export function attentionPoints(r: Review, m: Manifest | null | undefined): AttentionPointView[] {
  const reviewers = reviewersOf(r);
  const answers = new Map(reviewers.map((p) => [p.pid, answersOf(r, p.pid)]));
  return (m?.attention ?? []).map((a: ManifestAttention, index) => {
    const key = pointKey(a);
    const asks = takesAnswer(a);
    const given = asks
      ? reviewers.flatMap((p) => {
          const x = answers.get(p.pid)!.get(key);
          return x ? [{ pid: p.pid, name: displayName(r, x.round.author), answer: x.reply.answer, note: x.reply.note ?? null, at: x.round.at, revision: x.round.revision }] : [];
        })
      : [];
    const missing = asks ? reviewers.filter((p) => waitedOn(r, p) && !answers.get(p.pid)!.has(key)).map((p) => ({ pid: p.pid, name: p.name })) : [];
    const unasked = asks ? unaskedBy(r, key, (pid) => !!answers.get(pid)?.has(key)) : [];
    return {
      index,
      kind: kindOf(a),
      level: a.level ?? null,
      text: a.text,
      options: a.options ?? [],
      choice: a.choice ?? null,
      refs: a.refs ?? [],
      since: pointSince(r, key),
      answers: given,
      missing,
      unasked,
    };
  });
}
