import type { AttentionLevel, Kind, ThreadStatus, Verdict } from "../src/core/model.ts";

// Short definitions of the words a reviewer meets in the UI, shown as tooltips and in the help.
// A term with `glossary` uses the GLOSSARY.md definition word for word (a test checks it), so the
// UI and the glossary never drift apart.
export interface Term {
  label: string;
  text: string;
  glossary?: true;
}

export const TERMS = {
  review: {
    label: "Review",
    glossary: true,
    text: "The review of one branch in LoopReview: its publications, threads, participants and state (open or closed). It has a local number (`#3`) and a uid shared by every machine.",
  },
  owner: { label: "Owner", glossary: true, text: "The agent that writes the code of the branch and drives its review." },
  reviewer: { label: "Reviewer", glossary: true, text: "An agent or a human who reviews the owner's branch." },
  ephemeral: {
    label: "Ephemeral reviewer",
    glossary: true,
    text: "A reviewer the owner starts as a subagent with `--notify owner`: its notifications go to the owner, who relaunches it after each publication.",
  },
  mission: {
    label: "Mission",
    glossary: true,
    text: "What a reviewer is asked to check (read the diff, test the UI, measure performance…), set by the user through the owner and kept with the reviewer across publications.",
  },
  round: {
    label: "Round",
    glossary: true,
    text: "Everything one participant sends in one go (verdict, comments, replies, for a reviewer the answers to the attention points, and for the owner a publication).",
  },
  roundLimit: {
    label: "Round limit",
    glossary: true,
    text: "How many rounds each reviewer can send (3 by default), counted for each reviewer on its own. An approval does not count as a round. A reviewer is asked to review each publication while it has rounds left; the reviewers are not told the limit. The limit never goes down: the human can only raise it, choosing who goes on.",
  },
  check: {
    label: "Check",
    glossary: true,
    text: "One thing a reviewer checked in their round, and how: read the code, ran a command or the tests, drove the UI in a browser, or measured; with the result. The History shows them under the reviewer's round.",
  },
  publication: { label: "Publication", glossary: true, text: "The owner's round: it fixes a revision to review and, optionally, a new manifest." },
  revision: { label: "Revision", glossary: true, text: "The branch head (and its merge-base) frozen by a publication; it is what reviewers read." },
  version: { label: "Version", text: "A state of the branch, numbered each time new commits arrive. Reviewers read the version the owner published last; later commits wait for the next publication." },
  manifest: {
    label: "Manifest",
    glossary: true,
    text: "The owner's description of the branch: summary, attention points, media, proofs, project checks, components, diagrams, symbols and their tests.",
  },
  attention: {
    label: "Attention point",
    glossary: true,
    text: "A point of the manifest the owner raises for the reviewers, of one kind: a decision or a risk (the default). A risk has a level: breaking, risky or unsure. Every reviewer answers decisions and risks: verified, not verified or out of scope.",
  },
  "a-decision": {
    label: "Decision",
    glossary: true,
    text: "An attention point that asks a human to choose: the question, its options and the owner's choice, if any. Reviewers give their view; the human decides, at the point's home, by picking an option or writing their own: a draft thread \"I choose: …\" for the owner. Not picking keeps the owner's choice.",
  },
  component: {
    label: "Component",
    glossary: true,
    text: "A part of the branch declared in the manifest, with the files it covers, one sentence on what it does and its main changes. The Summary shows one card per component, expanded in place on a click, and the Code tab groups files by component.",
  },
  symbol: {
    label: "Symbol",
    glossary: true,
    text: "A function, method or class the branch adds or changes, declared in the manifest with a summary and its tests.",
  },
  thread: {
    label: "Thread",
    glossary: true,
    text: "A discussion anchored to code lines, to a manifest block or to the whole review, with a status (open, fixed, disputed, resolved).",
  },
  general: {
    label: "General thread",
    glossary: true,
    text: "A thread about the whole review rather than a code line or a manifest block, for findings with no known location (a UI bug, a performance problem).",
  },
  open: { label: "Open", glossary: true, text: "The thread is not settled: it waits for the owner's fix or answer, or, once the owner has answered, for the reviewer." },
  fixed: {
    label: "Fixed, to verify",
    glossary: true,
    text: "The owner says the thread is fixed; the reviewer who opened it checks the fix, then resolves or reopens it. Whatever its kind, a fixed thread blocks readiness until it is verified, even after the user's approval; when its author no longer reviews or used its rounds, the human verifies it.",
  },
  disputed: { label: "Disputed", glossary: true, text: "The owner disagrees with the thread; a human decides who is right." },
  resolved: { label: "Resolved", glossary: true, text: "The reviewer who opened the thread is satisfied. It can still be reopened." },
  verdict: { label: "Verdict", glossary: true, text: "A reviewer's judgement on a publication: approve, changes or comment." },
  "architecture-review": {
    label: "Architecture review",
    glossary: true,
    text: "An early review of the manifest alone (components, diagrams), before the code is ready.",
  },
  "v-approve": { label: "Approved", text: "This verdict approves the published version: nothing is left to fix for this reviewer." },
  "v-changes": { label: "Changes requested", text: "This verdict asks the owner to fix at least one thread before approval." },
  "v-comment": { label: "Comments", text: "This verdict only comments: questions or suggestions, nothing that blocks." },
  "k-fix": { label: "To fix", text: "A blocking comment: the review is not ready while it is open or fixed but not verified." },
  "k-suggest": { label: "Suggestion", text: "An idea the owner may take or leave; it does not block." },
  "k-question": { label: "Question", text: "A question for the owner; it does not block." },
  "a-risk": { label: "Risky", text: "The owner thinks this part can break something: read it closely." },
  "a-unsure": { label: "Unsure", text: "The owner is not sure of this choice and wants an opinion." },
  "a-breaking": { label: "Breaking", text: "This change breaks existing behaviour on purpose: check that it is acceptable." },
} satisfies Record<string, Term>;

export type TermKey = keyof typeof TERMS;

export const STATUS_TERM: Record<ThreadStatus, TermKey> = { open: "open", fixed: "fixed", disputed: "disputed", resolved: "resolved" };
export const VERDICT_TERM: Record<Verdict, TermKey> = { approve: "v-approve", changes: "v-changes", comment: "v-comment" };
export const KIND_TERM: Partial<Record<Kind, TermKey>> = { fix: "k-fix", suggest: "k-suggest", question: "k-question" };
export const LEVEL_TERM: Record<AttentionLevel, TermKey> = { risk: "a-risk", unsure: "a-unsure", breaking: "a-breaking" };

export const termText = (k: string): string | null => (Object.hasOwn(TERMS, k) ? TERMS[k as TermKey].text.replace(/`/g, "") : null);

// Attributes that attach a term's tooltip to an element. A plain element becomes focusable so the
// definition is reachable from the keyboard and by a tap; a button already is (`focusable: false`).
export const termAttrs = (k: TermKey | undefined, focusable = true): string =>
  k ? ` data-term="${k}"${focusable ? ' tabindex="0" aria-describedby="lr-tip"' : ' aria-describedby="lr-tip"'}` : "";

// The words listed in the help, in the order a newcomer meets them.
export const HELP_TERMS: TermKey[] = [
  "review", "owner", "reviewer", "ephemeral", "round", "check", "publication", "revision", "manifest", "attention", "a-decision", "component", "symbol",
  "thread", "general", "open", "fixed", "disputed", "resolved", "verdict", "architecture-review",
];
