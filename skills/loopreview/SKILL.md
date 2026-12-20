---
name: loopreview
description: Turn a plain request into LoopReview calls on a branch or a pull request. Five tools, one pass each - analyze (the manifest), verify (does the change do what was asked), review (one reviewer on chosen criteria), impact (how much care the change needs), split (cut a branch into PRs). Chain them as asked ("analyse la PR 12", "analyse puis vérifie", "aligne ma branche" = analyze, impact, then verify until no remark is open, "review les tests jusqu'à plus de fix"). Loop only on a condition the request gives, answering each open remark between passes; stop and ask on a refused dispute. On a pull request not the user's, one pass each and no code change. For split, wait for approval of the plan. Use it when the user asks for a review, an analysis or to align in plain words ("review", "fais une review", "relis ma branche", "évalue ma branche", "analyse ma branche", "aligne ma branche"), for a LoopReview (or lr) evaluation, or to get a branch checked by agents before the PR. Not for ordinary coding tasks.
---

# LoopReview: turn a request into calls

LoopReview has five tools. Each call runs **one pass** and stops; `lr` never loops and never
decides when to stop. You read the user's request, turn it into a chain of calls, and run the
loops it asks for, with its stop condition.

- **analyze** (`lr analyze`): records what was asked (the intent) and how to see it is done (the
  acceptance criteria, the invariants, the assumptions, the decisions, the evidence) from a
  manifest you write. It runs no agent.
- **verify** (`lr verify`): an agent checks that the change does what was asked. It runs the
  evidence, checks that the criteria cover the request and judges the assumptions and the
  decisions. It gives no
  score: each item is ✓ or ✗, and each ✗ is a remark that blocks, unless the user accepted the
  item unproved (`lr settle`). Its verdict is ✓ when every item is. It does not judge the code. It needs an analysis.
- **review** (`lr review`, or `lr brief` for several reviewers at once): an agent reports the
  problems it finds on the criteria it is given (tests, performance, bugs…), each with what it
  does and who meets it, from which lr derives a score from 3 to 9, and the code it is about. It needs no analysis; with one, the reviewer reads it.
- **impact** (`lr impact`): an agent rates how much care the change needs, on three axes, each
  low, medium or high, with why and the code it is based on: **blast radius** (how far a fault
  can reach), **behavioral complexity** (how hard the change is to get right, not how many lines
  it changes) and **potential damage** (how bad a fault is where it lands: criticality,
  consequence, recovery). Give one check to make first for the branch or each pull request.
  Judge changed behaviour against what the project supports at the base. A permitted format break
  alone does not raise a level. Each high needs a failure scenario specific to the change, backed
  by code. Discard scenarios that require inventing another edit. For high reach, identify the
  independent tasks impaired. For data loss, explain the cost of recovery.
  Run it after each analyze and after each split into more than one pull request, and whenever
  the user asks.
- **split** (`lr split`): cuts a branch into pull requests, each mergeable on its own.

A branch has one evaluation per target branch, kept as long as the branch lives: its analysis,
every pass of verify and of the reviewers, and every **remark** they raised. A remark keeps its
number for good and has a state: new, fixed to verify, fixed and verified, fix refused, disputed
to judge, dispute accepted, dispute refused. Each pass of a tool re-checks that tool's open
remarks, answered or not, then looks for new ones. Every call adds its result to the branch's
page: HTML files opened from the disk, with no server.

## 1. Read the request

Before any call, settle four things from the request.

**The chain.** Which tools, in which order, and whether each one loops:

| Request | Calls |
|---|---|
| "analyse la PR 12", "analyse ma branche" | analyze, once |
| "analyse puis vérifie la PR 12" | analyze, then verify, once each |
| "aligne ma branche", "align", "align la PR 12" | analyze, impact, then verify in a loop until a pass leaves no verify remark open, answering verify's remarks between passes |
| "fais une review de test jusqu'à ce qu'il n'y ait plus de fix remontées" | review on Tested in a loop until it has no remark to fix, answering its remarks between passes |
| "review les performances sur la PR 12" | review on Performance, once |
| "review les tests et les bugs jusqu'à 9" | two reviewers, each in its own loop until each of its criteria scores 9 or more |
| "fais une review", "relis ma branche", "évalue ma branche" | analyze, then verify and the reviewers the user picks (step 3), once each |
| "évalue l'impact de ma branche", "rate l'impact de la PR 12" | impact, once |
| "découpe ma branche en PR" | split (step 8) |

The criteria are the evaluation's, from the target branch's criteria files: `lr analyze` prints
them with their ids, and `lr show --json` gives them in `criteria`. Before the branch has an
evaluation, `lr criteria --base <target>` lists them. Map the user's words
to the ids ("les tests" is `tests`, "les performances" is `performance`, "les bugs" is `bugs`).
When a word matches no criterion, or two, ask.

**The condition.** A tool loops only when the request gives a condition to stop on: a score
("jusqu'à 10", "until 9"), no remark left to fix ("jusqu'à ce qu'il n'y ait plus de fix"), or a
number of passes ("3 passes"). Without a condition, each tool runs once. The condition applies to
the tools it names: in "analyse puis review les tests jusqu'à 9", only the tests reviewer
loops. "Align" carries its own condition: verify loops until a pass leaves none of its remarks
open. Verify has no score: a condition on its score ("jusqu'à 10") means the same. When the
request asks to loop and names no condition, ask for one.

**The target.** The current branch, another branch, or a pull request (by number or link).
Commit everything first: `lr` evaluates the commits, not the working tree. Use the repository's
default branch as the target branch unless the user names another.

**Whose it is.** A pull request is the user's when its author is the user:

```sh
gh pr view <n> --json author,headRefName --jq .author.login
gh api user --jq .login
```

On a pull request that is not the user's, or a branch they say is not theirs:

- run each tool of the chain **once**, even when the request asks for a loop: say so in one line,
  and why;
- change no code and no manifest of theirs, commit nothing, and record no answer (`lr respond`):
  the remarks are for the pull request's author;
- add `--run` (verify, review) only when the user says they trust the pull request's code;
  without it, the agents read the code and run none of it.
- the first call (`lr analyze --pr` or `lr review --pr`) evaluates it on its own branch,
  `lr/pr-N`, and prints its id: `lr verify` and `lr review` keep `--pr N`, and the commands
  without `--pr` take that id with `--other-branch` (step 2).

On the user's own pull request, work on its branch: in the worktree that has it checked out when
`git worktree list` shows one (`gh pr checkout` refuses a branch checked out elsewhere), else after
`gh pr checkout <n>`. Run the tools on
it without `--pr`, so that fixes land on that branch, with `--base` set to the branch the pull
request goes into (`gh pr view <n> --json baseRefName`): a stacked pull request is then judged
against its parent, not the default branch. Push only when the user asks.

## 2. Analyze

Skip this step when the chain has no analyze.

### Write the manifest

Write the manifest, a JSON file kept outside the repository (so you don't commit it). Run
`lr help manifest` for the format and a full example. On a pull request that is not the user's,
write it from the pull request's description, its linked issue and its diff. It answers six
questions, for a user who has not seen the code:

- `intent`: why does the change exist? `request` is what was asked, as it was asked: the issue,
  the ticket or the user's first prompt, kept short, with its `link` when there is one, and a
  `media` picture when one came with it (a mockup). Not what the branch ended up doing, and not
  the history of the conversation. `why` is the problem it solves, in one or two sentences.
  `context` (optional) is what helps to judge the change but cannot be checked in the branch:
  real-use volumes, what happens elsewhere, what comes next. Every reviewer reads it.
- `acceptance_criteria` (at least one): how will we know it is done? Each `what` is one checkable
  thing the user sees or can do. Together they cover the request: split it into the things one
  can check, one criterion each. Verify names a missing one and marks the coverage ✗.
- `invariants` (required, an empty list when there is none): what must the change not break?
  Each `what` is behaviour that must still hold (a reader who is not signed in still sees the
  article), with an optional `why`.
- `assumptions` (required, an empty list when there is none): what does the change take for
  true about its users or the domain, that the branch cannot show? Before writing the criteria,
  ask who meets the change and what they know: who gets the message, what names they know, how
  they use the product, what a rule of the trade says. Write an assumption for each such belief a
  criterion rests on: "the email names the file" assumes that the people who get it know that
  file. `what` says it in one sentence; `source` says what backs it (a link, data, the user's
  words), when something does. Verify looks for what backs it in the branch and the intent: one
  that nothing backs goes to the user to confirm, so that a wrong belief does not steer the whole
  review. Not the `context` (what helps to judge, with nothing to confirm), not a criterion (what
  the change does).
- `decisions` (required, an empty list when there is none): which choices and trade-offs shaped
  the change? A gap the request left ("too long" means 2,000 characters), a technical choice, a
  trade-off accepted for a first version, something kept as is. `what` says it in one sentence;
  `why` gives the reason the reviewer will weigh. A decision that departs from the request (it
  asked otherwise, or the change does more) has `departs: true`: declare every one, verify
  finds the undeclared ones and marks its check of the coverage of the request ✗. When a
  departure's reason is that the user agreed, give where in `agreed` (a link, their words):
  without it, verify leaves it for the user to confirm.
- `evidence`: what proves it works. Each item names in `proves` the ids of the criteria and
  invariants it proves, says how to run it without guessing (`how`: a command, a test that fails
  on the base, steps in the app, with no Playwright version) and what one should see (`expect`),
  with the `files` running it needs (a script, test data). Every criterion and every invariant
  needs one; for an invariant, a test that already exists will do. Verify runs it: give no output.
- `shows`, on evidence: the human proof of the criteria it proves, what a reader will see on the
  page without running anything. Every acceptance criterion needs evidence with one. Pick the form
  that makes the criterion plain, not always a screenshot: screenshots of a screen (desktop and
  mobile), a video of an interaction or of steps that follow each other, a command's output, a
  measure, the generated file. A passing test is no human proof. Verify makes it and checks it ✓
  or ✗: a ✗ is a remark that blocks, fixed by making the evidence show it (or the code work).
- `language`: the language the user writes in this thread ("French"). Write every sentence of
  the manifest in it, titles, captions and diagram labels included; the reviewers write in it too.
  The commands, code and file names in `how` stay as they are.
- `diagrams` for a change of more than a few files: a data model, a flow with its error paths, or
  states.
- `files`: a document that helps to judge (a spec, a log). A measure goes in evidence, with how it
  was measured; a constraint is an invariant; a trade-off is a decision; the rest is context.

How to write a sentence the user understands (`lr analyze` refuses what breaks the first three):

- One statement with a verb, not a heading and a list after a colon.
  Not "Short text: limits in the manifest, rules for reviewers",
  but "`lr analyze` refuses a manifest title over 80 characters".
- Nothing the user cannot open: no file names, no finding ids, no evaluation numbers.
  The steps of an evidence item (`how`) may name files and commands.
- Short: the `what` of a criterion, an invariant or a decision 100 characters, the intent's
  `why` 300, any other `why` and an `expect` 160.
- The user's words, not the code's: what they see or do, not the function or the field that does it.
  Put a command or a field the user types in backticks.

When the change cannot meet the request as asked, say so in a departing decision rather than
stretch the request: the request stays what was asked.

Write only what is true: verify checks the coverage, each acceptance criterion, invariant,
decision and evidence item, and each human proof, and a false claim is a ✗. The diagrams and
the files are context, read by every agent and checked by none. Paths in the manifest are
relative to the manifest file, and may only point inside the repository or the manifest's folder.

### Record it and send the page's link

```sh
lr analyze --manifest <file> [--base B] [--head H]
lr analyze --manifest <file> --pr NUMBER|URL       # a pull request that is not the user's
```

`lr analyze` checks the manifest, writes the branch's page and prints its path and its
`file:///` link. Send the user that link, clickable, in its own message, with a short summary of
the analysis. Do not display the page in your harness (an HTML preview): its navigation does not
work there. `lr page --open` opens it in their browser. Never put the link inside a question: a
question dialog may hide the rest of the conversation.

Name no evaluation id in the commands that follow: `lr brief`, `lr respond`, `lr settle`,
`lr show` and `lr page` take the evaluation of the current branch. Other sessions may start
evaluations at the same time, so the next number is not yours to guess. A pull request that is not
the user's is evaluated on its own branch (`lr/pr-N`) while the user stays on theirs: there,
`lr verify` and `lr review` keep `--pr N`, and `lr brief`, `lr show` and `lr page` take the
evaluation's id that `lr analyze --pr` and `lr review --pr` print ("Evaluation #12"), with
`--other-branch` (for evaluation #12: `lr brief 12 --other-branch --agent …`,
`lr show 12 --other-branch --markdown`).

Run again, `lr analyze` keeps the evaluation, its passes and its remarks, and takes your new
manifest. Run it again after each commit you make in a loop, with the same target branch, when
the fixes changed what the manifest says.

### Rate the impact

After each `lr analyze`, run `lr impact` with the same `--pr`, `--head` and `--base` (`lr analyze`
prints the line). It writes the prompt of an agent that rates how much care the branch's change
needs, and prints its line. Launch that agent as "Launch the agents" says (step 4): one new
subagent, never a fork of you, on the user's default agent (`lr config verify`), given only its
line. Do not wait for it: go on with the chain. It hands in with `lr impact --submit`, and the
Analysis tab shows the rating. A rating stays with the commit it read: once the branch moves, the
page says it was rated on an older head, until `lr impact` rates it again. `lr impact --submit`
refuses a rating handed in after a commit of the branch, and the agent says so: run `lr impact`
again after your last commit, and launch a new agent on its line.

## 3. Choose the agents

Every verify and review pass runs on an agent: a runner, a model and a reasoning level
(`RUNNER[:MODEL][@EFFORT]`, e.g. `claude:opus@high`, `codex:gpt-6.2-sol@high`).

1. **The request names it** ("review les perfs avec Opus xhigh"): use it.
2. **Verify, or one reviewer**: the user's default agent, which `lr verify` and `lr review` take
   when you give no `--agent`; `lr config` prints it. Say which agent runs, in the line where you
   say the pass started. With no default, ask in one line which agent runs it, then whether to
   keep it as their default; if yes, `lr config verify RUNNER[:MODEL][@EFFORT]` (the default of
   verify and of a single reviewer alike).
3. **Several criteria with no agent named** ("fais une review"): ask with the table below, then
   end your turn and wait for the answer.

A loop keeps the agent of its first pass, unless the user names another.

### The table

Ask in one plain message, not with a question tool: a table of the criteria with your
recommendation and its reason, then the table of the models' codes, so that the user answers
every criterion at once in a few characters.

```
| code | criteria       | model      | reason                                 |
|------|----------------|------------|----------------------------------------|
| 1B   | Code quality   | Sol high   | 3 short helpers, shared with design    |
| 2F!  | No new bugs    | Opus high  | many failure paths to trace            |
| 3F!  | No regressions | Opus high  | squash-merge callers to follow         |
| 4B   | Design         | Sol high   | one choice, same code as quality       |
| 5A   | Docs in sync   | Sol medium | one README paragraph to check          |
| 6Q   | Performance    | none       | no hot path                            |
| 7Q   | Tested         | none       | no tests in the project                |

| model | medium | high | low | xhigh |
|-------|--------|------|-----|-------|
| Sol   | A      | B    | C   | D     |
| Opus  | E      | F    | G   | H     |
| Fable | I      | J    | K   | L     |
| Astra | M      | N    | O   | P     |
| None  | Q      |      |     |       |

`!`: the criterion on its own agent (dedicated). Without it, the criteria with the same model and level (the same code) share one agent.
Answer only what you change, e.g. `2-3H! 1-4A`: the others keep the recommendation.
```

- The criteria are the evaluation's, every one of them but verify (`lr show --json` gives them in
  `criteria`; before any evaluation, `lr criteria --base <target>`). Number them
  from 1 in the `code` column only: they come from the user's criteria files of the target
  branch, so they may not be LoopReview's own. Write a `|` in any cell, a name or a reason, as
  `\|`, so that it does not split the row. When two criteria have the same name, add each one's
  id in brackets (`Compatibility (compat-api)`).
- `code` is your recommendation for the row, written as the user would answer it: the
  criterion's number, the model's code, then `!` when the criterion gets an agent of its own.
- `model` is the agent you recommend, a model and a reasoning level, or `none` when you
  recommend not evaluating the criterion.
- `reason` says in **6 words at most** (count them before you send) why the model, its reasoning
  level and the agent (its own or shared) fit what the criterion has to judge in this change:
  what there is to judge, how deep it goes, what it shares with the criteria on the same agent.
  For `none`, what you found that leaves the criterion nothing to judge. Always from this change,
  never a rule (not "always", not "on its own agent"), and never what the change does without
  why it calls for this agent.
- The models' table is the one above, with its codes fixed so that they stay the same from one
  review to the next: leave out the row of a model you cannot launch, without moving the other
  codes; `None` is always Q. Each model runs on the runner that offers it (Opus and Fable on
  `claude`; Sol on `codex`, as `gpt-6.2-sol`): write that runner in the `--agent` specs. Leave
  out the row of a model no runner of `lr` offers (Astra today). A model or a level that has no
  code (`claude`: max; `codex`: minimal; a runner's default model) is written in words, in the
  `code` column too (`3 Opus max!`); the user may answer in words the same way.
- Recommend `none` for each criterion that cannot find anything in this project and this
  change: Tested when the project has no tests (no test files, no test command, no test step in
  its CI), Docs in sync when it has no documentation the change could touch, UX and
  accessibility when the change touches nothing people see, Performance when no code runs on a
  hot path or large data. The size of the change shapes your recommendation, never whether a
  criterion is evaluated: a small change still has code to judge. When you are not sure,
  recommend an agent.
- When the evaluation has No new bugs (`bugs`) or No regressions (`regressions`), always
  recommend for them a dedicated agent at a high reasoning level, never `none`: every change, a
  skill's or a prompt's text included, can misbehave or break something, and finding it takes
  tracing what the change sets off. The user may still answer `none`.
- Recommend, for the criteria you evaluate, from what each criterion's question asks and what
  the change is. With LoopReview's criteria: a small bug fix needs `bugs`, `regressions` and
  `tests`; a feature or a refactor adds `quality`, `design` and `docs`;
  `security` for anything touching input, auth, files, dependencies or the network;
  `performance` for code on a hot path or large data; `ux` for anything people see (a screen, a
  command's output, a message).
- Recommend a dedicated agent by default. Recommend a shared one only for criteria that have
  little to judge in this change and look at the same thing (`quality` and `design` on a small
  refactor, `docs` and `ux` on a change of a command's output): a shared agent costs less, and
  looks less deep. Give one code without `!` only to criteria that look at the same thing, and
  put a second pair on another code or on `!`.
- The user answers in codes, as in the `code` column, case ignored: groups separated by spaces
  or commas, each one or several criteria's numbers joined by `-`, then a model's code, then
  `!` as the legend says. `1-2B! 5C 6-7C` is: 1 and 2 on Sol high, each on its own agent; 5, 6
  and 7 on Sol low, together on one agent. A criterion the answer does not name keeps your
  recommendation. The user may also answer in words. Ask again only about what the answer
  leaves unclear. When every criterion ends on `none`, run no reviewer and say so.

Each dedicated criterion is one reviewer; the criteria of a shared agent are one reviewer too.

## 4. Run a pass

### Verify

```sh
lr verify [--agent RUNNER[:MODEL][@EFFORT]]
lr verify --pr NUMBER|URL [--run]                # once lr analyze --pr analysed it
```

It refuses a branch with no analysis: run `lr analyze` first. Its brief holds verify's earlier
remarks with your answers to judge, and it does not run again the evidence that passed on the
same commit with the same steps. Verify runs the evidence: launch it in a harness where it can
install, build, start the app and drive a browser.

### One reviewer

```sh
lr review --criterion CRITERIA [--agent RUNNER[:MODEL][@EFFORT]] [--pr NUMBER|URL] [--run]
```

It takes the branch's evaluation, or makes one: with an analysis, the reviewer reads it; without,
it judges the changes against the target branch alone, and may report a choice that was
intended. A pull request is reviewed in your branch when one of yours, evaluated against the same
target, is at its commit; otherwise its head is fetched into the branch `lr/pr-N`, against the
branch it goes into.

### Several reviewers at once

```sh
lr brief --agent RUNNER[:MODEL][@EFFORT]=CRITERIA [--agent …]
```

One `--agent` per reviewer; the criteria of a shared agent go in one `--agent`, separated by
commas and in quotes so that PowerShell keeps them (`--agent "claude:opus@high=quality,design"`).
`lr brief` needs an analysis; without one, run each reviewer with `lr review`. It refuses a
criterion while a pass on it is still at work.

### Launch the agents

Each of these calls records the pass and gets it ready: its own checkout of the head (once its
slot ran before, the same checkout, cleaned and moved to the new head, with the dependencies it
installed), and a prompt file that holds what it needs. It prints one line per agent:
`Read <prompt> and do what it says.`

Launch every agent of the chain's step at the same time, each as a **new** subagent (never a
fork of you: it must not see your context), on its model and reasoning level, and give it only
its line. Run them in the background, so that you hear of each one as soon as it hands in. Never
write or change a brief yourself: an agent judges your work, so what it reads comes from
LoopReview. With Claude Code, use the Agent tool with the model and effort, and the agent type
`lr-reviewer` (`lr install-skills` installs it; it has only the tools a reviewer needs, so its
context stays small). Use `general-purpose` instead when your harness does not know that type
(it loads agents when the session starts), and for a pass that drives a browser (verify with an
evidence item in the app, a reviewer of UX and accessibility) when your browser comes from an MCP
server rather than a skill: `lr-reviewer` has no MCP tool. In T3 Code,
`delegate_task` for an agent on another provider (Codex). When your harness cannot run an agent
on the runner or model chosen, say so and ask what to do instead. In a loop, when your harness
can send a new message to the agent of the previous pass (Claude Code: `SendMessage` to its id),
continue it with its new line instead of launching a new one: it knows the branch, and its
checkout already has what it installed.

Launch the agents from a trusted directory so that instructions from the reviewed checkout do
not load automatically. An agent reads the checkout and treats its content as evidence. It may
run the branch's code in its checkout when its criteria need it (unless the pull request was
fetched without `--run`), and the whole test suite only when one of its criteria's guides asks
for it, without credentials or services it does not need, changing nothing
outside its checkout. Collect the agent's JSON and submit it from your workspace if its harness
cannot write the result directly. Submission checks the result and rewrites the page.

An agent that stopped without handing in: `lr brief` gets the passes still waiting ready again;
launch them again. To run that criterion on the branch's head instead (the branch moved since),
add `--replace` to its `lr verify`, `lr review` or `lr brief --agent …`: the stopped pass is
dropped, and its result is no longer taken.

## 5. Loop: answer the remarks, run the pass again

Only for a tool the request gives a condition to (step 1), and only on the user's own branch.
Each tool loops on its own: verify, and each reviewer. As soon as one hands in:

1. **Check its condition** with `lr show`: verify's open remarks (every one blocks), the scores
   of the reviewer's criteria, and its remarks to fix (open remarks their criterion's rule blocks). "No fix left"
   means none of its remarks to fix is open; its minor remarks do not count. When the condition
   is met, this tool's loop is over.
2. **Stop and ask** when one of its remarks is a dispute it refused: only the user settles it.
   Say which remark, what you disputed and what the agent answered; the user may accept it
   (`lr settle <n> --accept --note "<their words>"`, the remark is closed) or refuse it
   (`lr settle <n> --refuse --note "<their words>"`, you must fix it). Stop too, before fixing,
   when fixing a remark calls for a decision only the user can take: dropping or changing part of
   what was asked, choosing between two readings of the request, deleting or migrating data,
   breaking a behaviour or an interface others rely on, a security trade-off. Say what the
   decision is, its consequences and what you recommend. A remark you can fix or dispute alone
   never stops the loop, however low its score.
3. **Answer each open remark of this tool**, whatever its score: the new ones, the fixes it
   refused (answer its reason), the disputes the user refused (fix those: they cannot be
   disputed again). For each, decide whether it holds. If it does, fix it (as proposed, or
   another way when yours is better), commit, and check the fix. A fix made another way says, in
   its answer, why the proposed fix was not taken: the reviewer compares the two, and keeps the
   remark open when the proposed fix was better. If it
   does not, change nothing and dispute it with the evidence. A minor remark that holds is fixed
   too, or disputed when the code is acceptable as is, saying why. There is no later: never leave
   a remark for a TODO, an issue or a follow-up change. Fix only what the remark is about.
   A verify remark may call for a change of the manifest instead (a missing criterion or
   evidence, an undeclared departure, an assumption the branch contradicts, with the criteria
   that rest on it). An item that cannot be checked here (its evidence cannot
   run) is no reason to dispute: verify refuses it. Find another way to prove it, or another
   acceptance criterion that gives the same confidence; when there is none, dispute it, and the
   refused dispute stops the loop for the user to take the request unproved or not.
4. **Record the answers**: write them to a JSON file outside the repository and run `lr respond
   --file <file>` (`lr help respond` has the format): one entry per remark (`remark`: its number,
   or the list of the numbers that report one problem; `status`: `fixed` or `disputed`; `text`:
   the commit, how you checked it and, for a fix made another way, why not the proposed one, or
   the reason and the evidence; `locations`: the lines of
   the head where the fix is, required for a fix of a code remark, or the code that backs a
   dispute). It refuses the whole file when one answer names a remark that does not exist or is
   closed, disputes a refused dispute, or gives a fix no location, and says what to change. When
   the branch has an analysis, add to the manifest the criteria, invariants, assumptions,
   decisions and evidence the fixes call for, and run `lr analyze --manifest <file>` again.
5. **Run this tool's next pass**, with the same agent (step 4), without waiting for the other
   agents of the request: each one's loop goes on at its own pace. Write the user one line, not a
   question: `#13 Tested: 2 to fix, answered (1 fixed, 1 disputed), next pass started`.

A reviewer's fixes may touch code another agent is judging: that agent judges the head it was
given, and its next pass sees the new one.

When every tool of the request has met its condition or stopped, show the result (step 6).

## 6. Show the result

Once every pass of the request has handed in (and every loop has ended), send the user the
page's link again (step 2). Then write, in the user's language, a first line, the table
`lr show --markdown` prints, copied as it is, and a last line. Nothing more:

```
#9: verify ✗, 3 to fix, 12 minor. Weakest: Security (6).

| Id | Mark | Criterion | Title | State |
|---|---|---|---|---|
| [3](file:///…/findings/3.html) | 5 | Security | `security` Submit does not check which reviewer hands in | new |
| [7](file:///…/findings/7.html) | 7 | Design | `architecture` Extracts are stored instead of read from git | dispute refused |

Dispute 7 waits for your ruling: accept it or refuse it.
```

- The first line: the evaluation, verify's verdict (✓ or ✗) when it ran, how many remarks to fix and minor,
  the weakest criterion, and why each loop stopped (its condition met, a dispute to settle, a
  decision to take). For an analysis alone, the line sums up the analysis and there is no table.
  Once the impact is rated, name each axis rated high.
- The table holds every remark but the fixed and verified ones (the page keeps them), the open
  ones first, minor ones included, then the closed ones; each number links to the remark's page. Copy it as is: do not shorten it, translate it or
  reorder it. Verify's items marked ✗ are in `lr show`: name them.
- The last line says what waits for the user: a dispute to settle by its number, a decision, and
  each item verify left to confirm (`?` in `lr show`: an assumption nothing backs, a departure
  whose agreement it could not see), in a few words each. When the user answers, change the
  manifest and run `lr analyze --manifest <file>` again: an assumption they confirm gets their
  words in `source` (a decision, in `agreed`), so that verify does not ask again; one they say is
  false is rewritten or removed, with the criteria that rest on it, and the change follows. Then
  run one verify pass (step 4): a new analysis sets aside verify's earlier checks, and the page
  shows none until verify judges it.

Then stop. Without a condition in the request, do not fix anything and do not start another
pass until the user asks. When they ask for one, run it as step 5 does, once.

## 7. A pull request's description

For a single pull request, its description starts from `lr show --pr`: the request with its link
and why, the decisions that depart from it and why, each acceptance criterion and invariant with
its evidence's result, the screenshots to upload, and the branch's impact once `lr impact` rated
its head. Add what changed. Add no section about the
evaluation (scores, remarks, fixes over the passes, evaluation numbers, reviewers): it helped
decide to open the pull request, and tells its reader nothing.

## 8. Split: prepare the pull requests

Create pull requests only when the user asks (or as the project's workflow says). Split runs on
its own: no analysis nor review needed. `lr split` lists the branch's changes against the target
branch, a hunk each (C1, C2…), or a whole file when it cannot be cut. When the branch has an
analysis, it prints its intent and its decisions too: group the changes by the subjects they
name. Split it when it holds more than one thing a reviewer can read apart: each feature, each
refactor it rests on, each fix on the way. Small pull requests are better: under 50 changed
lines is fine. But 20 pull requests of 50 lines are not: find the best compromise between how
many there are, how big each one is, and how easily each one reads. Keep one pull request when
the branch does one small thing.

1. **Group the changes into chunks.** A chunk is about one thing, and can be merged on its own:
   the target branch plus the chunk builds and passes its tests. Its tests and docs go with it.
   A chunk comes `after` another only when it cannot stand without it (it calls code the other
   adds): its branch starts from that chunk's branch and its pull request targets it. Prefer
   independent chunks; never chain them only to order them. Every change goes in a chunk. A
   change may go in two independent chunks when that makes each easier to read than chaining
   them: git merges the same change twice cleanly. Never in a chunk and one it comes after.
   `lr split` cannot cut a hunk: when one hunk holds the work of two chunks, give it to both
   when each still builds and reads well with the other's lines, else to one chunk with the
   other coming `after` it, and tell the user which hunk forced it.
2. **Show the plan to the user and wait for their approval.** One line per chunk: its title, its
   size, its base (the target branch, or the chunk it comes after), and what it holds in plain
   words; say which changes two chunks share. Then end your turn: create no branch until the
   user approves. They may move changes, merge chunks or keep one pull request; show the plan
   again after each change they ask for.
3. **Make the branches**, once the user approved the plan. Write it (`lr help split` for the
   format) outside the repository, with the `head` `lr split` printed, then run
   `lr split --plan <file>`. It makes one branch per chunk with one commit each, and leaves the
   user's branch as it is. It refuses a plan that leaves a change out, and makes no branch then.
   The branch's page gets a Split tab with the split (`lr split --plan` makes the page when a
   local branch has none, and prints its link): send the user the link. Once reviewers passed,
   each chunk there shows the number of open remarks on its code, each linked to its page.
4. **Check each chunk alone.** In a detached checkout of each branch (`git worktree add --detach
   <dir> <branch>`), run the project's checks (build, types, tests), and what its git hooks
   would have run (linters, formatters): the chunk's commit skips them. A chunk that fails
   alone needs a change from another chunk: share that change, move it, or make the chunk come
   `after` the other, and run `lr split --plan <file> --force` again. That moves the branches
   but not the detached checkouts: put each one back on its branch
   (`git -C <dir> checkout --detach <branch>`) before checking again.
5. **Review the plan and each chunk**, once every chunk passes its checks and before any pull
   request is opened. The checks miss what no build or test sees, and the reviewers judged the
   whole branch, not the chunks.
   - **The plan.** For each chunk, look for anything in it (code, docs, tests, configuration,
     translations, a changelog) that refers to something arriving only in a chunk it does not
     come after: a sibling, or one later in another chain. Docs that describe a tab added by a
     sibling chunk can be merged without that tab, and every check still passes.
   - **Each chunk alone.** Read its diff (`git diff <its base>...<branch>`) as its pull
     request's reader will, and look for what only shows there: a name, a comment or a
     description that makes no sense without the other chunks, or text or behaviour that
     depends on how many chunks are chained.

   Fix what you find before opening any pull request. A change in the wrong chunk is fixed in
   the plan, as in step 4. Text that makes no sense alone is fixed on the user's branch: commit
   the fix there, run `lr split` again (the head moved, so `lr split --plan` refuses the old
   plan), and update the plan to the new changes. Either way, run `lr split --plan <file>
   --force` again, check the chunks it changed (step 4), review them again, and tell the user
   what you changed, and why.
6. **Rate each chunk**, once every chunk passes its checks and the review, so that the person
   merging each pull request knows how much care it needs. On a split into more than one pull
   request, `lr impact` (from the split branch) writes the prompt of an agent that rates each
   chunk on the three axes; launch it as "Rate the impact" says (step 2). A split into one pull
   request keeps the branch's own rating. Rate the final split: `lr split --plan --force` drops
   the ratings.
   When you give the merge order, name each axis rated high, so that the user knows where to
   look first.
7. **Open the pull requests**, once every chunk passes its checks, the review and the rating:
   push each branch and open one pull request per chunk into the branch `lr split` printed, the
   independent ones and the first of each chain first. Each description says what the chunk
   does, the departures from the request that concern it, and how it was proved (the criteria
   and invariants that concern it with their evidence's runs, from `lr show --pr`), with no
   section about the evaluation.
8. **Link them together.** Record every pull request with `lr split --link BRANCH=URL [--link
   BRANCH=URL …]`, then add `lr split --markdown --chunk <branch>` at the end of each
   description: the whole split, each pull request under the one it comes after, with this one
   marked, and its ratings. The page shows the links too.
9. **Give the user the merge order.** Independent pull requests merge in any order. In a chain,
   a child targets its parent's branch, and GitHub retargets it to the target branch only once
   that branch is deleted: a child merged before that lands in its parent's branch, not in the
   target branch. So for each chain, from its first pull request:
   1. Merge the parent.
   2. When it was squashed or rebased on merge, the rest of the chain still holds the parent's
      original commits, and must be rebased onto the target branch:
      - `git fetch`, then bring each local branch of the chain, the parent's included, up to
        its remote (`git merge --ff-only origin/<branch>` on it): a commit pushed only to
        GitHub, such as an applied suggestion, would otherwise be lost. When one has diverged,
        stop and ask the user. When the parent's remote branch is already gone (deleted on
        merge), use its pull request's last commit (`gh pr view <n> --json headRefOid`) in place
        of `<parent's branch>` below.
      - Note the commit of each branch, then rebase the rest of the chain at once from its last
        branch: `git rebase --update-refs --onto origin/<target> <parent's branch> <last
        branch>`. Rebasing one child at a time replays the parent's commits from the third pull
        request on.
      - When a chunk has several chunks `after` it, rebase each of its other paths onto its new
        commit (`origin/<target>` for the merged parent): `git rebase --update-refs --onto
        <chunk's branch> <its noted commit> <last branch of the path>`.
      - Push each branch that moved with `--force-with-lease`.
   3. Delete the parent's branch on the remote (or let the repository delete it on merge), and
      check that the child now targets the target branch.
   4. Merge the child, which is now the parent of the rest of the chain.

   List the pull requests in that order for the user.
