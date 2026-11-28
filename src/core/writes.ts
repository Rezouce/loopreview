import type { Agents, OwnerPublishResult, ReviewerPublishResult } from "./agents.ts";
import { atRoundLimit, lastPublication, ownerOf, pendingReviewers, reviewedLatest, reviewerInfos } from "./approval.ts";
import type { Events, Produced } from "./dispatch.ts";
import type { KeyRef } from "./keys.ts";
import type { Actor, Review, Round, Uid } from "./model.ts";
import type { Reviews, SubmitInput } from "./reviews.ts";
import { Share, type SyncReport } from "./share.ts";

const events = (review: number, ...send: Produced[]): Events => ({ review, send });

export function publish(
  agents: Agents,
  ref: KeyRef,
  payload: unknown,
  baseDir: string,
  opts: { branch?: string } = {},
): (OwnerPublishResult | ReviewerPublishResult) & { events: Events } {
  const res = agents.publish(ref, payload, baseDir, opts);
  return { ...res, events: events(res.review.id, { event: "round", round: res.round }) };
}

export function stopReviewing(agents: Agents, ref: KeyRef): { ref: KeyRef; events: Events } {
  const after = agents.stopReviewing(ref);
  return { ref: after, events: events(after.review.id, { event: "stopped", pid: after.participant.pid }) };
}

export function close(agents: Agents, ref: KeyRef, undo: boolean): { review: Review; events: Events } {
  const review = agents.close(ref, undo);
  return { review, events: events(review.id, { event: undo ? "reopened" : "closed", by: ref.participant.name }) };
}

export function setState(reviews: Reviews, id: number, state: Review["state"], by: string): { review: Review; events: Events } {
  const before = reviews.get(id);
  if (before.state === state) return { review: before, events: events(id) };
  const review = reviews.setState(id, state);
  return { review, events: events(id, { event: state === "closed" ? "closed" : "reopened", by }) };
}

export function update(
  reviews: Reviews,
  id: number,
  patch: { title?: string; description?: string; maxRounds?: number },
  by: string,
): { review: Review; events: Events } {
  const before = reviews.get(id);
  const review = reviews.update(id, patch);
  if (review.state !== "open" || review.maxRounds <= before.maxRounds) return { review, events: events(id) };
  return { review, events: events(id, roundsEvent(before.maxRounds, review, [], by)) };
}

/** The reviewers to ask again: kept, at the old limit, and without a round on the latest publication. */
function roundsEvent(oldMax: number, after: Review, removed: Uid[], by?: string): Produced {
  const waiting = pendingReviewers(reviewerInfos(after)).filter((x) => atRoundLimit(x, oldMax) && !reviewedLatest(after, x.pid));
  return { event: "rounds", ...(by ? { by } : {}), maxRounds: after.maxRounds, reviewers: waiting.map((x) => x.pid), removed };
}

export function raiseRounds(reviews: Reviews, id: number, maxRounds: number, keep: Uid[], by: string): { review: Review; events: Events } {
  const oldMax = reviews.get(id).maxRounds;
  const { review, removed } = reviews.raiseRounds(id, maxRounds, keep);
  return { review, events: events(id, roundsEvent(oldMax, review, removed, by)) };
}

export function submit(reviews: Reviews, id: number, actor: Actor, input: SubmitInput): { round: Round; events: Events } {
  const round = reviews.submit(id, actor, input);
  return { round, events: events(id, { event: "round", round }) };
}

export function approve(reviews: Reviews, id: number, actor: Actor, publication: Uid, body: string, createPrWhenReady = false): { round: Round; events: Events } {
  const round = reviews.approve(id, actor, publication, body, createPrWhenReady);
  return { round, events: events(id, { event: "round", round }) };
}

export function relaunch(reviews: Reviews, id: number, by: string): { review: Review; events: Events } {
  const review = reviews.relaunch(id);
  return { review, events: events(id, { event: "relaunched", by, at: review.relaunchedAt! }) };
}

export type Marks = Map<Uid, { rounds: Set<Uid>; stopped: Set<Uid>; relaunchedAt: string | null; maxRounds: number }>;

export function marks(list: Review[]): Marks {
  return new Map(
    list.map((r) => [
      r.uid,
      {
        rounds: new Set(r.rounds.map((x) => x.uid)),
        stopped: new Set(r.participants.filter((p) => p.stopped).map((p) => p.pid)),
        relaunchedAt: r.relaunchedAt ?? null,
        maxRounds: r.maxRounds,
      },
    ]),
  );
}

export function importEvents(before: Marks, after: Review[]): Events[] {
  return after.map((r) => {
    const known = before.get(r.uid);
    const fresh = r.rounds.filter((x) => !known?.rounds.has(x.uid));
    const owner = ownerOf(r);
    const pubs = fresh.filter((x) => x.role === "author" && owner && x.author.pid === owner.pid);
    const send: Produced[] = [
      ...fresh.filter((x) => x.role === "reviewer").map((round): Produced => ({ event: "round", round })),
      ...r.participants
        .filter((p) => p.stopped && p.stopped.reason !== "relaunched" && p.stopped.reason !== "removed" && !known?.stopped.has(p.pid))
        .map((p): Produced => (p.stopped!.reason === "unreachable" ? { event: "unreachable", pid: p.pid } : { event: "stopped", pid: p.pid })),
    ];
    if (r.state === "open" && r.relaunchedAt && r.relaunchedAt !== known?.relaunchedAt) send.push({ event: "relaunched", at: r.relaunchedAt });
    if (known && r.state === "open" && r.maxRounds > known.maxRounds) {
      const removed = r.participants.filter((p) => p.stopped?.reason === "removed" && !known.stopped.has(p.pid)).map((p) => p.pid);
      send.push(roundsEvent(known.maxRounds, r, removed));
    }
    const last = pubs.at(-1);
    const sent = last && r.state === "open" && last.uid === lastPublication(r)?.uid ? last : null;
    if (sent) send.unshift({ event: "publication", round: sent });
    return { review: r.id, send, received: pubs.filter((x) => x !== sent).map((x) => x.uid), imported: true };
  });
}

export function sync(reviews: Reviews, opts: { remote?: string } = {}): { report: SyncReport; events: Events[] } {
  const before = marks(reviews.store.list());
  const report = new Share(reviews).sync(opts);
  reviews.pruneAllImages();
  return { report, events: importEvents(before, reviews.store.list()) };
}
