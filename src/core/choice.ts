import { sameActor } from "./approval.ts";
import type { Actor, ThreadView } from "./model.ts";

// A decision chosen by the human, at the point's home (ADR 0027).
//
// Picking an option other than the owner's writes a draft thread on the point, sent with the human's next round
// like any draft. Its body names the pick, so the page finds the pick again from the draft alone.
export const CHOICE_PREFIX = "I choose: ";

export const choiceBody = (text: string) => `${CHOICE_PREFIX}${text.trim()}`;

export function parseChoice(body: string | undefined): string | null {
  if (!body?.startsWith(CHOICE_PREFIX)) return null;
  const text = body.slice(CHOICE_PREFIX.length).trim();
  return text || null;
}

/** The viewer's draft that records their pick on decision `index`, if any. */
export function choiceDraft(threads: Pick<ThreadView, "id" | "draft" | "target" | "author" | "comments">[], index: number, me: Actor): { tid: number; text: string } | null {
  for (const t of threads) {
    if (!t.draft || t.target?.type !== "attention" || t.target.index !== index || !sameActor(t.author, me)) continue;
    const text = parseChoice(t.comments[0]?.body);
    if (text) return { tid: t.id, text };
  }
  return null;
}

export type ChoicePlan = { op: "none" } | { op: "create"; body: string } | { op: "edit"; tid: number; body: string } | { op: "delete"; tid: number };

/**
 * What picking `picked` does to the viewer's choice draft. Going back to the owner's choice removes the draft (not
 * acting means agreeing); another option or a free text writes it, or rewrites the one there; an empty pick or the
 * pick already drafted changes nothing.
 */
export function choicePlan(draft: { tid: number; text: string } | null, picked: string, ownerChoice: string | null): ChoicePlan {
  const text = picked.trim();
  if (ownerChoice !== null && text === ownerChoice.trim()) return draft ? { op: "delete", tid: draft.tid } : { op: "none" };
  if (!text || text === draft?.text) return { op: "none" };
  return draft ? { op: "edit", tid: draft.tid, body: choiceBody(text) } : { op: "create", body: choiceBody(text) };
}
