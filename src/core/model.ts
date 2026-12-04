// The data of an evaluation, shared by the CLI, the server and the web UI (no Node imports here).

/** An error lr explains to the user: printed as it is, with no stack. */
export class LrError extends Error {}

/** The type of a page's data element when it holds the evaluation gzipped, in base64 (the page and its script read it). */
export const GZIP_TYPE = "application/gzip+base64";

/** A criterion's id: the name of its file (bugs.md is "bugs"). */
export type CriterionId = string;

export interface Criterion {
  id: CriterionId;
  /** Short label for chips and tiles. */
  name: string;
  /** The question the agent answers, shown in the UI too. */
  question: string;
  /** What the agent looks at and how it scores. */
  guide: string;
  /** The kinds of manifest items an agent on this criterion scores (the proofs, the risks…). */
  judges: ContextKind[];
}

/** Does the job: LoopReview's own check, apart from the criteria, and run before them. */
export const JOB = "job";

/**
 * Does the job checks the result only: that the change does what the task asks and that the
 * owner's proofs and changes say true. It scores no part of the code and reports no finding: its
 * verdict is on the What it does tab, and the other criteria wait for it.
 */
export const JOB_CRITERION: Criterion = {
  id: JOB,
  name: "Does the job",
  judges: ["task", "proof", "check", "change"],
  question: "Does the change give the result the task asks for, and do the owner's proofs show it?",
  guide: `Judge the result, not the code. Other reviewers judge the code's quality, its approach, its bugs, its regressions, its security and its tests: say nothing of these.
- For each point of the task (task:<n>), find what the change does for it and check that the result is the one asked for. Run it when the harness lets you (the CLI, a script, the page, a test you write in your checkout). A point the change does not meet scores low; one it meets in full scores 10.
- Replay each proof: run the test on the base and on the branch, run the command, compare the screenshots with the code. A proof that does not show what its claim says, or whose output you cannot get, scores low.
- For each change the owner lists, check that the code does what its sentence says and that a user who has not seen the code understands it: a sentence the code does not bear out, or that such a user cannot follow, scores low.
- The overall score says whether the task is done: 9 or 10 when every point is met and proved; lower as soon as one is not.`,
};

/** LoopReview's criteria, where no criteria folder exists (lr criteria init writes them out). */
export const DEFAULT_CRITERIA: Criterion[] = [
  {
    id: "quality",
    name: "Code quality",
    judges: ["change", "diagram", "note", "file"],
    question: "Is the code understandable, well structured and in line with best practices?",
    guide: `Read the changed code as its next maintainer.
- Names say what things are; functions do one thing and stay short; comments explain why, not what.
- Responsibilities sit in the right module; no duplication of code that already exists in the project (search for it); coupling stays low.
- The change follows the conventions of the project (read neighbouring files) and the best practices of its language and framework.
- Run the project's linters and type checker when it has them.
- Do not score a part low for a style nit alone.`,
  },
  {
    id: "approach",
    name: "Best approach",
    judges: ["change", "diagram", "note", "file"],
    question: "Is this the best implementation we could have made?",
    guide: `Ask whether a simpler, more robust or more efficient way reaches the same result.
- Search the project and its dependencies for a helper, a library or a pattern that already does the job.
- Look at the data structures, the algorithms and their cost on realistic sizes; the number of moving parts; what the design makes hard later.
- Judge the choices the owner explains in its changes: is the choice right, and does the reason hold?
- A part scores low only when a clearly better approach exists: name it, and say what it gains.`,
  },
  {
    id: "bugs",
    name: "No new bugs",
    judges: ["risk", "note", "file"],
    question: "Does the change introduce bugs?",
    guide: `Hunt for inputs and situations where the new code misbehaves.
- Trace the data through each changed function: empty, null, huge, negative, duplicated, unicode, concurrent, failing dependencies.
- Check conditions and boundaries (off-by-one, inclusive/exclusive), error handling, resource cleanup, async ordering and races, types and units.
- When you suspect a bug, prove it: write a quick test or script in your checkout and run it. Say what you ran and what it printed.
- A part scores low when it is likely to misbehave for a realistic input.`,
  },
  {
    id: "regressions",
    name: "No regressions",
    judges: ["check", "risk", "note", "file"],
    question: "Does the change break something that used to work?",
    guide: `Look for what worked on the base and may not work any more.
- Find every caller and user of what changed (search the repository): changed signatures, behaviour, defaults, removed code, data formats, configuration, CLI flags, routes.
- Run the project's whole test suite and its build; compare with the base when something fails (git stash, or a second worktree of the base).
- A removal the task asks for is not a regression; an unasked one is.
- A part scores low when existing behaviour is likely to break.`,
  },
  {
    id: "security",
    name: "Security",
    judges: ["risk", "note", "file"],
    question: "Does the change introduce security holes?",
    guide: `Look at every place where data the code does not control comes in or goes out.
- Injection (SQL, shell, HTML, paths), missing authorization or validation, secrets in code or logs, unsafe deserialization, SSRF, weak crypto, risky new dependencies, unsafe defaults.
- Follow untrusted input from where it enters to where it is used; try a malicious value when you can run the code.
- A part with no security impact scores 10.`,
  },
  {
    id: "tests",
    name: "Tested",
    judges: ["check", "note", "file"],
    question: "Is the change covered by meaningful tests?",
    guide: `Check that the tests would catch the change breaking.
- For each part, find the tests that exercise it (search by name, run the suite with coverage when the project supports it, e.g. vitest --coverage, pytest --cov, go test -cover).
- New behaviour needs tests of its main path, its edge cases and its error paths; a bug fix needs a test that fails without the fix.
- A test must assert something that matters: a test that would still pass with the code broken counts as missing.
- Score each part by how well tests cover it: an untested part with logic scores low, plain wiring or text needs little. Missing tests for the change as a whole are findings with part null.`,
  },
];


export type RunnerId = "claude" | "codex";
export const RUNNERS: { id: RunnerId; name: string }[] = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
];

/** The reasoning levels of each runner's models. */
export const EFFORTS: Record<RunnerId, string[]> = {
  claude: ["low", "medium", "high", "xhigh", "max"],
  codex: ["minimal", "low", "medium", "high", "xhigh"],
};

/** A reviewer of an evaluation, as the user chose it: the owner launches it as a subagent. */
export interface AgentSpec {
  id: string;
  runner: RunnerId;
  /** The model it runs on; null for the runner's default. */
  model: string | null;
  /** Its reasoning level; null for the runner's default. */
  effort?: string | null;
  criteria: CriterionId[];
}

/** A reviewer waits until it hands in its result with lr submit. */
export type AgentStatus = "waiting" | "done";

export interface CriterionSummary {
  criterion: CriterionId;
  score: number;
  summary: string;
}

export interface PartScore {
  criterion: CriterionId;
  score: number;
  note: string;
}

export interface Finding {
  /** The part it is in, or null for a finding about the change as a whole (missing tests, a missing case…). */
  part: string | null;
  criterion: CriterionId;
  score: number;
  /** Lines of the new version (or of the old one for a part that only removes lines) it points at. */
  lineStart: number | null;
  lineEnd: number | null;
  /** A short title: the problem in a few words. */
  title: string;
  /** What goes wrong, in which case. */
  detail: string;
  /** What to do instead, in a sentence or two ("" in results of before it was asked). */
  fix: string;
}

/**
 * A finding's id, stable across rounds: `<evaluation>.<agent>.<n>`, n counting the agent's findings
 * from 1 (e.g. 4.a2.3).
 */
export const FINDING_ID = /^\d+\.a\d+\.\d+$/;
export const findingId = (evaluation: number, agent: string, index: number) => `${evaluation}.${agent}.${index + 1}`;

/**
 * A reviewer's verdict on an owner's response: on a fix, whether it holds (fixed / not_fixed); on
 * a dispute, whether the reviewer agrees with the owner (agree / disagree). The user settles the
 * disputes.
 */
export const VERDICTS = { fixed: ["fixed", "not_fixed"], disputed: ["agree", "disagree"] } as const;
export type Verdict = (typeof VERDICTS)[ResponseStatus][number];

export interface ResponseVerdict {
  finding: string;
  criterion: CriterionId;
  verdict: Verdict;
  note: string;
}

/** What an agent returns: its overall view per criterion, a score per part and criterion, and findings. */
export interface AgentResult {
  summary: CriterionSummary[];
  parts: { part: string; scores: PartScore[] }[];
  findings: Finding[];
  /** Scores of the manifest's items (absent from results of before the manifest). */
  context?: ContextScore[];
  /** Its verdicts on the owner's responses to the earlier findings of its criteria. */
  verdicts?: ResponseVerdict[];
}

/** What a reviewer handed in, kept in its own file so that reviewers never write the same file. */
export interface AgentRun {
  status: AgentStatus;
  submittedAt: string | null;
  result: AgentResult | null;
}

export interface EvaluationSpec {
  id: number;
  base: string;
  head: string;
  baseSha: string;
  headSha: string;
  intent: string;
  createdAt: string;
  createdBy: string;
  agents: AgentSpec[];
  /** The criteria it was prepared with, as they were then. */
  criteria: Criterion[];
  /** What the owner provided besides the code, its files stored with the evaluation. */
  manifest?: Manifest | null;
  /** The evaluation of the previous round of this branch, whose findings the owner answered. */
  previous?: number | null;
  /** The owner's responses to the points left by the previous round, with the points. */
  responses?: OwnerResponse[];
  /** The contestations of earlier rounds the user did not refuse: closed for good. */
  settled?: SettledPoint[];
  /** A fresh analysis: a new round 1 that answers no earlier round, and leaves them behind. */
  fresh?: boolean;
}

export type Agent = AgentSpec & AgentRun;

export interface Evaluation extends EvaluationSpec {
  agents: Agent[];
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

/** A piece of the diff that agents score on its own: a hunk, or a slice of a long one. */
export interface Part {
  id: string;
  path: string;
  lines: DiffLine[];
}

export interface EvalFile {
  path: string;
  oldPath: string;
  status: FileDiff["status"];
  additions: number;
  deletions: number;
  /** Not scored: binary, generated (lockfiles, built files), or deleted (no code left to score). */
  skipped: "binary" | "generated" | "deleted" | null;
  parts: Part[];
}

/** What the evaluation page needs: the evaluation and its diff cut into parts. */
export interface EvaluationView {
  evaluation: Evaluation;
  files: EvalFile[];
  commits: { sha: string; subject: string }[];
  /** The earlier evaluations of the same branch, whose analyses this one's agents received. */
  earlier: EvaluationSummary[];
}

export interface EvaluationSummary {
  id: number;
  base: string;
  head: string;
  headSha: string;
  intent: string;
  createdAt: string;
  /** "draft": prepared by the owner, waiting for a human to choose the agents and start it. */
  status: "draft" | "running" | "done";
  /** The agents' overall score per criterion (the lowest when several agents score one). */
  scores: Partial<Record<CriterionId, number>>;
}

// ---- The manifest: what the owner of the branch provides besides the code ----

export type RiskLevel = "risk" | "unsure" | "breaking";
export type ChangeStatus = "added" | "modified" | "removed" | "unchanged";
export type DiagramKind = "data" | "flow" | "states";
export type FlowNodeType = "step" | "decision" | "external" | "human";
export type FlowEdgeType = "next" | "branch" | "back";


/** What could go wrong with a change, said on that change. */
export interface ManifestRisk {
  level: RiskLevel;
  text: string;
}

/** The task at a glance: one sentence, a few points, and a picture when one says it better (a mockup). */
export interface ManifestTask {
  goal: string;
  points: string[];
  /** A media id. */
  media: string | null;
}

export interface ProofRun {
  result: "pass" | "fail";
  output: string;
}

/**
 * A proof: what works, said as the user would say it (claim), what to look at in it (look), and the
 * changes it shows working.
 */
export type ManifestProof = { id: string; claim: string; look: string; proves: string[] } & (
  | { kind: "media"; media: string }
  | { kind: "test"; test: { path: string; name: string }; base: ProofRun | null; head: ProofRun | null }
  | { kind: "command"; command: string; output: string }
);

export interface ManifestCheck {
  name: string;
  command: string;
  result: "pass" | "fail";
  summary: string;
  output: string;
}

/** A screenshot or a video, before and/or after the change. Paths are stored file names once imported. */
export interface ManifestMedia {
  id: string;
  title: string;
  caption: string;
  before: string | null;
  after: string | null;
}

export interface DiagramNode {
  id: string;
  label: string;
  status: ChangeStatus;
  note: string;
  type: FlowNodeType | null;
  initial: boolean;
  final: boolean;
}

export interface DiagramEdge {
  from: string;
  to: string;
  label: string;
  status: ChangeStatus;
  type: FlowEdgeType | null;
}

export interface ManifestDiagram {
  id: string;
  title: string;
  description: string;
  kind: DiagramKind;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

/**
 * One thing the change does, as the owner tells it: a behaviour added, changed or removed, and the
 * choice made for it when there was one to make.
 */
export interface ManifestChange {
  id: string;
  /** What the reader sees now, in one plain sentence. */
  now: string;
  /** What they saw before, when it helps to understand the change. */
  before: string;
  /** Why it is done this way, when there was a choice. */
  why: string;
  kind: "added" | "changed" | "removed";
  /** The files where it happens, relative to the repository. */
  files: string[];
  /** The ways it could have been done, when there was a choice; choice is the one taken. */
  options: string[];
  choice: string | null;
  risk: ManifestRisk | null;
}

/** Anything else that helps to judge the work: a measure, a constraint, a rollout plan… */
export interface ManifestNote {
  id: string;
  title: string;
  text: string;
}

/** A document of any type (a spec, a log, a PDF…). Its path is a stored file name once imported. */
export interface ManifestFile {
  id: string;
  title: string;
  caption: string;
  path: string;
}

/** How the owner answers a point of the previous round: fixed it, or disputes it. */
export type ResponseStatus = "fixed" | "disputed";

export interface ManifestResponse {
  /** The point's finding id (4.a2.3). */
  finding: string;
  status: ResponseStatus;
  /** Fixed: the commit and how the fix was verified. Disputed: the reason, with the evidence. */
  text: string;
}

/** A point of a round as a later round refers to it. */
export interface FindingSnapshot {
  id: string;
  evaluation: number;
  criterion: CriterionId;
  score: number;
  title: string;
  detail: string;
  /** "path:12-14", "path" or "whole change", in the code of its evaluation. */
  where: string;
}

/** An owner's response, as its evaluation stores it: with the point it answers. */
export interface OwnerResponse extends ManifestResponse {
  point: FindingSnapshot;
  /** "C1", "C2"… for a dispute: the user refuses one by its number when asking for the next round. */
  contest: string | null;
  /** Why the point was still open: a finding, a fix the reviewers did not accept, or a contestation the user refused. */
  reason: "finding" | "not_fixed" | "declined";
}

/** A contestation the user did not refuse when asking for the next round: the point is closed. */
export interface SettledPoint {
  /** The evaluation whose page numbered it, and its number there. */
  evaluation: number;
  contest: string;
  point: FindingSnapshot;
  /** The owner's reason. */
  text: string;
}

export interface Manifest {
  version: 1;
  task: ManifestTask | null;
  ticket: string | null;
  /** What the change does, one entry per behaviour, with the choice made and the risk run for it. */
  changes: ManifestChange[];
  /** At least one: what shows at a glance that the change works. Shown first, judged by "Does the job". */
  proofs: ManifestProof[];
  checks: ManifestCheck[];
  media: ManifestMedia[];
  diagrams: ManifestDiagram[];
  notes: ManifestNote[];
  files: ManifestFile[];
  /** From the second round on: one response per point the previous round left open. */
  responses: ManifestResponse[];
  /** The contestations of the previous round ("C2") the user refused; the others are accepted. */
  declined: string[];
}

/** The kinds of manifest items an agent can score, as `<kind>:<id>`. */
export const CONTEXT_KINDS = ["task", "change", "risk", "proof", "check", "diagram", "note", "file"] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];

/** An agent's score of a manifest item: a decision well taken, a proof that shows what it says… */
export interface ContextScore {
  item: string;
  criterion: CriterionId;
  score: number;
  note: string;
}

/** What an earlier evaluation of the same branch found, as the agents of a later one read it. */
export interface PriorEvaluation {
  id: number;
  headSha: string;
  createdAt: string;
  summaries: CriterionSummary[];
  /** Where each point was, in the code of that evaluation: "path:12-14", "path" or "whole change". */
  findings: { id: string; criterion: CriterionId; score: number; title: string; detail: string; where: string }[];
  /** The notes the agents gave the parts they scored below "good". */
  partNotes: { criterion: CriterionId; score: number; note: string; where: string }[];
  /** The agents' scores of the manifest's items. */
  items: { item: string; title: string; criterion: CriterionId; score: number; note: string }[];
}
