// The data of an evaluation, shared by the CLI, the server and the web UI (no Node imports here).

import type { BranchImpact } from "./chunks.ts";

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
  /** What the agent looks at and how it rates what it finds. */
  guide: string;
  /** Which findings block the change, from the facts the reviewer gives; the others are nitpicks the owner may leave. */
  blocks: BlockRule;
}

/** What a problem does to who meets it, worst first. */
export const HARMS = ["breaks", "misleads", "slows", "polish"] as const;
export type Harm = (typeof HARMS)[number];

/** What a finding is, as its reader names it, by family: the family sets the form of its text (FAMILY_PARTS). */
export const LABELS = {
  behaviour: ["bug", "regression", "security", "performance", "ux", "outdated-doc", "missing-test", "future-trap"],
  structure: ["duplication", "architecture", "coupling", "complexity"],
  polish: ["comment", "naming", "style"],
} as const;
export type Family = keyof typeof LABELS;
export type Label = (typeof LABELS)[Family][number];
export const ALL_LABELS: readonly Label[] = Object.values(LABELS).flat();
export const familyOf = (label: Label): Family => (Object.keys(LABELS) as Family[]).find((f) => (LABELS[f] as readonly string[]).includes(label))!;

/** The parts of a finding's text, by family, in the order they are read. */
export const FAMILY_PARTS = { behaviour: ["when", "result"], structure: ["observation", "cost"], polish: ["observation"] } as const satisfies Record<Family, readonly FindingPart[]>;
export const FINDING_PARTS = ["when", "result", "observation", "cost"] as const;
export type FindingPart = (typeof FINDING_PARTS)[number];

/** Who meets a problem. */
export const REACHES = ["normal", "maintainer", "rare"] as const;
export type Reach = (typeof REACHES)[number];

/** A finding blocks when its harm and its reach are both listed. */
export interface BlockRule {
  harms: Harm[];
  reaches: Reach[];
}

export const DEFAULT_BLOCKS: BlockRule = { harms: ["breaks", "misleads"], reaches: ["normal"] };
const EVERY_FINDING: BlockRule = { harms: [...HARMS], reaches: [...REACHES] };
const FOR_MAINTAINERS: BlockRule = { harms: ["breaks", "misleads"], reaches: ["normal", "maintainer"] };
const AT_ANY_REACH: BlockRule = { harms: ["breaks", "misleads"], reaches: [...REACHES] };

/** Verify: LoopReview's own check, apart from the criteria, and run before them. */
export const VERIFY = "verify";

/** The kinds of manifest item verify checks. */
export const VERIFY_KINDS = ["assumption", "decision", "coverage", "acceptance_criterion", "invariant", "evidence", "proof"] as const;

/** Whether a verify item is a criterion's human proof: what a reader sees on the page, shown or missing. */
export const isProofItem = (item: string | null | undefined) => !!item?.startsWith("proof:");

export const MAX_SCORE = 10;

/**
 * Verify checks, it does not score: each of its items holds (✓) or not (✗), and so does its
 * verdict. lr keeps a check as the score at either end, so that verify sorts and colours with the reviewers.
 */
export const checkScore = (ok: boolean) => (ok ? MAX_SCORE : 0);
export const isCheckOk = (score: number) => score >= MAX_SCORE;
export const checkMark = (score: number) => (isCheckOk(score) ? "✓" : "✗");

/** Whether a score is verify's: a check (✓ or ✗), never a number to show. */
export const isCheck = (x: { criterion: CriterionId }) => x.criterion === VERIFY;

/** A criterion's mark as text: verify's ✓ or ✗, a reviewer's score as `score` writes it (the number, by default). */
export const markText = (criterion: CriterionId, value: number, score: (n: number) => string = String) => (isCheck({ criterion }) ? checkMark(value) : score(value));

/** Where verify saves what it makes in its checkout: screenshots, and the scripts the next pass runs again. */
export const RUNS_DIR = ".lr-runs";

/** A file name lr stores: only letters, digits, dots and dashes, starting with a letter or digit. */
export const safeFileName = (part: string) => part.replace(/[^\w.-]+/g, "-").replace(/^[^\w]+/, "") || "file";
// A path part keeps its leading dots (.lr-runs): never . or .., which a path inside the checkout does not have.
const keepDots = (part: string) => (/^\.+$/.test(part) ? "file" : part.replace(/[^\w.-]+/g, "-").replace(/^-+/, "") || "file");

/** Where a script verify saved is stored in the evaluation: a folder of its run, then its path in the reviewer's checkout. */
export const storedScriptName = (agent: string, evidence: string, rel: string) =>
  [`${agent}-${safeFileName(evidence)}-script`, ...rel.split(/[\\/]/).map(keepDots)].join("/");

/** A stored script's name as its reader knows it: its path in the checkout, without the run folder nor .lr-runs/. */
export const scriptShownName = (stored: string) => {
  const rel = stored.split("/").slice(1).join("/");
  return (rel.startsWith(`${RUNS_DIR}/`) ? rel.slice(RUNS_DIR.length + 1) : rel) || stored;
};

/**
 * Verify checks the result only: whether the owner's acceptance criteria cover the intent,
 * whether each criterion and invariant is proved by evidence that passes when it runs it, and
 * whether the owner's decisions and assumptions hold, and whether each criterion has a human proof:
 * what a reader sees on the page, without running anything, showing it working. Each is a check (✓ or ✗), not a score. It judges no part of the code and reports no
 * finding: its verdict is on the Analysis tab, and the other criteria wait for it.
 */
export const VERIFY_CRITERION: Criterion = {
  id: VERIFY,
  name: "Verify",
  blocks: EVERY_FINDING,
  question: "Does the change do what the request asks, without breaking what must still work, and does the evidence show it?",
  guide: `Judge the result, not the code. Other reviewers judge the code (its quality, design, bugs, regressions, tests, security…): say nothing of these.
Check only what the branch can show in your checkout: what it does when run. The intent's context helps understand the request: what happens elsewhere, how the change will be used, what comes after. Read it, but do not check it or ask for proof of it.
- Each assumption (assumption:<id>): what the owner takes for true about the users or the domain (who gets a message, what they know, how they use the product). The criteria may rest on it: a wrong one makes the whole change miss. Look for what backs it: its source, the request, the intent's context, the branch's code and data (who the code sends to, what the user saw before). ✓ when one of them says so. ✗ when one of them says otherwise: say what, and which criterion it puts in doubt. A source that does not say what the assumption says backs nothing. When nothing backs it and nothing contradicts it, list it in \`unconfirmed\` and do not check it: the user confirms it.
- Each decision that departs from the intent (decision:<id>, marked as departing): is it legitimate? It is when the request was wrong or unclear, when the owner found a better way to reach its goal, or when the reason holds for the user. A reason that rests on the requester's agreement ("the user asked for it") holds only with its evidence in \`agreed\` (a link, their words): check that the evidence says so. Without it, list the decision in \`unconfirmed\` and do not check it: the user confirms it. When the evidence does not say so, it is ✗: say what is missing. A departure that drops what the request asks for without such a reason is ✗. A gap between the request and the change that the owner did not declare is a departure too: the coverage is ✗.
- Each other decision (decision:<id>): a choice made inside the intent (a gap the request left, a technical choice, a trade-off, something kept as is). A good reason is enough, no agreement. Does it hold for the user? ✗ when the user loses something the request asks for, or when the reason does not hold.
- The acceptance criteria as a whole (coverage:intent): together, do they cover the intent? ✓ only when every thing the request asks is one of them, and every criterion and invariant has evidence that passed. A thing the request asks that no criterion states is ✗: name the criterion to add.
- Each acceptance criterion (acceptance_criterion:<id>): one thing the user sees or can do. Check it from the runs of the evidence that proves it: ✓ only when one of them passed and you saw it show this criterion working. ✗ when that evidence fails, or shows less than the criterion says.
- Each invariant (invariant:<id>): behaviour that must still hold after the change. Do not check it by reading the code: check it from the runs of the evidence that proves it, as for a criterion. Evidence that does not exercise the invariant proves nothing: ✗, and say what to run.
- Each acceptance criterion's human proof (proof:<id>): what a reader sees on the page, without running anything, that shows the criterion working. You make it while you run the evidence that proves the criterion, as its \`shows\` says, in the form that makes it plain: screenshots for how a screen looks, a video for an interaction or a sequence of steps, the command's output for a command, a measure for a speed or a size, the file itself for a generated document. A passing test is no human proof: it tells that a machine checked, not what one would see. ✓ when what you saved shows the criterion working to a reader who never ran it, ✗ when it does not: say what proof to make, and in what form, even one \`shows\` did not plan.
- Each evidence item (evidence:<id>): run it as written, in your checkout, and record the run in \`runs\`, unless your brief lists it among the evidence that already passed. ✓ when it passes and shows what it proves. ✗ when it fails, when it shows less than it proves, or when it cannot be run as written (steps missing, a tool it does not name). ✗ too when it shows only what other evidence already shows: say to remove it.
- The summary says whether the request is met, and on a ✗ what keeps it from being met.`,
};

/** LoopReview's criteria, where no criteria folder exists (lr criteria init writes them out). */
export const DEFAULT_CRITERIA: Criterion[] = [
  {
    id: "quality",
    name: "Code quality",
    blocks: FOR_MAINTAINERS,
    question: "Is the changed code easy to read and in line with the project's conventions?",
    guide: `Read the changed code as its next maintainer, file by file.
- Names say what things are; functions do one thing and stay short.
- Each new name for a concept the project already has uses the word the project uses for it, not the word of a wire format, an API or a library the data comes from. Search the code for the concept before judging the name: a second name for one concept is a finding, even when the new name is clear on its own. Only the code that reads or writes that format uses the format's words, where it maps them to the project's.
- A comment is a last resort. For each comment the change adds, look for a way to do without it: a clearer name, a smaller function, a type, a test that shows the case. When one exists, it is a finding that names it, even when neighbouring files comment as much.
- A comment that says what the code does is a finding: rewrite the code so that it says it itself. Only a reason the code cannot show stays a comment (a constraint, a trade-off, a surprising case), kept short.
- Search the repository for duplicated rules, regexes, formatters, normalizers or helpers the change copies instead of reusing.
- Check type assertions (\`as\`, \`!\`, casts) and unchecked deserialization of stored or external data: a cast that hides unvalidated fields misleads callers and masks bugs.
- Flag deprecated APIs, options or CI actions that emit warnings or rely on deprecated runtimes.
- The change follows the conventions of the project (read neighbouring files) and the best practices of its language and framework.
- Run the project's linters and type checker when it has them.
- Code that will lead its next maintainer into a bug misleads the maintainer: two copies of one rule (a change to one will miss the other), a detached or false comment, an unsafe cast hiding missing validation, a name that says the opposite of what the code does, two names for one concept (a search for one misses the other). A comment the code could do without, a name to sharpen, a blank line: polish.`,
  },
  {
    id: "design",
    name: "Design",
    blocks: FOR_MAINTAINERS,
    question: "Is this the simplest design that fits how the project is built?",
    guide: `Judge whether the change needs all it adds, then how it is built: where it puts things, what depends on what, and whether less would do.
- Before judging how it is built, ask whether it is needed. For each large part, name the case it handles, and follow the code to see whether that case can happen or is already refused upstream. A part whose case cannot happen, or whose cost is out of proportion with how often the case happens and what it does, is a finding: name the smaller answer (a check at the entry, or nothing), even when the request asks for the larger one. It is no finding when a decision of the manifest says why the smaller answer is not enough, and the reason holds.
- Learn how the project is organised before judging: its folders, the modules around the change, its design docs and decision records, the manifest's diagrams.
- The simplest design that does the job wins. Each moving part the change adds (a module, a layer, an abstraction, an option, a dependency) is needed now: no interface with a single implementation, no wrapper that only forwards, no setting for a single value. Could fewer parts or fewer lines reach the same result, or something removed rather than added? This holds for code and for text alike (docs, prompts, skills).
- Search the project and its dependencies for a helper, a library or a pattern that already does the job. Each concern the project already handles one way (errors, configuration, storage, commands) is handled the same way here, or the manifest says why not. A new dependency must earn its place.
- Each new piece of code sits in the module whose job it is, and a module does not take on a second job. Split a module when a second job appears, not ahead of it.
- A rule the change enforces (a check, a computed value, a status, a default) belongs to one place. When the change applies it at several call sites (two constructors, two handlers, two commands), find the place they all go through that should hold it (a shared constructor, the type itself, one function), and name it. Quality reports the copies; judge where the rule belongs.
- Dependencies follow the project's layers: the core does not import the interface, a library does not import the app. No cycle appears between modules. A module exposes what its callers need, not its internals.
- A dependency in the wrong direction, a second pattern for a concern the project already handles, or a copy of a rule that can drift from the original misleads the maintainer: the next change follows the wrong one. A part the change does not need, or a helper in the wrong module, slows them: name what to remove, or where the code should go, and what it gains. A shorter way to write the same thing: polish.`,
  },
  {
    id: "bugs",
    name: "No new bugs",
    blocks: AT_ANY_REACH,
    question: "Does the new code misbehave for some input or failure?",
    guide: `Hunt for inputs and situations where the new code misbehaves.
- Trace the data through each changed function: empty, null, huge, negative, duplicated, unicode, concurrent, failing dependencies.
- Text that a program or an agent carries out (a prompt, a skill, a guide, a configuration) is code: follow what it makes its reader do where it runs, and look for where that goes wrong. Follow it into the code of the tool it drives, even outside the diff: the commands it has its reader run, and what they do with what it hands them.
- Where the change accepts a value that is missing or invalid (a warning, a default, an empty field), follow what it stored to its last use, in later commands, jobs and exports, outside the diff too. When a later step requires that value, say which step fails and everything that fails with it. Compare with the other ways in (a form, an API, an import): what they refuse, this one must refuse or repair.
- Check conditions and boundaries (off-by-one, inclusive/exclusive), async ordering and races, types and units.
- Follow each error path: when a call fails, the code reports it, frees what it opened, leaves no half-written state, and exits with the right code.
- For each rule the change adds (a refusal, a check, a limit, "only X may do Y"), look for a way around it: another path to the same result, an input or an item the check does not look at, a command that skips it. Try it, as for any bug.
- When you suspect a bug, prove it: write a quick test or script in your checkout and run it. Say what you ran and what it printed.
- The reach is normal when an input or situation the code meets in normal use triggers the bug: name it. A case that needs a malformed or unusual input (a typo in an agent's output, a file name with a line break, a path named HEAD), or one user running two commands at the same instant, is rare, even when it truly breaks. A documented option, the error path of a call that can fail, and several users acting at once in an app made for several are normal, however seldom they happen.`,
  },
  {
    id: "regressions",
    name: "No regressions",
    blocks: AT_ANY_REACH,
    question: "Does the change break something that used to work, inside or outside the repository?",
    guide: `Look for what worked on the base and may not work any more, for users inside the repository and outside it.
- Inside: find every caller of what changed (search the repository): signatures, behaviour, defaults, removed code. Run the whole test suite and the build. When something fails, check out the base commit in your checkout, detached (git checkout --detach with the commit id your instructions give for the base, not the base branch, whose tip may have moved), install again when its dependencies differ, build, and run it again, to tell a regression from an old failure. Then do the same to come back to the head.
- Inspect every removal, allowlist, narrowed capability, relaxed validation or rewritten doc/skill in the diff: check what worked on the base under another platform or setup (Windows/PowerShell vs Bash, fork remotes, detached HEAD, existing worktrees) or on invalid input, and now stops working.
- Check sibling commands, routes and screens: when the change adds or modifies one path, verify it preserves the conventions and invariants its siblings rely on (default target selection, evaluation reuse, read-only enforcement, error handling).
- Outside: some users are not in the repository, so a search finds none. A changed thing has such users when it is documented (README, help, changelog), exported by the package's entry point, read from outside (command-line arguments, environment variables, configuration files), written to disk or a database and read back later, or served over the network (routes, messages, webhooks). Changing one is a regression unless the request asks for it or the manifest declares it.
- Stored data: what the base wrote, the new code must still read. A schema or format change needs a migration: check that it loses no data and, when the project undoes migrations, that it can be undone. When the project runs several versions at once during a deploy, check that the base's code still works on the new schema.
- A removal the request asks for is not a regression; an unasked one is.
- The reach is normal when users of the base rely on what breaks in normal use: name who and how. What depends on a rare setup (a git option few set, a symlink turned into a file, a file name with a leading space) is rare; an option or a flow the project documents is normal, however seldom used. A break the repository's rules accept (its CLAUDE.md, a decision the owner declared) is no finding.`,
  },
  {
    id: "tests",
    name: "Tested",
    blocks: FOR_MAINTAINERS,
    question: "Would a test fail if someone broke this change, with no test it does not need?",
    guide: `Judge the tests, not the code: would they catch this change breaking, and does each one earn its place? Run only the tests you pick by name: never the whole suite or a whole test file, and never the project's mutation tool (it runs every test before the first mutant).
- List what the change makes the code do: each behaviour, option, default, output and error message, and each state it handles (a second run, what an earlier command left behind, a failure half-way). Find the tests of each by reading: search the test files for the functions, commands and messages it touches. A behaviour no test reaches is a finding without a mutation.
- Prove the rest by mutation, on the code the change adds or modifies only: at most 5 mutations, the riskiest of each behaviour first, on as many behaviours as you can (invert a condition, move a boundary, remove a call, return early). Write them all at once, each behind its own switch (\`process.env.MUTANT === "3" ? mutated : original\`, or the same in the project's language). Then, in one command and all at the same time, run for each mutant the tests you found for its line: their files, and each test by its own title, never by the name of the group it is in (\`vitest run <file> -t\`, \`pytest <file> -k\`, \`go test <package> -run\`, \`phpunit <file> --filter\`…), and each set of those tests once with no mutant, on its own: they must pass, or a failure proves nothing, and a run where no test ran proves nothing either. A mutant is caught only by a test that fails on what it checks, not on its setup. When the tests share something (a database, a fixed port, a file), run the mutants one after another instead. Undo every mutation before you finish.
- A mutation the tests you ran do not catch is a finding: say what you changed, the tests you ran on it, and the test that would catch it. When the owner disputes it by naming a test that catches it, run that test on the mutation.
- Each behaviour is tested at the right level: logic in unit tests, the wiring between modules in integration tests, a user flow end to end when the project has such tests. A flow tested only through mocks of the project's own modules counts as untested.
- A test checks only what it reaches: an assertion inside a \`catch\`, a branch or a loop that does not run checks nothing, and the test still passes. For each test you rely on for a behaviour, check that its assertions run; when reading does not settle it, break one (change what it expects) and run that test alone by its title: it must fail. A test whose assertions do not run counts as missing.
- New behaviour needs its main path, its edge cases and its error paths. A bug fix needs a test that fails without the fix: revert the fix in your checkout and run that test alone.
- Look for tests the change should not have: one that checks what another test already checks, at the same level or another; one tied to how the code works rather than what it does (internal calls, private state, a broad snapshot), which fails on a refactor that keeps the behaviour and catches no bug. Show the test that already checks it as a \`context\` location, or say what the test should check instead. A redundant test slows the maintainer; one that fails on a correct refactor misleads them.
- Rate a finding by the bug it would let through: what the surviving mutation does, and who meets it. A mutation in logic that decides what users see or keep (a score, a placement, a refusal), on its main path or its error path, breaks it for normal users. A wrong message or display detail misleads. An edge case only an input outside what the code accepts reaches is rare; a documented option or the error path of a call that can fail is normal. A missing test points at the code it should cover.`,
  },
  {
    id: "security",
    name: "Security",
    blocks: EVERY_FINDING,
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
    blocks: { harms: ["breaks", "slows"], reaches: ["normal"] },
    question: "Does the change stay fast and light at realistic sizes?",
    guide: `Find what the change puts on a path that runs often or on large data, and measure it.
- Estimate the sizes it meets in real use, from the intent's context, the project's fixtures or its docs. When nothing says, assume ten times the test data.
- Look for work that grows faster than the input: a loop inside a loop, a query or a file read per item, a whole file or table loaded to use part of it, a cache that never empties.
- Look at what runs at startup or on each request, and at memory, disk and network use, not only time.
- Before asking to load data faster, ask whether what shows it needs it: when nothing uses a part of it, the fix is to stop loading that part, not to join it or cache it.
- When you suspect a slowdown, measure it: time the base commit (git checkout --detach with the commit id your instructions give for the base) and the head on the same input in your checkout, installing again when the dependencies differ and building each before you time it. Say what you ran and the numbers.
- A slowdown measured at a realistic size slows normal users: say the numbers on base and head. Work that grows until it fails (memory, disk, a timeout) breaks. A slowdown you only suspect is rare.`,
  },
  {
    id: "ux",
    name: "UX and accessibility",
    blocks: DEFAULT_BLOCKS,
    question: "Can every user understand and use what the change shows them, errors included?",
    guide: `Use what the change shows to people: a screen, a command's output, a message.
- Run it in your checkout. For a screen, open it with a browser tool and try it with the keyboard alone, at phone width, and in dark mode when the project has one.
- Whatever it shows (a screen, an email, a command's output, a message), try it with empty, long, repeated and failing data. Repeated data is one value shared by several items (the same invalid reference in several transactions): what holds for all of them is said once, not again in each item. A value that belongs to each item, such as a status column, may repeat.
- Each label, message and output says what happened and what to do next, in the user's words, not the code's. An error message names the problem and the way out.
- Name who uses it and what they come to find out, from the request and the manifest's assumptions. For each label and status, say what that person would understand and do next. A status that names a technical step, or hides something they must act on (some items were refused), misleads them.
- Accessibility: every control is reachable and labelled, focus is visible, contrast meets WCAG AA, images have a text alternative, nothing relies on colour alone.
- The change behaves like the rest of the interface: same words, same patterns, same place for the same action.
- A user blocked in a normal flow (a control out of reach, a step that fails) is broken; a user lost or led to a wrong step (no next step, a reason shown only on hover, a false message) is misled. Say who and where. Keyboard, touch and screen-reader users are normal users. Wording polish, a plural: polish. A message only a malformed agent output can trigger: rare. A refusal because another user acted first, in an app made for several, is normal.`,
  },
  {
    id: "docs",
    name: "Docs in sync",
    blocks: FOR_MAINTAINERS,
    question: "Do the docs still describe what the code does?",
    guide: `Compare what the docs say with what the code now does.
- Start with the base. List the old names, paths, defaults and claims of exclusivity the change invalidates. Search for those too, including in unchanged files, test headers and comments above inserted code.
- For each changed entry point, compare the options and outcomes its implementation accepts with its own help, examples and the steps in the user or agent guide. Check where each step leads. Report the specific contradiction or missing step a reader would encounter.
- Find every doc that mentions what changed (search by name, flag, command, option): README, inline CLI help strings and help modules, docs folder, changelog, glossary, decision records, agent skills, code comments, examples.
- Each statement there still holds: names, defaults, steps, outputs, examples. Run an example when you can.
- A new behaviour that users or the next developer need to know is documented where they would look.
- The docs the change writes say what the code does, no more: no promised feature, no stale option.
- A doc that would lead its reader to a wrong step (a command, an option or a value that fails, a step that no longer exists, a doc comment detached onto the wrong symbol), or a behaviour its readers need documented nowhere, misleads them: normal users for the README, the help, the skill or the glossary; the maintainer for a code comment or a developer guide. A stale sentence its reader would not act on (an incomplete definition, an outdated attribution, a sentence to complete) slows them. A doc outside the diff is reported with its file.`,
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

/** A small model or a low reasoning level: such a reviewer tends to miss problems, one pass after another. */
export const weakAgent = (a: Pick<AgentSpec, "model" | "effort">) => /haiku|mini|nano|flash|small/i.test(a.model ?? "") || a.effort === "minimal" || a.effort === "low";

/** A reviewer's pass on the branch, as the user chose it: the owner launches it as a subagent. */
export interface AgentSpec {
  id: string;
  runner: RunnerId;
  /** The model it runs on; null for the runner's default. */
  model: string | null;
  /** Its reasoning level; null for the runner's default. */
  effort?: string | null;
  criteria: CriterionId[];
  /** The commits its pass runs on: the branch's when it was briefed. */
  baseSha: string;
  headSha: string;
  /** The remarks of its criteria still open when it was briefed, by number: it gives each a verdict. */
  asked: number[];
  /** The analysis it was briefed with: its prompt shows it, and its result is checked against it. */
  analysis: number;
  /** The last event of the evaluation when it was briefed: it judges the remarks as they stood then. */
  seen: number;
  /** A pass on a pull request fetched by lr review: its reviewer reads the code and runs none of it. */
  readOnly?: boolean;
  /**
   * Verify: the evidence that passed in an earlier verify pass on the same commits, with the same
   * steps. The pass does not run it again; lr submit adds these runs to its result.
   */
  carried?: EvidenceRun[];
  /**
   * Verify: the scripts an earlier verify pass saved to make an evidence item's human proof (stored
   * file names), by evidence id. The pass runs them again rather than finding its way in the app anew.
   */
  scripts?: { evidence: string; files: string[] }[];
}

/** A reviewer waits until it hands in its result with lr submit, unless the owner replaces it first. */
export type AgentStatus = "waiting" | "done" | "dropped";

export interface CriterionSummary {
  criterion: CriterionId;
  score: number;
  summary: string;
}

/** The commit a location's lines count in: the head of the change, or its base for code the change removed. */
export const SIDES = ["head", "base"] as const;
export type Side = (typeof SIDES)[number];

/**
 * Why a reviewer shows a place: where the defect is (problem), code needed to understand it, such
 * as the caller the change breaks (context), or a place outside the diff that must change too (change).
 */
export const LOCATION_ROLES = ["problem", "context", "change"] as const;
export type LocationRole = (typeof LOCATION_ROLES)[number];

/** Lines of a file of the repository that a remark is about, as a reviewer or the owner gives them: never the code itself. */
export interface Location {
  /** From the root of the repository, as the commit of its side names it. */
  path: string;
  lineStart: number;
  lineEnd: number;
  side: Side;
  role: LocationRole;
  /** One sentence on why this place is shown. */
  note: string;
}

/**
 * A location with its code, as lr read it with git at the commit of its side when it took the
 * result: stored with the evaluation, so that the page stays right once the branch moves. A line
 * the change adds or removes keeps its mark; a head extract shows the lines the change removed
 * among its own.
 */
export interface Extract extends Location {
  commit: string;
  lines: DiffLine[];
}

export interface Finding {
  criterion: CriterionId;
  harm: Harm;
  reach: Reach;
  /** Derived from its harm and reach (scoreOf): the reviewer gives no score. */
  score: number;
  /** What it is for its reader; its family sets which parts its text has. */
  label: Label;
  /** A short title: the problem in a few words. */
  title: string;
  /** The parts of its text: those of its label's family (FAMILY_PARTS), the others empty. */
  when: string;
  result: string;
  observation: string;
  cost: string;
  /** What to do instead, in a sentence or two. */
  fix: string;
  /** How the reviewer knows: what it ran and saw, or what the code shows. */
  proof: string;
  /** The code it is about: none for a problem with no code to show. */
  locations: Extract[];
}

/**
 * A reviewer's verdict on one of its remarks still open: on a fix the owner recorded, whether the
 * problem is gone (fixed / not_fixed); on a dispute, whether the reviewer agrees (agree /
 * disagree); on a remark the owner has not answered, whether it still holds (holds / gone).
 */
export const VERDICTS = { fixed: ["fixed", "not_fixed"], disputed: ["agree", "disagree"], unanswered: ["holds", "gone"] } as const;
export type Verdict = (typeof VERDICTS)[keyof typeof VERDICTS][number];

export interface ResponseVerdict {
  /** The remark's number. */
  remark: number;
  criterion: CriterionId;
  verdict: Verdict;
  note: string;
  /** On a fix not accepted, or a remark that holds, where the problem still is in this pass's code. */
  locations?: Extract[];
}

/** What an agent returns: its overall view per criterion, and the problems it found. */
export interface AgentResult {
  summary: CriterionSummary[];
  findings: Finding[];
  /** Verify: its check of each manifest item, ✓ or ✗ (kept as 10 or 0); a reviewer's result has none. */
  context?: ContextScore[];
  /** Its verdicts on the remarks of its criteria still open when it was briefed. */
  verdicts?: ResponseVerdict[];
  /** Verify: its run of each evidence item. */
  runs?: EvidenceRun[];
  /**
   * Verify: the items it leaves to the user, as `<kind>:<id>`: the departing decisions whose reason rests on
   * the requester's agreement with no evidence of it, and the assumptions nothing backs. Not checked: the user confirms them.
   */
  unconfirmed?: string[];
}

/** What a reviewer handed in, kept in its own file so that reviewers never write the same file. */
export interface AgentRun {
  status: AgentStatus;
  submittedAt: string | null;
  result: AgentResult | null;
}

/**
 * A branch's evaluation: one per branch and target, living as long as the branch. It holds the
 * branch's analysis (the manifest), every pass of a reviewer, and through them and the owner's and
 * user's answers, every remark. Its commits are the latest the owner or a pass saw.
 */
export interface EvaluationSpec {
  id: number;
  base: string;
  head: string;
  baseSha: string;
  headSha: string;
  intent: string;
  createdAt: string;
  createdBy: string;
  /** The number of its latest analysis, from 1: an lr analyze given another manifest or other criteria writes a new one. */
  analysis: number;
  /** When lr analyze last wrote its analysis. */
  updatedAt: string;
  /** Every pass, in the order they were briefed. */
  agents: AgentSpec[];
  /** The criteria of its latest analysis, as they were then. */
  criteria: Criterion[];
  /** What the owner provided besides the code, its files stored with the evaluation. */
  manifest?: Manifest | null;
  /** How much care the branch's change needs, as lr impact's agent last rated it, at the commits it read: maybe an older head. */
  impact?: BranchImpact | null;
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

export interface EvalFile {
  path: string;
  oldPath: string;
  status: FileDiff["status"];
  additions: number;
  deletions: number;
  /** Binary, generated (lockfiles, built files), or deleted: agents get its name and size, and read it with git when they need to. */
  skipped: "binary" | "generated" | "deleted" | null;
}

/** What the evaluation page needs: the evaluation, the files it changes at its head, and its remarks. */
export interface EvaluationView {
  evaluation: Evaluation;
  files: EvalFile[];
  commits: { sha: string; subject: string }[];
  /** Every remark of the branch, by number. */
  remarks: Remark[];
}

export interface EvaluationSummary {
  id: number;
  base: string;
  head: string;
  headSha: string;
  intent: string;
  createdAt: string;
  /** "draft": no pass yet; "running": a reviewer at work; "done": every pass handed in. */
  status: "draft" | "running" | "done";
  /** The latest pass's overall score per criterion. */
  scores: Partial<Record<CriterionId, number>>;
  /** How many remarks are still open. */
  open: number;
}

// ---- The manifest: what the owner of the branch provides besides the code ----

export type ChangeStatus = "added" | "modified" | "removed" | "unchanged";
export type DiagramKind = "data" | "flow" | "states";
export type FlowNodeType = "step" | "decision" | "external" | "human";
export type FlowEdgeType = "next" | "branch" | "back";

/** Why the change exists: the request as it was made, the problem it solves, and what helps to judge it. */
export interface ManifestIntent {
  /** What was asked, as it was asked: short, with a link to the issue or ticket when there is one. */
  request: string;
  link: string | null;
  /** A media id: a mockup that came with the request. */
  media: string | null;
  /** The problem it solves, in one or two sentences. */
  why: string;
  /** What helps to judge the change but cannot be checked in the branch (real-use volumes, what comes next); "" when none. */
  context: string;
}

/** One checkable thing the user sees or can do once the change is done. */
export interface ManifestCriterion {
  id: string;
  what: string;
}

/** Behaviour that must still hold after the change. */
export interface ManifestInvariant {
  id: string;
  what: string;
  why: string | null;
}

/**
 * A choice that shaped the change, and why. One that departs from the intent is judged like a
 * departure from the request: a reason that rests on the requester's agreement needs it in `agreed`.
 */
export interface ManifestDecision {
  id: string;
  /** What the change does, in one plain sentence. */
  what: string;
  why: string;
  /** Where the requester agreed to it: a link, or their words. */
  agreed: string | null;
  departs: boolean;
}

/**
 * What the owner takes for true about the users or the domain, which the criteria rest on and the
 * branch may not show (who gets the email, what they know, how they use the product). Verify
 * judges it from the branch and the intent; one that nothing backs goes to the user to confirm.
 */
export interface ManifestAssumption {
  id: string;
  /** The assumption, in one plain sentence. */
  what: string;
  /** What backs it: a link, data, someone's words; null when nothing does yet. */
  source: string | null;
}

/** What proves that acceptance criteria or invariants hold: the steps to run it, and what one should see. Verify runs it. */
export interface ManifestEvidence {
  id: string;
  /** The ids of the acceptance criteria and invariants it proves. */
  proves: string[];
  how: string;
  expect: string;
  /**
   * The human proof verify makes running it: what a reader sees on the page without running
   * anything (screenshots of a screen, a video of a flow, a command's output…). Every acceptance
   * criterion needs evidence that shows it; null for evidence a machine alone checks, such as a test.
   */
  shows: string | null;
  /** What running it needs (a script, test data): given to verify, not shown as the owner's documents. */
  files: string[];
  givenPaths?: string[];
}

/**
 * Verify's run of an evidence item: its result, what it printed, the screenshots and videos it
 * took, and the script that makes them again (stored file names).
 */
export interface EvidenceRun {
  evidence: string;
  result: "pass" | "fail" | "not_run";
  output: string;
  media: string[];
  /** What makes the human proof again (a Playwright script, its test data): the next verify pass runs it. */
  script: string[];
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

/** A document of any type (a spec, a log, a PDF…). Its path is a stored file name once imported. */
export interface ManifestFile {
  id: string;
  title: string;
  caption: string;
  path: string;
}

export interface Manifest {
  version: 1;
  intent: ManifestIntent;
  /** At least one: how we will know the change is done. */
  acceptance_criteria: ManifestCriterion[];
  /** What the change must not break; none when nothing must keep working. */
  invariants: ManifestInvariant[];
  /** What the owner takes for true about the users or the domain; none when the change rests on nothing unproved. */
  assumptions: ManifestAssumption[];
  /** The choices and trade-offs that shaped the change, those that depart from the intent included. */
  decisions: ManifestDecision[];
  /** What proves each criterion and invariant: verify runs it. */
  evidence: ManifestEvidence[];
  media: ManifestMedia[];
  diagrams: ManifestDiagram[];
  files: ManifestFile[];
  /** The language of the user's thread, which the manifest and the reviewers write in. */
  language: string;
}

/** The kinds of manifest items, as `<kind>:<id>`: verify checks all but the diagrams and the files. */
export const CONTEXT_KINDS = [...VERIFY_KINDS, "diagram", "file"] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];

/** Verify's check of a manifest item (a decision that holds, evidence that passes…), kept as a score at either end. */
export interface ContextScore {
  item: string;
  score: number;
  note: string;
  /** The item's title in the analysis the pass judged, kept for verify's remarks. */
  title?: string;
  /** What the item said in that analysis, as lr keeps it: an item the user accepted unproved stays accepted while it says the same. */
  definition?: string;
}

/**
 * Where a remark stands. The reviewer raised it (new); the owner says it is fixed (fixed, to
 * verify); the reviewer checked the fix (fixed and verified) or says it is still wrong (fix
 * refused); the owner says the remark is wrong (disputed, to judge); the reviewer agrees (dispute
 * accepted) or not (dispute refused): then the user settles it.
 */
export const REMARK_STATES = ["new", "fixed", "verified", "fix_refused", "disputed", "dispute_accepted", "dispute_refused"] as const;
export type RemarkState = (typeof REMARK_STATES)[number];

/** How the page and lr show mark a verify item the user accepted as it is, though it fails. */
export const ACCEPTED_UNPROVED = "accepted by the user, unproved";

export const STATE_LABEL: Record<RemarkState, string> = {
  new: "new",
  fixed: "fixed, to verify",
  verified: "fixed and verified",
  fix_refused: "fix refused",
  disputed: "disputed, to judge",
  dispute_accepted: "dispute accepted",
  dispute_refused: "dispute refused",
};

/** A remark in one of these states is closed for good. */
export const CLOSED_STATES: readonly RemarkState[] = ["verified", "dispute_accepted"];

export const isClosed = (s: RemarkState) => CLOSED_STATES.includes(s);

/** Whether a remark is still open: its state says so. */
export const isOpen = (r: { state: RemarkState }) => !isClosed(r.state);

/** Whether the branch has an analysis: a page lr split made alone has none until one is written. */
export const hasAnalysis = <T extends Pick<EvaluationSpec, "manifest">>(e: T): e is T & { manifest: Manifest } => !!e.manifest;

/** How the owner answers a remark: it is fixed, or it is wrong. */
export const RESPONSE_KINDS = ["fixed", "disputed"] as const;
export type ResponseKind = (typeof RESPONSE_KINDS)[number];

/** The owner's answer to a remark, as lr respond takes it. */
export interface OwnerResponse {
  remark: number;
  status: ResponseKind;
  /** A fix: the commit and how it was verified. A dispute: the reason, with the evidence. */
  text: string;
  /** Lines of the branch's head: where the fix is, or the code that backs a dispute. */
  locations: Location[];
}

/** The user's ruling on a dispute the reviewer refused: accepted, the remark is closed; refused, the owner fixes it. */
export interface Ruling {
  remark: number;
  accept: boolean;
  note: string;
}

/**
 * What changes the remarks, as stored: one file each, numbered in the order it happened. A pass
 * that handed in its result, the owner's answers of one lr respond, a ruling of the user. Remarks are numbered in
 * this order, so a number never moves.
 */
export type EvalEvent =
  | { seq: number; at: string; commit: string; type: "pass"; agent: string }
  | { seq: number; at: string; commit: string; type: "response"; answers: (Omit<OwnerResponse, "locations"> & { locations: Extract[] })[] }
  | { seq: number; at: string; commit: string; type: "ruling"; ruling: Ruling };

/** One step of a remark's history: who did what, on which commit, and the state it left. */
export interface RemarkEvent {
  at: string;
  /** The reviewer's pass (a3), the owner, or the user. */
  by: string;
  commit: string;
  /** raised, the owner's answer (answered_fixed, answered_disputed), a reviewer's verdict, or a ruling (accepted, refused). */
  action: "raised" | `answered_${ResponseKind}` | Verdict | "ruling_accepted" | "ruling_refused";
  state: RemarkState;
  text: string;
  locations: Extract[];
}

/** A problem a reviewer or verify raised on the branch, with where it stands and how it got there. */
export interface Remark {
  /** Its number, from 1, in the order the remarks were raised: it never changes. */
  number: number;
  criterion: CriterionId;
  /** For a verify remark, the manifest item it is about (coverage:intent). */
  item: string | null;
  /** Derived from its harm and reach; verify's is its item's check (0 for ✗). */
  score: number;
  /** What it does and who meets it, as its reviewer said: null on verify's remarks. */
  harm: Harm | null;
  reach: Reach | null;
  /** Whether it blocks the change, by its criterion's rule: verify's always do. */
  blocking: boolean;
  /** Null on verify's remarks, which have their item's note in `problem` instead of parts. */
  label: Label | null;
  title: string;
  when: string;
  result: string;
  observation: string;
  cost: string;
  /** Verify's: what fails in its item; empty on a reviewer's remark. */
  problem: string;
  fix: string;
  /** How its reviewer knows: empty on verify's remarks, whose item shows it. */
  proof: string;
  /** Its code, as it was when raised. */
  locations: Extract[];
  /** The pass that raised it. */
  agent: string;
  state: RemarkState;
  /** The user's ruling on its refused dispute, once given. */
  ruling: "accepted" | "refused" | null;
  history: RemarkEvent[];
}
