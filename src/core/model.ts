export type Kind = "fix" | "suggest" | "question" | "nit" | "praise";
export const KINDS: Kind[] = ["fix", "suggest", "question", "nit", "praise"];
export const INPUT_KINDS: Kind[] = ["fix", "suggest", "question"];

export type ThreadStatus = "open" | "fixed" | "disputed" | "resolved";
export const THREAD_STATUSES: ThreadStatus[] = ["open", "fixed", "disputed", "resolved"];

export type Verdict = "comment" | "approve" | "changes";
export const VERDICTS: Verdict[] = ["comment", "approve", "changes"];

export type Side = "new" | "old";

export type CommentAction = "fixed" | "dispute" | "resolve" | "reopen";

export interface Actor {
  name: string;
  agent: boolean;
  pid?: Uid;
}

export type ParticipantRole = "owner" | "reviewer";

export type StopReason = "stopped" | "unreachable" | "relaunched" | "removed";

export interface Participant {
  pid: Uid;
  role: ParticipantRole;
  name: string;
  agent: true;
  joinedAt: string;
  knownRelaunch?: string;
  mission?: string;
  stopped?: { at: string; reason: StopReason };
}

export type Notify = { kind: "url"; url: string } | { kind: "cmd"; command: string } | { kind: "owner" };

export interface LocalKey {
  review: Uid;
  pid: Uid;
  notify: Notify;
  delivery: { lastOk: string | null; lastError: string | null; lastErrorAt?: string | null };
  notified?: string[];
  ranFor?: Uid;
  seen?: string;
}

export interface LocalData {
  keys: Record<string, LocalKey>;
}

export interface Revision {
  n: number;
  head: string;
  base: string;
  at: string;
}

export type Uid = string;

export interface Comment {
  id: number;
  uid: Uid;
  author: Actor;
  body: string;
  at: string;
  draft: boolean;
  action?: CommentAction;
  fixedIn?: string;
  suggestion?: string;
  prevStatus?: ThreadStatus;
}

export interface SnippetLine {
  line: number;
  text: string;
}

export type ThreadTarget =
  | { type: "review" }
  | { type: "summary" }
  | { type: "attention"; index: number; text?: string }
  | { type: "media"; id: string }
  | { type: "proof"; id: string }
  | { type: "component"; id: string }
  | { type: "diagram"; id: string }
  | { type: "node"; diagram: string; id: string };
export interface Thread {
  id: number;
  uid: Uid;
  path: string;
  side: Side;
  start: number;
  end: number;
  revision: number;
  sha: string;
  snippet: SnippetLine[];
  kind: Kind;
  status: ThreadStatus;
  draft: boolean;
  author: Actor;
  quote?: string;
  target?: ThreadTarget;
  comments: Comment[];
  createdAt: string;
}

export type RoundScope = "architecture";
export const ROUND_SCOPES: RoundScope[] = ["architecture"];

export interface Round {
  id: number;
  uid: Uid;
  author: Actor;
  role: "author" | "reviewer";
  verdict: Verdict;
  body: string;
  at: string;
  revision: number;
  threadIds: number[];
  commentRefs: [number, number][];
  scope?: RoundScope;
  publication?: Uid;
  attention?: AttentionReply[];
  /** What a reviewer checked and how (see checks.ts); absent on rounds sent before checks existed. */
  checks?: RoundCheck[];
  /** The owner's proofs the reviewer reproduced, or failed to (see proofs.ts); absent before proofs existed. */
  reproduced?: ProofReproduction[];
  /** On a human approval: create the PR once the review is ready. Absent reads as false (ADR 0011). */
  createPrWhenReady?: boolean;
}

// A reviewer's attempt at one of the owner's proofs. `title` is the proof's title at the time: a proof that changed
// since is a different claim, and needs to be reproduced again.
export type ReproductionResult = "reproduced" | "failed";
export const REPRODUCTION_RESULTS: ReproductionResult[] = ["reproduced", "failed"];

export interface ProofReproduction {
  id: string;
  title: string;
  result: ReproductionResult;
  note?: string;
}

// How a reviewer checked something: read the code, ran a command or the tests, drove the UI in a browser, or
// measured (time, memory, size).
export type CheckHow = "read" | "ran" | "browser" | "measured";
export const CHECK_HOWS: CheckHow[] = ["read", "ran", "browser", "measured"];

export interface RoundCheck {
  how: CheckHow;
  what: string;
  result?: string;
}

export type AttentionAnswer = "verified" | "not-verified" | "out-of-scope";
export const ATTENTION_ANSWERS: AttentionAnswer[] = ["verified", "not-verified", "out-of-scope"];

// A reviewer's answer to one attention point, with what identified the point at the time of the answer
// (its kind, level, text and, for a decision, the owner's choice): they identify the point across manifest
// versions (see attention.ts). `kind` is absent for a risk, the kind of every point before kinds existed.
export interface AttentionReply {
  kind?: "decision";
  level?: AttentionLevel;
  text: string;
  choice?: string;
  answer: AttentionAnswer;
  note?: string;
}

export interface AttentionAnswerView {
  pid: Uid;
  name: string;
  answer: AttentionAnswer;
  note: string | null;
  at: string;
  revision: number;
}

export interface AttentionPointView {
  index: number;
  kind: AttentionKind;
  level: AttentionLevel | null;
  text: string;
  options: string[];
  choice: string | null;
  refs: string[];
  /** When the point took its current form (see attention.ts), so a human's acceptance survives other changes. */
  since: string | null;
  answers: AttentionAnswerView[];
  missing: { pid: Uid; name: string }[];
  /**
   * Reviewers who approved or requested changes on the last publication, holding the point, without answering it: their
   * lr did not ask for answers yet (see attention.ts), so the missing answer is not a skipped check.
   */
  unasked: { pid: Uid; name: string }[];
}

export type AttentionLevel = "risk" | "unsure" | "breaking";
export const ATTENTION_LEVELS: AttentionLevel[] = ["risk", "unsure", "breaking"];
export type ChangeStatus = "added" | "modified" | "removed";
export const CHANGE_STATUSES: ChangeStatus[] = ["added", "modified", "removed"];
export type DiagramStatus = ChangeStatus | "unchanged";
export const DIAGRAM_STATUSES: DiagramStatus[] = ["added", "modified", "removed", "unchanged"];

// What an attention point asks of a human: a decision to make, or a risk to check (the default, and the
// kind of every point written before kinds existed). "note" is retired (ADR 0023): an owner's note asked
// nothing, and what it said belongs in the publication message. Old manifests still hold notes, so the
// kind stays readable (ADR 0011), but `lr publish` only accepts ATTENTION_KINDS.
export type AttentionKind = "decision" | "risk" | "note";
export const ATTENTION_KINDS: AttentionKind[] = ["decision", "risk"];

// `level` is required for a risk, optional for a decision and absent from a note. `options` and `choice`
// belong to a decision: the possible answers, and the one the owner picked.
export interface ManifestAttention {
  kind?: AttentionKind;
  level?: AttentionLevel;
  text: string;
  refs?: string[];
  options?: string[];
  choice?: string;
}

export interface ManifestMedia {
  id: string;
  title: string;
  caption?: string;
  before?: string;
  after?: string;
}

// Evidence that the change works (ADR 0032): a before/after (a media item of the manifest), a test that fails on the
// base and passes on the branch, or a command run end to end.
export type ProofKind = "media" | "test" | "command";
export const PROOF_KINDS: ProofKind[] = ["media", "test", "command"];

export type RunResult = "pass" | "fail";
export const RUN_RESULTS: RunResult[] = ["pass", "fail"];

export interface ProofRun {
  result: RunResult;
  output?: string;
}

export interface ManifestProof {
  id: string;
  kind: ProofKind;
  /** What the proof proves, in one line. */
  title: string;
  /** kind "media": the id of a media item of the manifest. */
  media?: string;
  /** kind "test": the test, then how it ran on the base and on the branch. */
  test?: { path: string; name: string };
  base?: ProofRun;
  head?: ProofRun;
  /** kind "command": what was run and its relevant output. */
  command?: string;
  output?: string;
}

/** A project check the owner ran before publishing (typecheck, build, tests). */
export interface ManifestCheck {
  name: string;
  command?: string;
  result: RunResult;
  /** What the line shows in place of the name ("604 tests"). */
  summary?: string;
  output?: string;
}

/** A key file of a component: one path, with what changed in it in one line. */
export interface ComponentKeyFile {
  path: string;
  note: string;
}

/** A glob pattern (a plain path is a follow-on edit), or a key file with its note. */
export type ComponentFile = string | ComponentKeyFile;

// Components are zoomed in three levels (ADR 0031): `summary` is the one sentence of the overview card,
// `changes` the bullets of the expanded card, and the files with a `note` its key files. A manifest written
// before these fields has none of them: its `description` stands in for `summary`, and every file is a
// follow-on edit (ADR 0011).
export interface ManifestComponent {
  id: string;
  name: string;
  status: ChangeStatus;
  description?: string;
  summary?: string;
  changes?: string[];
  files?: ComponentFile[];
  dependsOn?: string[];
  /** Tests, docs, skills…: listed after the main components, under "Supporting". */
  supporting?: boolean;
}

// What a diagram shows (ADR 0033): things and their relations (the default, and every diagram written before
// kinds existed), what happens in what order, or the states something goes through.
export type DiagramKind = "data" | "flow" | "states";
export const DIAGRAM_KINDS: DiagramKind[] = ["data", "flow", "states"];
export type FlowNodeType = "step" | "decision" | "external" | "human";
export const FLOW_NODE_TYPES: FlowNodeType[] = ["step", "decision", "external", "human"];
export type FlowEdgeType = "next" | "branch" | "back";
export const FLOW_EDGE_TYPES: FlowEdgeType[] = ["next", "branch", "back"];

/** A test a diagram part points to, declared under a symbol's `tests`. */
export interface TestRef {
  path: string;
  name: string;
}

/** The proofs and tests that cover a node or an edge, in a code review (ADR 0033). */
export interface DiagramEvidence {
  proofs?: string[];
  tests?: TestRef[];
}

export interface DiagramNode extends DiagramEvidence {
  id: string;
  label?: string;
  status: DiagramStatus;
  component?: string;
  note?: string;
  /** `flow` only. */
  type?: FlowNodeType;
  /** `states` only. */
  initial?: boolean;
  final?: boolean;
}

export interface DiagramEdge extends DiagramEvidence {
  from: string;
  to: string;
  label?: string;
  status: DiagramStatus;
  /** `flow` only. */
  type?: FlowEdgeType;
}

export interface ManifestDiagram {
  id: string;
  title: string;
  description?: string;
  kind?: DiagramKind;
  nodes: DiagramNode[];
  edges?: DiagramEdge[];
}

export interface ManifestTest {
  path: string;
  name: string;
  line: number;
  endLine: number;
  explanation?: string;
}

export interface ManifestSymbol {
  path: string;
  name: string;
  line: number;
  endLine: number;
  summary?: string;
  tests: ManifestTest[];
}

export type ReviewType = "architecture" | "code";
export const REVIEW_TYPES: ReviewType[] = ["architecture", "code"];

export interface Manifest {
  version: 1;
  review?: ReviewType;
  /** What changes for the user, short and without code (ADR 0024). */
  summary?: string;
  /**
   * Retired (ADR 0024): how it was built, in markdown. `lr publish` refuses it, the components say how it is built
   * now. Read in stored manifests (ADR 0011), never shown.
   */
  details?: string;
  attention?: ManifestAttention[];
  media?: ManifestMedia[];
  /** Evidence that the change works, shown first in the Summary's Verification block (ADR 0032). */
  proofs?: ManifestProof[];
  /** The project checks the owner ran (typecheck, build, tests), on one line under the proofs. */
  checks?: ManifestCheck[];
  components?: ManifestComponent[];
  diagrams?: ManifestDiagram[];
  symbols?: ManifestSymbol[];
}

export interface ManifestVersion {
  n: number;
  uid: Uid;
  revision: number;
  at: string;
  author: Actor;
  data: Manifest;
}

export interface PullRequestRef {
  url: string;
  at: string;
}

export interface Review {
  id: number;
  uid: Uid;
  title: string;
  description: string;
  base: string;
  head: string;
  author: Actor;
  state: "open" | "closed";
  maxRounds: number;
  createdAt: string;
  updatedAt: string;
  metaAt?: string;
  shared?: { head: string; base: string };
  revisions: Revision[];
  threads: Thread[];
  rounds: Round[];
  manifests: ManifestVersion[];
  participants: Participant[];
  relaunchedAt?: string;
  /** The user chose not to review: the agents' approval is enough for the PR. */
  autoApprove?: boolean;
  /** The pull request created from the review (lr create-pr or the review page). */
  pr?: PullRequestRef;
  viewed: Record<string, Record<string, string>>;
  nextId: number;
}

export interface ArchitectureState {
  state: "none" | "requested" | "approved" | "changes";
  by: string[];
}

export interface ReviewerInfo {
  pid: Uid;
  name: string;
  state: "active" | StopReason;
  counted: boolean;
  verdict: Verdict | null;
  rounds: number;
  /** Ids of the reviewer's own threads that still block. */
  blocking: number[];
  mission: string | null;
}

export interface ParticipantView {
  pid: Uid;
  role: ParticipantRole;
  name: string;
  joinedAt: string;
  state: "active" | StopReason;
  stoppedAt: string | null;
  counted: boolean;
  verdict: Verdict | null;
  rounds: number;
  mission: string | null;
  here: boolean;
  relayed: boolean;
  lastError: { at: string; error: string } | null;
}

export type ReadinessCode =
  | "closed"
  | "human-changes"
  | "no-reviewer"
  | "stopped"
  | "changes"
  | "waiting"
  | "blocking"
  | "to-verify"
  | "disputed"
  | "architecture"
  | "head-lost"
  | "unpublished"
  | "user";

export interface ReadinessReason {
  code: ReadinessCode;
  text: string;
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
  published: number;
  unpublishedCommits: number;
  publishedHeadLost: boolean;
  branchBehind: boolean;
  round: number;
  maxRounds: number;
  counts: Record<ThreadStatus, number>;
  blocking: number;
  /** Fixed threads of any kind nobody verified yet: they block readiness. */
  toVerify: number;
  approvedBy: string[];
  humanApprover: string | null;
  /** The human approved and asked the owner to create the PR once the review is ready. */
  createPrWhenReady: boolean;
  needsHuman: string | null;
  readyForPr: boolean;
  /** Only the user's approval is missing: the agents are done. */
  awaitingUser: boolean;
  autoApprove: boolean;
  /** The pull request already created from the review: nothing is left to create. */
  pr: PullRequestRef | null;
  notReady: string | null;
  notReadyReasons: ReadinessReason[];
  owner: { pid: Uid; name: string } | null;
  ownerUnreachable: { at: string; error: string } | null;
  reviewers: ReviewerInfo[];
  architecture: ArchitectureState;
  updatedAt: string;
  lastActivity: string | null;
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
  fresh: number[];
  hasFresh: boolean;
}

export interface ThreadPosition {
  side: Side;
  path: string;
  start: number;
  end: number;
  outdated: boolean;
  missing: boolean;
}

export interface ThreadView extends Thread {
  pos: ThreadPosition;
  /** Opened by a reviewer the human removed: it no longer blocks. */
  authorRemoved?: true;
}

export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

export interface LinePosition {
  path: string;
  start: number;
  end: number;
  outdated: boolean;
}

export interface SymbolPosition extends LinePosition {
  tests: LinePosition[];
}

export interface ManifestView {
  current: ManifestVersion;
  versions: number;
  behind: number;
  /** Paths of the current diff that were not in the diff at the manifest's revision. */
  newFiles: string[];
  symbols: SymbolPosition[];
  /** The "path:42" refs of the attention points at their place in the current head (absent from older servers). */
  lines?: Record<string, LinePosition>;
  changedComponents: string[];
}

export interface CodeGroup {
  id: string | null;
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
  manifest: ManifestView | null;
  codeGroups: CodeGroup[] | null;
  hiddenTests: string[];
  participants: ParticipantView[];
  publication: { uid: Uid; n: number; revision: number; review: ReviewType; at: string } | null;
  attention: AttentionPointView[];
}
