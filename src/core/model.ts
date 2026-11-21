/** Persisted data and views shared between the CLI, the server and the web UI. */

export type Kind = "fix" | "suggest" | "question" | "nit" | "praise";
/** Readable kinds: "nit" and "praise" are no longer created, but old threads (or a shared repository) can have them. */
export const KINDS: Kind[] = ["fix", "suggest", "question", "nit", "praise"];
/** Kinds that can be given to a new comment. */
export const INPUT_KINDS: Kind[] = ["fix", "suggest", "question"];

export type ThreadStatus = "open" | "fixed" | "disputed" | "resolved";
export const THREAD_STATUSES: ThreadStatus[] = ["open", "fixed", "disputed", "resolved"];

export type Verdict = "comment" | "approve" | "changes";
export const VERDICTS: Verdict[] = ["comment", "approve", "changes"];

export type Side = "new" | "old";

/** Action carried by a thread comment: it changes the thread's status. */
export type CommentAction = "fixed" | "dispute" | "resolve" | "reopen";

export interface Actor {
  name: string;
  agent: boolean;
  /** Agent participant (owner or reviewer): its id, given by `lr`. Absent for a human. */
  pid?: Uid;
}

export type ParticipantRole = "owner" | "reviewer";

/** Why a reviewer stopped: `lr stop-reviewing`, unreachable, or reviewers relaunched by the human. */
export type StopReason = "stopped" | "unreachable" | "relaunched";

/** An agent that takes part in the review. Shared between machines; its keys and contact stay local. */
export interface Participant {
  pid: Uid;
  role: ParticipantRole;
  /** `--name`, otherwise "owner" or "reviewer N" (order of arrival). */
  name: string;
  agent: true;
  joinedAt: string;
  /**
   * Reviewer: the last relaunch its machine knew when it joined (absent: none).
   * It predates a relaunch if that relaunch is more recent than this one, without comparing clocks.
   */
  knownRelaunch?: string;
  /**
   * Reviewer: what the user asked this reviewer to focus on (`--mission`), set once at join. The
   * owner gives it again to the subagent it relaunches. Absent: review the whole branch.
   */
  mission?: string;
  /** A stop is never undone: the key only accepts `lr resume` afterwards. */
  stopped?: { at: string; reason: StopReason };
}

/** How to notify a participant (`--notify`). `owner`: the reviewer's notifications go to the owner. */
export type Notify = { kind: "url"; url: string } | { kind: "cmd"; command: string } | { kind: "owner" };

/** A participant key, in `.git/loopreview/local.json`: never in the review nor in the snapshot. */
export interface LocalKey {
  review: Uid;
  pid: Uid;
  notify: Notify;
  /** Last successful delivery, last failure (cleared on the next success). */
  delivery: { lastOk: string | null; lastError: string | null; lastErrorAt?: string | null };
  /** Events already notified to this participant (round uid, `stopped:<pid>`): never twice. */
  notified?: string[];
  /**
   * Reviewer: uid of the latest owner publication when its key last started a run
   * (`start-reviewing` or `resume`). An ephemeral reviewer that already ran for the latest
   * publication is not to be relaunched again.
   */
  ranFor?: Uid;
}

export interface LocalData {
  keys: Record<string, LocalKey>;
}

/** A state of the reviewed branch. A new revision appears when the branch head moves. */
export interface Revision {
  n: number;
  /** Head commit of the reviewed branch. */
  head: string;
  /** merge-base between the base and the head. */
  base: string;
  at: string;
}

/** Global id (10 base32 characters): the same on every machine, unlike local numbers. */
export type Uid = string;

export interface Comment {
  id: number;
  uid: Uid;
  author: Actor;
  body: string;
  at: string;
  /** Draft: visible only to its author until their round is sent. */
  draft: boolean;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
  /** Thread status before this comment's action: deleting the draft restores it. */
  prevStatus?: ThreadStatus;
}

export interface SnippetLine {
  line: number;
  text: string;
}

/**
 * Target of a thread not on code lines: the whole review (`review`, for a finding with no known
 * code line, such as a UI bug or a performance measure; it always exists), or a manifest block.
 * `attention.index` is the index (from 0) in `manifest.attention`; `attention.text` keeps the text
 * of the point at the time of the thread, so that a deleted or moved point makes the thread
 * "missing" instead of attaching it to another point.
 */
export type ThreadTarget =
  | { type: "review" }
  | { type: "summary" }
  | { type: "attention"; index: number; text?: string }
  | { type: "media"; id: string }
  | { type: "component"; id: string }
  | { type: "node"; diagram: string; id: string };
export type ThreadTargetType = ThreadTarget["type"];
export const TARGET_TYPES: ThreadTargetType[] = ["review", "summary", "attention", "media", "component", "node"];

export interface Thread {
  id: number;
  uid: Uid;
  /** Empty for a targeted thread (`target`), like `sha` and `snippet`; `start` and `end` are then 0. */
  path: string;
  side: Side;
  start: number;
  end: number;
  /** Revision the thread was anchored to. */
  revision: number;
  /** Commit in which `start..end` is valid (head for side=new, merge-base for side=old). */
  sha: string;
  snippet: SnippetLine[];
  kind: Kind;
  status: ThreadStatus;
  draft: boolean;
  author: Actor;
  quote?: string;
  /** Thread on the whole review or on a manifest block (summary, media, component…) instead of code lines. */
  target?: ThreadTarget;
  /** The first comment carries the thread's text. */
  comments: Comment[];
  createdAt: string;
}

/** Scope of a round: absent for a code review, "architecture" for an early review of the manifest. */
export type RoundScope = "architecture";
export const ROUND_SCOPES: RoundScope[] = ["architecture"];

/**
 * A round sent by a participant: publishes its author's drafts in one go. A round of the owner
 * (`role: "author"`, the owner's `author.pid`) is a publication: `revision` is the published
 * revision.
 */
export interface Round {
  id: number;
  uid: Uid;
  author: Actor;
  /** "author" when the branch's owner replies, "reviewer" otherwise. */
  role: "author" | "reviewer";
  verdict: Verdict;
  body: string;
  at: string;
  revision: number;
  threadIds: number[];
  /** Published replies and actions: [threadId, commentId]. */
  commentRefs: [number, number][];
  /** Owner side: architecture review request. Reviewer side: verdict on the architecture. */
  scope?: RoundScope;
  /** Round of a reviewer: uid of the owner publication it reviewed (absent from rounds written before). */
  publication?: Uid;
}

/* ---------- Manifest (lr publish) ---------- */

export type AttentionLevel = "risk" | "unsure" | "breaking";
export const ATTENTION_LEVELS: AttentionLevel[] = ["risk", "unsure", "breaking"];
export type ChangeStatus = "added" | "modified" | "removed";
export const CHANGE_STATUSES: ChangeStatus[] = ["added", "modified", "removed"];
export type DiagramStatus = ChangeStatus | "unchanged";
export const DIAGRAM_STATUSES: DiagramStatus[] = ["added", "modified", "removed", "unchanged"];

export interface ManifestAttention {
  level: AttentionLevel;
  text: string;
  /** Component ids, file paths or `path#Symbol`. */
  refs?: string[];
}

export interface ManifestMedia {
  id: string;
  title: string;
  caption?: string;
  /** Media id (`<sha256-12>.<ext>`) once saved; at least one of the two. */
  before?: string;
  after?: string;
}

export interface ManifestComponent {
  id: string;
  name: string;
  status: ChangeStatus;
  description?: string;
  /** Glob patterns (`*`, `**`, `?`) relative to the repository root. */
  files?: string[];
  /** Manifest components or free names. */
  dependsOn?: string[];
}

export interface DiagramNode {
  id: string;
  label?: string;
  status: DiagramStatus;
  component?: string;
  note?: string;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label?: string;
  /** "unchanged" by default (filled in on save). */
  status: DiagramStatus;
}

export interface ManifestDiagram {
  id: string;
  title: string;
  description?: string;
  nodes: DiagramNode[];
  edges?: DiagramEdge[];
}

export interface ManifestTest {
  path: string;
  name: string;
  line: number;
  /** Defaults to `line` (filled in on save). */
  endLine: number;
  explanation?: string;
}

export interface ManifestSymbol {
  path: string;
  name: string;
  line: number;
  endLine: number;
  summary?: string;
  /** Empty if the symbol has no test (filled in on save). */
  tests: ManifestTest[];
}

/** `architecture`: early review, without symbols; `code`: the branch has at least one commit. */
export type ReviewType = "architecture" | "code";
export const REVIEW_TYPES: ReviewType[] = ["architecture", "code"];

export interface Manifest {
  version: 1;
  /** Required when sending; absent from manifests saved before (read as `code`). */
  review?: ReviewType;
  summary?: string;
  attention?: ManifestAttention[];
  media?: ManifestMedia[];
  components?: ManifestComponent[];
  diagrams?: ManifestDiagram[];
  symbols?: ManifestSymbol[];
}

/** A manifest version: one is never modified, each manifest publication adds one. */
export interface ManifestVersion {
  n: number;
  uid: Uid;
  /** Revision of the review when it was sent: the symbol lines are valid for its head. */
  revision: number;
  at: string;
  author: Actor;
  data: Manifest;
}

export interface Review {
  /** Local number: the same review can be #3 here and #7 elsewhere. */
  id: number;
  /** Global id, the one of refs/loopreview/<uid>. */
  uid: Uid;
  title: string;
  description: string;
  /** Base ref as typed (e.g. main). */
  base: string;
  /** Reviewed ref (e.g. feat/csv-export). */
  head: string;
  author: Actor;
  state: "open" | "closed";
  maxRounds: number;
  createdAt: string;
  updatedAt: string;
  /**
   * Last change of the title, description, state or maxRounds: when two machines are merged, the
   * most recent wins. Absent from old reviews: defaults to createdAt.
   */
  metaAt?: string;
  /**
   * Branches as named at creation, shared in the snapshot. `head` and `base` stay local: they
   * follow a branch rename or `lr publish --branch` on this machine only.
   */
  shared?: { head: string; base: string };
  revisions: Revision[];
  threads: Thread[];
  rounds: Round[];
  /** Manifest versions, the last one is the current one (absent from old reviews: read as []). */
  manifests: ManifestVersion[];
  /** Agents of the review: one owner, reviewers (absent from old reviews: read as []). */
  participants: Participant[];
  /** The human's last "Relaunch reviewers": what came before no longer counts for approval. */
  relaunchedAt?: string;
  /** viewed[name][path] = viewed blob; "viewed" expires when the file changes. */
  viewed: Record<string, Record<string, string>>;
  /**
   * Per participant, the last round from the others that it received (UI) and the last one it
   * handled (received before it sent its own). A round that arrived while it was working therefore
   * stays in its inbox after it sends.
   */
  cursors?: Record<string, { delivered: number; handled: number }>;
  nextId: number;
}

/* ---------- Computed views ---------- */

export interface ArchitectureState {
  state: "none" | "requested" | "approved" | "changes";
  /** Reviewers who approved (state=approved) or requested changes (state=changes). */
  by: string[];
}

/** State of an agent reviewer, with its last verdict on the last publication. */
export interface ReviewerInfo {
  pid: Uid;
  name: string;
  state: "active" | StopReason;
  /** Counts for approval: neither relaunched, nor joined before the last "Relaunch reviewers". */
  counted: boolean;
  /** Last verdict on the last publication (`comment` only if there are only comments). */
  verdict: Verdict | null;
  /** `--mission` given at join (null: the whole branch). */
  mission: string | null;
}

/**
 * A participant as the UI shows it (participants panel). Neither key nor contact: only whether
 * its key is on this machine, and the last delivery failure to it if there is one.
 */
export interface ParticipantView {
  pid: Uid;
  role: ParticipantRole;
  name: string;
  joinedAt: string;
  state: "active" | StopReason;
  stoppedAt: string | null;
  /** Reviewer: counts for approval (always true for the owner). */
  counted: boolean;
  /** Reviewer: last verdict on the last publication (null for the owner). */
  verdict: Verdict | null;
  /** Reviewer: `--mission` given at join (null: none, and always for the owner). */
  mission: string | null;
  /** Its key is on this machine: it is notified from here. Otherwise, through lr sync on its own. */
  here: boolean;
  /** Reviewer with `--notify owner`: its notifications go through the owner. */
  relayed: boolean;
  /** The last notification to it failed (cleared on the next success). */
  lastError: { at: string; error: string } | null;
}

export interface ReviewSummary {
  id: number;
  uid: Uid;
  title: string;
  base: string;
  head: string;
  author: Actor;
  state: Review["state"];
  revision: number;
  /** Revision published by the owner (the last one if there is no owner: review created from the UI). */
  published: number;
  /** Commits between the published head and the branch's current head. */
  unpublishedCommits: number;
  /** The branch no longer contains the published head (reset, rebase): the owner must publish the current state. */
  publishedHeadLost: boolean;
  /** The local branch is behind the published head (nothing is lost: git pull). Blocks create-pr. */
  branchBehind: boolean;
  /** Number of owner publications. */
  round: number;
  maxRounds: number;
  counts: Record<ThreadStatus, number>;
  blocking: number;
  approvedBy: string[];
  needsHuman: string | null;
  readyForPr: boolean;
  /** Why the review is not ready for the PR (null if it is). */
  notReady: string | null;
  owner: { pid: Uid; name: string } | null;
  /** The last notification to the owner failed on this machine (cleared on the next success). */
  ownerUnreachable: { at: string; error: string } | null;
  reviewers: ReviewerInfo[];
  /** Architecture review: the owner's last request, then the reviewers' verdicts after it. */
  architecture: ArchitectureState;
  updatedAt: string;
  lastActivity: string | null;
  /** The reviewed branch no longer exists here and no single local branch contains its last head. */
  branchMissing: boolean;
}

export interface DiffLine {
  t: " " | "+" | "-";
  o: number | null;
  n: number | null;
  text: string;
}

export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  header: string;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  oldPath: string;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  oldBlob: string | null;
  newBlob: string | null;
  additions: number;
  deletions: number;
  hunks: Hunk[];
}

export interface FileView extends FileDiff {
  generated: boolean;
  lineCount: number;
  oldLineCount: number;
  viewed: boolean;
  /** Lines (new side) added or changed since your last round. */
  fresh: number[];
  hasFresh: boolean;
}

export interface ThreadPosition {
  side: Side;
  /** Path of the file in the current revision (different from `path` after a rename). */
  path: string;
  start: number;
  end: number;
  /** The code under the thread has changed since it was anchored. */
  outdated: boolean;
  /** The file is no longer part of the diff. */
  missing: boolean;
}

export interface ThreadView extends Thread {
  pos: ThreadPosition;
}

export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

/** Range of a manifest symbol or test, mapped to the current revision. */
export interface LinePosition {
  path: string;
  start: number;
  end: number;
  /** The code of the range has changed since the manifest was sent. */
  outdated: boolean;
}

export interface SymbolPosition extends LinePosition {
  /** In the order of `symbols[i].tests`. */
  tests: LinePosition[];
}

export interface ManifestView {
  /** Current version (the last one). */
  current: ManifestVersion;
  /** Number of versions sent. */
  versions: number;
  /** Commits between the head of the described revision and the current head. */
  behind: number;
  /** Current positions, in the order of `current.data.symbols`. */
  symbols: SymbolPosition[];
  /** Components with a file changed since the described revision. */
  changedComponents: string[];
}

/** A group of the Code tab in "By component" mode. */
export interface CodeGroup {
  /** Manifest component, or null for "Outside components" (always last). */
  id: string | null;
  /** Paths (new side, old side for a deleted file), in diff order. */
  files: string[];
}

export interface ReviewView {
  me: Actor;
  review: Omit<Review, "threads" | "viewed" | "nextId" | "manifests">;
  summary: ReviewSummary;
  files: FileView[];
  threads: ThreadView[];
  commits: CommitInfo[];
  since: { revision: number; commits: number } | null;
  drafts: number;
  /** Current manifest and what follows from it for the current revision; null without a manifest. */
  manifest: ManifestView | null;
  /**
   * Diff files grouped by component, in the manifest's reading order, then "Outside components".
   * Null without a manifest or without components (by-file view only).
   */
  codeGroups: CodeGroup[] | null;
  /** Test files whose changed lines are all inside declared tests: hidden in the by-component view. */
  hiddenTests: string[];
  /** Owner then reviewers, in order of arrival (empty for a review created from the UI). */
  participants: ParticipantView[];
  /** The owner's last publication: uid (to send back to approve), number, revision, review type (null without an owner). */
  publication: { uid: Uid; n: number; revision: number; review: ReviewType; at: string } | null;
}
