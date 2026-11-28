import { sameActor } from "./approval.ts";
import type { Actor, ThreadView } from "./model.ts";

// A decision chosen by the human, at the point's home (ADR 0027).
//
// Picking an option other than the owner's writes a draft thread on the point, sent with the human's next round
// like any draft. Its body names the pick, so the page finds the pick again from the thread alone.
export const CHOICE_PREFIX = "I choose: ";

export const choiceBody = (text: string) => `${CHOICE_PREFIX}${text.trim()}`;

export function parseChoice(body: string | undefined): string | null {
  if (!body?.startsWith(CHOICE_PREFIX)) return null;
  const text = body.slice(CHOICE_PREFIX.length).trim();
  return text || null;
}

type ChoiceThread = Pick<ThreadView, "id" | "draft" | "target" | "author" | "comments"> & { pos?: { missing?: boolean } };

export interface Choice {
  tid: number;
  text: string;
}

/** The viewer's picks on decision `index`: the draft not sent yet, and the latest one they sent. */
export interface Choices {
  draft: Choice | null;
  sent: Choice | null;
}

/**
 * The viewer's choice threads on decision `index`. A thread whose point changed since (missing from the current
 * manifest, see ADR 0019) was a pick on another question: it is left out.
 */
export function viewerChoices(threads: ChoiceThread[], index: number, me: Actor): Choices {
  const out: Choices = { draft: null, sent: null };
  for (const t of threads) {
    if (t.target?.type !== "attention" || t.target.index !== index || t.pos?.missing || !sameActor(t.author, me)) continue;
    const text = parseChoice(t.comments[0]?.body);
    if (!text) continue;
    if (t.draft) out.draft ??= { tid: t.id, text };
    else if (!out.sent || t.id > out.sent.tid) out.sent = { tid: t.id, text };
  }
  return out;
}

/** The viewer's draft that records their pick on decision `index`, if any. */
export const choiceDraft = (threads: ChoiceThread[], index: number, me: Actor) => viewerChoices(threads, index, me).draft;

export type ChoicePlan = { op: "none" } | { op: "create"; body: string } | { op: "edit"; tid: number; body: string } | { op: "delete"; tid: number };

/**
 * What picking `picked` does to the viewer's choice draft. The pick in force is the one they last sent, else the
 * owner's choice: going back to it removes the draft (not acting means agreeing), and picking it with no draft
 * changes nothing. Another option or a free text writes the draft, or rewrites the one there; an empty pick or the
 * pick already drafted changes nothing.
 */
export function choicePlan(c: Choices, picked: string, ownerChoice: string | null): ChoicePlan {
  const text = picked.trim();
  if (!text || text === c.draft?.text) return { op: "none" };
  const base = c.sent?.text ?? ownerChoice?.trim() ?? null;
  if (text === base) return c.draft ? { op: "delete", tid: c.draft.tid } : { op: "none" };
  return c.draft ? { op: "edit", tid: c.draft.tid, body: choiceBody(text) } : { op: "create", body: choiceBody(text) };
}
