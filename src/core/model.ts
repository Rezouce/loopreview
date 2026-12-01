// The data of an evaluation, shared by the CLI, the server and the web UI (no Node imports here).

export class LrError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export type CriterionId = "intent" | "quality" | "approach" | "bugs" | "regressions" | "security";

export interface Criterion {
  id: CriterionId;
  /** Short label for chips and tiles. */
  name: string;
  /** The question the agent answers, shown in the UI too. */
  question: string;
  /** What the agent looks at and how it scores. */
  guide: string;
}

export const CRITERIA: Criterion[] = [
  {
    id: "intent",
    name: "Does the job",
    question: "Does the code do what it is supposed to do?",
    guide:
      "Compare the change with the stated intent (feature, bug fix…). Check that every part of the intent is implemented, that edge cases of the intent are handled, and that nothing unrelated slipped in. A part that does not serve the intent, or serves it wrongly, scores low.",
  },
  {
    id: "quality",
    name: "Code quality",
    question: "Is the code understandable, well structured and in line with best practices?",
    guide:
      "Judge readability (names, size of functions, comments where needed), structure (responsibilities, coupling, duplication, fit with the existing architecture and conventions of the project) and best practices of the language and framework. Do not score a part low for style nits alone.",
  },
  {
    id: "approach",
    name: "Best approach",
    question: "Is this the best implementation we could have made?",
    guide:
      "Look for a simpler, more robust or more efficient way to reach the same result: an existing helper or library in the project, a better data structure, an approach with fewer moving parts. A part scores low when a clearly better approach exists; say which one.",
  },
  {
    id: "bugs",
    name: "No new bugs",
    question: "Does the change introduce bugs?",
    guide:
      "Look for logic errors, wrong conditions, off-by-one errors, unhandled errors and null values, race conditions, resource leaks, wrong types or units. Trace the data through the changed code. A part scores low when it is likely to misbehave for a realistic input.",
  },
  {
    id: "regressions",
    name: "No regressions",
    question: "Does the change break something that used to work?",
    guide:
      "Find the callers and users of what changed (search the repository) and check they still work: changed signatures, behaviour, defaults, removed code, data formats, configuration. Check whether tests cover the change. A part scores low when existing behaviour is likely to break.",
  },
  {
    id: "security",
    name: "Security",
    question: "Does the change introduce security holes?",
    guide:
      "Look for injection (SQL, shell, HTML), missing authorization or validation, secrets in code, unsafe deserialization, path traversal, SSRF, weak crypto, sensitive data in logs, and risky new dependencies. A part with no security impact scores 10.",
  },
];

export const CRITERION_IDS = CRITERIA.map((c) => c.id);
export const criterion = (id: string) => CRITERIA.find((c) => c.id === id);

export type RunnerId = "claude" | "codex";
export const RUNNERS: { id: RunnerId; name: string }[] = [
  { id: "claude", name: "Claude Code" },
  { id: "codex", name: "Codex" },
];

/** One agent of an evaluation, as asked when the evaluation was created. */
export interface AgentSpec {
  id: string;
  runner: RunnerId;
  /** Model passed to the runner (`--model`); null uses the runner's default. */
  model: string | null;
  criteria: CriterionId[];
}

export type AgentStatus = "queued" | "running" | "done" | "failed" | "cancelled";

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
  title: string;
  detail: string;
}

/** What an agent returns: its overall view per criterion, a score per part and criterion, and findings. */
export interface AgentResult {
  summary: CriterionSummary[];
  parts: { part: string; scores: PartScore[] }[];
  findings: Finding[];
  /** Scores of the manifest's items (absent from results of before the manifest). */
  context?: ContextScore[];
}

/** The state of one agent's run, kept in its own file so that runs never write the same file. */
export interface AgentRun {
  status: AgentStatus;
  startedAt: string | null;
  endedAt: string | null;
  /** The process that runs the agent, to tell an interrupted run from a running one. */
  pid: number | null;
  error: string | null;
  costUsd: number | null;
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
  /** What the owner provided besides the code, its files stored with the evaluation. */
  manifest?: Manifest | null;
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
  status: "running" | "done" | "failed";
  /** The agents' overall score per criterion (the lowest when several agents score one). */
  scores: Partial<Record<CriterionId, number>>;
}

// ---- The manifest: what the owner of the branch provides besides the code ----

export type RiskLevel = "risk" | "unsure" | "breaking";
export type ChangeStatus = "added" | "modified" | "removed" | "unchanged";
export type DiagramKind = "data" | "flow" | "states";
export type FlowNodeType = "step" | "decision" | "external" | "human";
export type FlowEdgeType = "next" | "branch" | "back";

export interface ManifestDecision {
  id: string;
  title: string;
  text: string;
  options: string[];
  choice: string | null;
}

export interface ManifestRisk {
  id: string;
  title: string;
  text: string;
  level: RiskLevel;
}

export interface ProofRun {
  result: "pass" | "fail";
  output: string;
}

export type ManifestProof = { id: string; title: string } & (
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

export interface Manifest {
  version: 1;
  task: string;
  ticket: string | null;
  decisions: ManifestDecision[];
  risks: ManifestRisk[];
  /** At least one: what shows at a glance that the change works. Shown first, judged by "Does the job". */
  proofs: ManifestProof[];
  checks: ManifestCheck[];
  media: ManifestMedia[];
  diagrams: ManifestDiagram[];
  notes: ManifestNote[];
  files: ManifestFile[];
}

/** The kinds of manifest items an agent can score, as `<kind>:<id>`. */
export const CONTEXT_KINDS = ["decision", "risk", "proof", "check", "diagram", "note", "file"] as const;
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
  findings: { criterion: CriterionId; score: number; title: string; detail: string; where: string }[];
  /** The notes the agents gave the parts they scored below "good". */
  partNotes: { criterion: CriterionId; score: number; note: string; where: string }[];
  /** The agents' scores of the manifest's items. */
  items: { item: string; title: string; criterion: CriterionId; score: number; note: string }[];
}
