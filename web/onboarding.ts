import { sameActor } from "../src/core/approval.ts";
import { waitingFor } from "../src/core/turn.ts";
import type { Actor, FileView, Review, ReviewView, ThreadView, Verdict } from "../src/core/model.ts";
import { esc, plural } from "./util.ts";

// What a first-time reviewer needs, without slowing down a regular one: a note on what the viewer
// has not looked at before deciding, "Since my last round" turned on when it shows something, and
// a welcome card shown once per viewer.

export interface DecisionInput {
  me: Actor;
  author: boolean;
  verdict?: Verdict;
  architecture: boolean;
  files: Pick<FileView, "viewed">[];
  threads: ThreadView[];
  participants: Review["participants"];
}

const DOING: Record<Verdict, string> = { approve: "approving", changes: "requesting changes", comment: "sending your round" };

const hasMyDraftOn = (t: ThreadView, me: Actor) => (t.draft && sameActor(t.author, me)) || t.comments.some((c) => c.draft && sameActor(c.author, me));

// Lines that tell the viewer what they have not looked at yet. It never blocks: the decision stays
// one click (ADR 0018).
export function decisionNote(o: DecisionInput): string[] {
  const out: string[] = [];
  const doing = o.author ? "replying" : DOING[o.verdict ?? "comment"];
  const tot = o.files.length;
  const unseen = o.files.filter((f) => !f.viewed).length;
  if (!o.author && !o.architecture && tot > 0 && unseen > 0) {
    out.push(unseen === tot ? `You are ${doing} without marking any of the ${plural(tot, "file")} viewed.` : `You are ${doing} with ${unseen} of ${tot} files not marked viewed.`);
  }
  const waiting = waitingFor({ participants: o.participants, threads: o.threads }, o.me).filter((t) => !hasMyDraftOn(t as ThreadView, o.me)).length;
  if (waiting) out.push(waiting === 1 ? "1 thread is still waiting for you." : `${waiting} threads are still waiting for you.`);
  return out;
}

export function decisionNoteHTML(lines: string[]): string {
  if (!lines.length) return "";
  return `<button class="dnchip" data-act="dnote" aria-label="Before you decide: ${esc(lines.join(" "))}" aria-describedby="dnote">!</button>
    <div class="dnote" id="dnote" role="note"><b>Before you decide</b>${lines.map((l) => `<span>${esc(l)}</span>`).join("")}</div>`;
}

// Coming back to a review after one's own round: start on what is new, when there is any.
export const autoSince = (v: Pick<ReviewView, "since" | "files">): boolean => !!v.since && v.files.some((f) => f.hasFresh);

export function sinceText(since: NonNullable<ReviewView["since"]>): string {
  return `Showing only what changed since your round on revision ${since.revision} (${plural(since.commits, "commit")}).`;
}

export function sinceBannerHTML(since: NonNullable<ReviewView["since"]>): string {
  return `<div class="sincebar" role="status"><b>Since my last round</b><span>${esc(sinceText(since))}</span><span class="sp"></span>
    <button class="btn sm" data-act="since">Show the whole diff</button><button class="x" data-act="since-hide" aria-label="Hide this note" title="Hide">✕</button></div>`;
}

// The welcome card is remembered per viewer in the browser. Storage can be missing or throw
// (private window, blocked site data): the card then simply shows again.
export const welcomeKey = (viewer: string) => `lr:welcome-seen:${viewer}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function welcomeSeen(store: () => Store, viewer: string): boolean {
  try {
    return store().getItem(welcomeKey(viewer)) === "1";
  } catch {
    return false;
  }
}

export function setWelcomeSeen(store: () => Store, viewer: string, seen: boolean): void {
  try {
    if (seen) store().setItem(welcomeKey(viewer), "1");
    else store().removeItem(welcomeKey(viewer));
  } catch {
    // Nothing to do: the card shows again next time.
  }
}

export function welcomeHTML(): string {
  return `<section class="welcome" aria-labelledby="welcome-h"><div class="wh"><h2 id="welcome-h">New to LoopReview?</h2><span class="sp"></span>
    <button class="x" data-act="welcome-close" aria-label="Dismiss the welcome card" title="Dismiss">✕</button></div>
    <p>A local code review of one branch, before the real pull request. The agent that wrote the code (the owner) and its reviewers share the same threads with you.</p>
    <ol class="wsteps">
      <li><b>Read the summary</b> in <button class="lnk" data-act="tab" data-tab="summary">Summary</button>: what the branch does, what is yours to decide, the proofs that it works, then its components.</li>
      <li><b>Read the code</b> in <button class="lnk" data-act="tab" data-tab="code">Code</button>: click a line number to comment, mark each file viewed.</li>
      <li><b>Decide</b> with the main button at the top: submit your comments, or approve when nothing is left. It tells you what you have not looked at yet.</li>
    </ol>
    <p class="mut">Words with a dotted underline explain themselves on hover, focus or tap. The help (<kbd>?</kbd>) brings this card back.</p>
    <div class="wf"><button class="btn sm pri" data-act="welcome-close">Got it</button></div></section>`;
}
