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
  /** The kinds of manifest items an agent on this criterion scores (the verifications, the notes…). */
  judges: ContextKind[];
  /** A finding scored below it blocks the change; at it or above, it is a nitpick the owner may leave. */
  minimum: number;
}

/** A criterion's minimum when its file gives none. */
export const DEFAULT_MINIMUM = 8;

/** Acceptance: LoopReview's own check, apart from the criteria, and run before them. */
export const ACCEPTANCE = "acceptance";

/**
 * Acceptance checks the result only: whether the owner's deviations from the request hold, whether
 * the verifications are the fewest that show the request is met, and whether they pass when it runs them.
 * It scores no part of the code and reports no finding: its verdict is on the Request tab, and the
 * other criteria wait for it.
 */
export const ACCEPTANCE_CRITERION: Criterion = {
  id: ACCEPTANCE,
  name: "Acceptance",
  judges: ["deviation", "coverage", "verification"],
  minimum: 10,
  question: "Does the change do what the request asks, and do the verifications show it working?",
  guide: `Judge the result, not the code. Other reviewers judge the code (its quality, design, bugs, regressions, tests, security…): say nothing of these.
Check only what the branch can show in your checkout: its code, and what it does when run. The rest of the manifest is context that helps understand the request: what happens elsewhere, how the change will be used, what comes after. Read it, but do not score it or ask for proof of it.
- Each deviation the owner declares (deviation:<id>): is it legitimate? It is when the request was wrong or unclear, when the owner found a better way to reach its goal, or when the reason holds for the user. A reason that rests on the requester's agreement ("the user asked for it") holds only with its evidence in \`agreed\` (a link, their words): check that the evidence says so. Without it, list the deviation in \`unconfirmed\` and do not score it: the user confirms it. When the evidence does not say so, score it low and say what is missing. A deviation that drops what the request asks for without such a reason scores low. A gap between the request and the change that the owner did not declare is a deviation too: it lowers the coverage score and the summary.
- The verifications as a whole (coverage:request): first split the request into the smallest things one can check ("the list is sorted worst first", "a point shows its fix"), in \`requirements\`. Then score: 10 only when you saw every one working; what no verification shows scores low: name the verification to add. Are the verifications also the fewest that do it?
- Each verification (verification:<id>): run it as written, in your checkout, and record the run in \`runs\`. It scores 10 when it passes and shows what it says. It scores low when it fails, when it shows less than it says, or when it cannot be run as written (steps missing, a tool it does not name). It also scores low when it shows nothing the request asks, or what another verification already shows: say to remove it.
- The summary says whether the request is met: 9 or 10 when the deviations hold, the verifications cover the request and all pass; lower as soon as one does not.`,
};

/** LoopReview's criteria, where no criteria folder exists (lr criteria init writes them out). */
export const DEFAULT_CRITERIA: Criterion[] = [
  {
    id: "quality",
    name: "Code quality",
    judges: ["note", "file"],
    minimum: 7,
    question: "Is the changed code easy to read and in line with the project's conventions?",
    guide: `Read the changed code as its next maintainer, file by file.
- Names say what things are; functions do one thing and stay short.
- A comment is a last resort. For each comment the change adds, look for a way to do without it: a clearer name, a smaller function, a type, a test that shows the case. When one exists, it is a finding that names it, even when neighbouring files comment as much.
- A comment that says what the code does is a finding: rewrite the code so that it says it itself. Only a reason the code cannot show stays a comment (a constraint, a trade-off, a surprising case), kept short.
- No duplication of code that already exists in the project (search for it).
- The change follows the conventions of the project (read neighbouring files) and the best practices of its language and framework.
- Run the project's linters and type checker when it has them.
- Below 7 only when the code will lead its next maintainer into a bug: two copies of one rule that already differ, a name that says the opposite of what the code does. A comment the code could do without, a name to sharpen, a blank line: 8 or 9.`,
  },
  {
    id: "architecture",
    name: "Architecture",
    judges: ["diagram", "note", "file"],
    minimum: 7,
    question: "Does the code sit in the right place, with dependencies in the right direction?",
    guide: `Judge where the change puts things, and what depends on what.
- Learn how the project is organised before judging: its folders, the modules around the change, its design docs and decision records, the manifest's diagrams.
- Each new piece of code sits in the module whose job it is. A module does not take on a second job.
- Dependencies follow the project's layers: the core does not import the interface, a library does not import the app. No cycle appears between modules.
- Each concern the project already handles one way (errors, configuration, storage, commands) is handled the same way here, or the manifest says why not. A second pattern for one concern scores low.
- A module exposes what its callers need, not its internals.
- Below 7 only for a dependency in the wrong direction or a second pattern for a concern the project already handles. A helper in the wrong module: 8 or 9. Say where the code should go.`,
  },
  {
    id: "approach",
    name: "Best approach",
    judges: ["diagram", "note", "file"],
    minimum: 7,
    question: "Could a simpler way reach the same result?",
    guide: `Ask whether a simpler or more robust way reaches the same result.
- Search the project and its dependencies for a helper, a library or a pattern that already does the job. A new dependency must earn its place: could the project's code or an existing dependency do the job?
- Count the moving parts: each one the change adds must be needed.
- Could less reach the same result: fewer lines, fewer parts, something removed rather than added? This holds for code and for text alike (docs, prompts, skills).
- Below 7 only when a clearly better way removes a whole moving part or a class of bugs: name it and what it gains. A shorter way to write the same thing: 8 or 9.`,
  },
  {
    id: "bugs",
    name: "No new bugs",
    judges: ["note", "file"],
    minimum: 8,
    question: "Does the new code misbehave for some input or failure?",
    guide: `Hunt for inputs and situations where the new code misbehaves.
- Trace the data through each changed function: empty, null, huge, negative, duplicated, unicode, concurrent, failing dependencies.
- Text that a program or an agent carries out (a prompt, a skill, a guide, a configuration) is code: follow what it makes its reader do where it runs, and look for where that goes wrong. Follow it into the code of the tool it drives, even outside the diff: the commands it has its reader run, and what they do with what it hands them.
- Check conditions and boundaries (off-by-one, inclusive/exclusive), async ordering and races, types and units.
- Follow each error path: when a call fails, the code reports it, frees what it opened, leaves no half-written state, and exits with the right code.
- When you suspect a bug, prove it: write a quick test or script in your checkout and run it. Say what you ran and what it printed.
- Below 8 only when an input or situation the code meets in normal use triggers it: name that input. A case that needs a malformed or unusual input (a typo in an agent's output, a file name with a line break, a path named HEAD) is 8 or 9, even when it truly breaks.`,
  },
  {
    id: "regressions",
    name: "No regressions",
    judges: ["note", "file"],
    minimum: 8,
    question: "Does the change break something that used to work, inside or outside the repository?",
    guide: `Look for what worked on the base and may not work any more, for users inside the repository and outside it.
- Inside: find every caller of what changed (search the repository): signatures, behaviour, defaults, removed code. Run the whole test suite and the build. When something fails, check out the base commit in your checkout, detached (git checkout --detach with the commit id your instructions give for the base, not the base branch, whose tip may have moved), install again when its dependencies differ, build, and run it again, to tell a regression from an old failure. Then do the same to come back to the head.
- Outside: some users are not in the repository, so a search finds none. A changed thing has such users when it is documented (README, help, changelog), exported by the package's entry point, read from outside (command-line arguments, environment variables, configuration files), written to disk or a database and read back later, or served over the network (routes, messages, webhooks). Changing one is a regression unless the request asks for it or the manifest declares it.
- Stored data: what the base wrote, the new code must still read. A schema or format change needs a migration: check that it loses no data and, when the project undoes migrations, that it can be undone. When the project runs several versions at once during a deploy, check that the base's code still works on the new schema.
- A removal the request asks for is not a regression; an unasked one is.
- Below 8 only when something users of the base rely on in normal use breaks: name who and how. What depends on a rare setup (a git option few set, a symlink turned into a file, a file name with a leading space) is 8 or 9. A break the repository's rules accept (its CLAUDE.md, a declared deviation) is no finding.`,
  },
  {
    id: "tests",
    name: "Tested",
    judges: ["note", "file"],
    minimum: 7,
    question: "Would a test fail if someone broke this change?",
    guide: `Judge the tests, not the code: would they catch this change breaking?
- Find the tests that exercise each change: search by name, run the suite with coverage when the project supports it.
- Prove it by mutation. On each change with logic, break one thing at a time, riskiest first: invert a condition, move a boundary, remove a call, return early. Use the project's mutation tool when it has one, whatever it is (Stryker, Infection, mutmut, cargo-mutants…), limited to the changed files and lines. By hand, run after each mutation only the test files that cover the line you mutated, never the whole suite: the whole suite runs once, before the first mutation. Undo every mutation before you finish.
- A mutation no test catches is a finding: say what you changed and the test that would catch it.
- Each behaviour is tested at the right level: logic in unit tests, the wiring between modules in integration tests, a user flow end to end when the project has such tests. A flow tested only through mocks of the project's own modules counts as untested.
- New behaviour needs its main path, its edge cases and its error paths. A bug fix needs a test that fails without the fix: revert the fix in your checkout and run it.
- Below 7 only when a surviving mutation in logic that decides what users see or keep (a score, a placement, a refusal) breaks its main path or its error path. A missing edge case, a display detail, a message: 7 to 9. A missing test with no line to point at is a finding with file null.`,
  },
  {
    id: "security",
    name: "Security",
    judges: ["note", "file"],
    minimum: 10,
    question: "Does the change open a security, privacy or supply-chain risk?",
    guide: `Look at every place where data the code does not control comes in or goes out.
- Injection (SQL, shell, HTML, paths), missing authorization or validation, secrets in code or logs, unsafe deserialization, SSRF, weak crypto, unsafe defaults.
- Follow untrusted input from where it enters to where it is used; try a malicious value when you can run the code.
- Personal data: none written to logs, sent to a third party or kept longer than the feature needs.
- New dependencies: maintained, from a trusted source, pinned the way the project pins, with a licence the project can use. Read their install scripts.
- Report only a risk you can show: an input that reaches a place it should not, a secret or personal data that leaks. A hardening idea with no way in is no finding.`,
  },
  {
    id: "performance",
    name: "Performance",
    judges: ["note", "file"],
    minimum: 7,
    question: "Does the change stay fast and light at realistic sizes?",
    guide: `Find what the change puts on a path that runs often or on large data, and measure it.
- Estimate the sizes it meets in real use, from the manifest's notes, the project's fixtures or its docs. When nothing says, assume ten times the test data.
- Look for work that grows faster than the input: a loop inside a loop, a query or a file read per item, a whole file or table loaded to use part of it, a cache that never empties.
- Look at what runs at startup or on each request, and at memory, disk and network use, not only time.
- When you suspect a slowdown, measure it: time the base commit (git checkout --detach with the commit id your instructions give for the base) and the head on the same input in your checkout, installing again when the dependencies differ and building each before you time it. Say what you ran and the numbers.
- Below 7 only with a measure at a realistic size: say the numbers on base and head. A slowdown you only suspect: 8 or 9.`,
  },
  {
    id: "ux",
    name: "UX and accessibility",
    judges: ["note", "file"],
    minimum: 8,
    question: "Can every user understand and use what the change shows them, errors included?",
    guide: `Use what the change shows to people: a screen, a command's output, a message.
- Run it in your checkout. For a screen, open it with a browser tool and try it with the keyboard alone, at phone width, in dark mode when the project has one, and with empty, long and failing data.
- Each label, message and output says what happened and what to do next, in the user's words, not the code's. An error message names the problem and the way out.
- Accessibility: every control is reachable and labelled, focus is visible, contrast meets WCAG AA, images have a text alternative, nothing relies on colour alone.
- The change behaves like the rest of the interface: same words, same patterns, same place for the same action.
- Below 8 only when a user is lost, blocked or misled in a normal flow: say who and where. Wording polish, a plural, a message only a malformed agent output can trigger: 8 or 9.`,
  },
  {
    id: "docs",
    name: "Docs in sync",
    judges: ["note", "file"],
    minimum: 7,
    question: "Do the docs still describe what the code does?",
    guide: `Compare what the docs say with what the code now does.
- Find every doc that mentions what changed (search by name, flag, command, option): README, help text, docs folder, changelog, glossary, decision records, code comments, examples.
- Each statement there still holds: names, defaults, steps, outputs, examples. Run an example when you can.
- A new behaviour that users or the next developer need to know is documented where they would look.
- The docs the change writes say what the code does, no more: no promised feature, no stale option.
- Below 7 only when a doc that users or reviewers follow now says something false, or a behaviour they need is documented nowhere. A code comment gone stale, a sentence to complete: 8 or 9. A doc outside the diff is reported with its file.`,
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

/** A small model or a low reasoning level: such a reviewer tends to miss points, one round after another. */
export const weakAgent = (a: Pick<AgentSpec, "model" | "effort">) => /haiku|mini|nano|flash|small/i.test(a.model ?? "") || a.effort === "minimal" || a.effort === "low";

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

/** The version of a file that a reviewer's line numbers count in: the base the change starts from, or its head. */
export const LINE_VERSIONS = ["base", "head"] as const;
export type LineVersion = (typeof LINE_VERSIONS)[number];

/** Where a reviewer says a problem is: a file of the repository and lines in one version of it. */
export interface Place {
  /** The file, from the root of the repository, by its name in the version its lines count in; null for the change as a whole (a missing test). */
  path: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  /** Null when no line is given. */
  version: LineVersion | null;
}

/** The change as a whole. */
export const NO_PLACE: Place = { path: null, lineStart: null, lineEnd: null, version: null };

export interface Finding extends Place {
  criterion: CriterionId;
  score: number;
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
/** A point Acceptance leaves is one of its items scored below 10, named by the item (coverage:request). */
export const ACCEPTANCE_POINT = /^(deviation|coverage|verification):[\w.-]+$/;
export const findingId =(evaluation: number, agent: string, index: number) => `${evaluation}.${agent}.${index + 1}`;

/**
 * A reviewer's verdict on an owner's response: on a fix, made as proposed or another way, whether
 * the problem is gone (fixed / not_fixed); on a dispute of the problem, whether the reviewer agrees
 * (agree / disagree). A disagreement goes on to the next round, until they agree or the user settles it.
 */
export const VERDICTS = { fixed: ["fixed", "not_fixed"], other_fix: ["fixed", "not_fixed"], disputed: ["agree", "disagree"] } as const;
export type Verdict = (typeof VERDICTS)[ResponseStatus][number];

export interface ResponseVerdict {
  finding: string;
  criterion: CriterionId;
  verdict: Verdict;
  note: string;
  /** On a fix not accepted, where the problem still is in this round's code. */
  place?: Place;
}

/** What an agent returns: its overall view per criterion, and the problems it found. */
export interface AgentResult {
  summary: CriterionSummary[];
  findings: Finding[];
  /** Scores of the manifest's items (absent from results of before the manifest). */
  context?: ContextScore[];
  /** Its verdicts on the owner's responses to the earlier findings of its criteria. */
  verdicts?: ResponseVerdict[];
  /** Acceptance: its run of each verification. */
  runs?: VerificationRun[];
  /** Acceptance: what the request asks, split, and what it saw of each. */
  requirements?: Requirement[];
  /** Acceptance: the deviations whose reason rests on the requester's agreement, with no evidence of it. Not scored: the user confirms them. */
  unconfirmed?: string[];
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
  /** A fresh start: a new round 1 that answers no earlier round, and leaves them behind. */
  fresh?: boolean;
  /** Acceptance's passing runs of the previous round, on this same commit, of verifications unchanged since: not run again. */
  carried?: VerificationRun[];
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

/** A piece of the diff that the page scores on its own, from the findings lr places in it: a hunk, or a slice of a long one. */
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
  /** The earlier evaluations of the same branch, which the page lists. */
  earlier: EvaluationSummary[];
  /** The points fixed over the rounds that led to this one, newest round first. */
  fixed: FixedPoint[];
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

export type ChangeStatus = "added" | "modified" | "removed" | "unchanged";
export type DiagramKind = "data" | "flow" | "states";
export type FlowNodeType = "step" | "decision" | "external" | "human";
export type FlowEdgeType = "next" | "branch" | "back";

/** The request the change answers, as it was made: short, with a link to the issue or ticket when there is one. */
export interface ManifestRequest {
  text: string;
  link: string | null;
  /** A media id: a mockup that came with the request. */
  media: string | null;
}

/** Where the change departs from the request, and why: Acceptance judges whether it holds. */
export interface ManifestDeviation {
  id: string;
  /** What the change does differently, in one plain sentence. */
  what: string;
  why: string;
  /** Where the requester agreed to it: a link, or their words. A reason that rests on their agreement needs it. */
  agreed: string | null;
}

/** How to check that the change works: what it shows, the steps to run it, and what one should see. Acceptance runs it. */
export interface ManifestVerification {
  id: string;
  shows: string;
  how: string;
  expect: string;
  /** What running it needs (a script, test data): given to Acceptance, not shown as the owner's documents. */
  files: string[];
  givenPaths?: string[];
}

/** One thing the request asks, as Acceptance splits it: the verification that shows it, and whether Acceptance saw it working. */
export interface Requirement {
  asks: string;
  /** The verification's id, or null when none shows it. */
  verification: string | null;
  shown: boolean;
  /** When not shown: what was missing. */
  note: string;
}

/** Acceptance's run of a verification: its result, what it printed, and the screenshots it took (stored file names). */
export interface VerificationRun {
  verification: string;
  result: "pass" | "fail" | "not_run";
  output: string;
  media: string[];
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

/**
 * How the owner answers a point of the previous round: fixed it as proposed, fixed it another way
 * because the proposed fix is wrong (other_fix), or disputes the problem itself.
 */
export type ResponseStatus = "fixed" | "other_fix" | "disputed";

export interface ManifestResponse {
  /** The point's finding id (4.a2.3). */
  finding: string;
  status: ResponseStatus;
  /** Fixed: the commit and how the fix was verified. Other fix: that, and why the proposed fix is wrong. Disputed: the reason, with the evidence. */
  text: string;
}

/** A point of a round as a later round refers to it. */
export interface FindingSnapshot extends Place {
  id: string;
  evaluation: number;
  criterion: CriterionId;
  score: number;
  title: string;
  detail: string;
  /** The commit its lines count in, when it gives lines. */
  commit?: string;
}

/** An owner's response, as its evaluation stores it: with the point it answers. */
export interface OwnerResponse extends ManifestResponse {
  point: FindingSnapshot;
  /** "C1", "C2"… for a dispute or another fix: the user may settle one by its number when asking for the next round. */
  contest: string | null;
  /** Why the point was still open: a finding, a fix the reviewers did not accept, a dispute they disagreed with, or a contestation the user refused. */
  reason: "finding" | "not_fixed" | "disagreed" | "declined";
  /** What the reviewers answered to the owner's previous response, when they did not accept it. */
  objection?: string;
}

/** A contestation the reviewers agreed with, or the user accepted: the point is closed. */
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
  request: ManifestRequest;
  /** Where the change departs from the request; none when it does what was asked. */
  deviations: ManifestDeviation[];
  /** At least one: how to check that the change works. Acceptance runs them. */
  verifications: ManifestVerification[];
  media: ManifestMedia[];
  diagrams: ManifestDiagram[];
  notes: ManifestNote[];
  files: ManifestFile[];
  /** From the second round on: one response per point the previous round left open. */
  responses: ManifestResponse[];
  /** The contestations of the previous round ("C2") the user refused: the owner fixes them. */
  declined: string[];
  /** The contestations of the previous round the user accepted: closed, whatever the reviewers said. */
  accepted: string[];
  /** The language of the user's thread, which the manifest and the reviewers write in. */
  language: string;
}

/** The kinds of manifest items an agent can score, as `<kind>:<id>`. */
export const CONTEXT_KINDS = ["deviation", "coverage", "verification", "diagram", "note", "file"] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];

/** An agent's score of a manifest item: a deviation that holds, a verification that passes… */
export interface ContextScore {
  item: string;
  criterion: CriterionId;
  score: number;
  note: string;
}

export interface VerdictRef {
  agent: string;
  verdict: Verdict;
  note: string;
  place?: ResponseVerdict["place"];
}

/** A point the owner fixed in a round of the branch, and the verdicts of that round's reviewers on the fix. */
export interface FixedPoint {
  /** The round it was fixed in: 2 for the first round that answers points. */
  round: number;
  evaluation: number;
  response: OwnerResponse & { status: Exclude<OwnerResponse["status"], "disputed"> };
  /** None while no reviewer judged it. */
  verdicts: VerdictRef[];
  /** The user accepted its contestation, whatever the reviewers said. */
  acceptedByUser: boolean;
}
