import { counted, displayName, reviewersOf } from "./approval.ts";
import type {
  AttentionAnswer, AttentionLevel, AttentionPointView, AttentionReply, Manifest, ManifestAttention, Participant, Review, Round, Uid, Verdict,
} from "./model.ts";
import { ATTENTION_ANSWERS } from "./model.ts";

export const ANSWER_LABEL: Record<AttentionAnswer, string> = {
  verified: "verified",
  "not-verified": "not verified",
  "out-of-scope": "out of scope",
};

export const NOTE_MAX = 1000;

export const ANSWER_SYNTAX = ATTENTION_ANSWERS.join(", ");

// A point is identified by its level and its text (whitespace collapsed), never by its index or refs:
// rewording or re-levelling a point asks for a new answer, moving it or editing its refs does not.
export const pointKey = (a: { level: AttentionLevel; text: string }) => `${a.level}\n${a.text.replace(/\s+/g, " ").trim()}`;

// Verdicts that judge the publication: they need an answer to every attention point.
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

// Indices of the manifest's points that have no answer from this participant, given the keys answered now.
export function unanswered(r: Rounds, pid: Uid, m: Manifest | null | undefined, now: Iterable<string> = []): number[] {
  const known = new Set([...answersOf(r, pid).keys(), ...now]);
  return (m?.attention ?? []).flatMap((a, i) => (known.has(pointKey(a)) ? [] : [i]));
}

const waitedOn = (r: Review, p: Participant) => !p.stopped && counted(r, p);

// Each attention point of the manifest with every reviewer's current answer, and the active reviewers who
// have not answered it yet. Shared by the context (owner and reviewer) and the review view.
export function attentionPoints(r: Review, m: Manifest | null | undefined): AttentionPointView[] {
  const reviewers = reviewersOf(r);
  const answers = new Map(reviewers.map((p) => [p.pid, answersOf(r, p.pid)]));
  return (m?.attention ?? []).map((a: ManifestAttention, index) => {
    const key = pointKey(a);
    const given = reviewers.flatMap((p) => {
      const x = answers.get(p.pid)!.get(key);
      return x ? [{ pid: p.pid, name: displayName(r, x.round.author), answer: x.reply.answer, note: x.reply.note ?? null, at: x.round.at, revision: x.round.revision }] : [];
    });
    const missing = reviewers.filter((p) => waitedOn(r, p) && !answers.get(p.pid)!.has(key)).map((p) => ({ pid: p.pid, name: p.name }));
    return { index, level: a.level, text: a.text, refs: a.refs ?? [], answers: given, missing };
  });
}
