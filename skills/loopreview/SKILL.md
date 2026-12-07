---
name: loopreview
description: Get a branch evaluated by LoopReview, in rounds. Write the manifest (the intent, the acceptance criteria, the invariants, the decisions and the evidence), prepare the evaluation with lr prepare and send the user its page's link, run Acceptance (on your own until it scores 10 in a review, once in an analysis), then ask which agents run the detailed review, launch them as subagents with the prompts lr brief writes, and show the result. A next round only when the user asks: answer every point, record the responses in the manifest, run the reviewers again. For the pull request, split a large branch (lr split). Use it when the user asks for a review or an analysis in plain words ("review", "fais une review", "relis ma branche", "évalue ma branche", "analyse ma branche"), for a LoopReview (or lr) evaluation, or to get the branch checked by agents before the PR. Not for ordinary coding tasks.
---

# LoopReview: get your branch evaluated

LoopReview first checks that a branch does what was asked: an agent checks that your acceptance
criteria cover the request, runs your evidence to see each criterion and invariant hold, and
judges your decisions. Then, once the
user says it is fine, agents report the problems they find on the criteria the user picks, each
scored from 0 to 9, each with the code it is about, and the page lists them, each on its own
page with that code: HTML files opened from the disk, with no server. You are the owner of the evaluation: you prepare it, the user chooses the agents,
you launch them and show the result.

It goes in rounds:

- **Acceptance first, until it scores 10** (steps 1 to 3): manifest, Acceptance, and as many
  rounds as it takes you to bring it to 10, on your own. You stop sooner when 3 rounds in a
  row bring no progress, or when a point needs the user's decision (step 3). When the user asks
  for an **analysis** rather than a review ("analyse ma branche"), Acceptance runs once and you
  fix nothing: the branch may not be theirs.
- **Then the detailed review** (steps 4 to 6), once the user says Acceptance is fine. You fix
  nothing in it: stop after its result.
- **A next round of the detailed review only when the user asks for one** (step 7): you answer
  every point the previous round left (fix it, or dispute it with a reason), record each answer in
  the manifest, and the reviewers judge the answers and the code again. Then you show the
  result and stop again, unless the user asked you to iterate: then you run rounds on your
  own until nothing blocks the change, 3 at most (step 6). These rounds run the reviewers
  without Acceptance; it runs once when the series of rounds ends (step 6).
- **Split, when the user asks for the pull request** (step 8): a large branch becomes several
  pull requests, each mergeable on its own, after the user approves the split.

## 1. Commit, then write the manifest

`lr` evaluates the commits of the branch, not your working tree: commit everything first.

Write the manifest, a JSON file kept outside the repository (so you don't commit it). Run
`lr help manifest` for the format and a full example. It answers five questions, for a user who
has not seen the code and reads the page in a minute:

- `intent`: why does the change exist? `request` is what was asked, as it was asked: the issue,
  the ticket or the user's first prompt, kept short, with its `link` when there is one, and a
  `media` picture when one came with it (a mockup). Not what the branch ended up doing, and not
  the history of the conversation. `why` is the problem it solves, in one or two sentences.
  `context` (optional) is what helps to judge the change but cannot be checked in the branch:
  real-use volumes, what happens elsewhere, what comes next. Every reviewer reads it.
- `acceptance_criteria` (at least one): how will we know it is done? Each `what` is one checkable
  thing the user sees or can do. Together they cover the request: before preparing, split it into
  the things one can check, one criterion each. Acceptance names a missing one and scores the
  coverage low.
- `invariants` (required, an empty list when there is none): what must the change not break?
  Each `what` is behaviour that must still hold (a reader who is not signed in still sees the
  article), with an optional `why`.
- `decisions` (required, an empty list when there is none): which choices and trade-offs shaped
  the change? A gap the request left ("too long" means 2,000 characters), a technical choice, a
  trade-off accepted for a first version, something kept as is. `what` says it in one sentence;
  `why` gives the reason the reviewer will weigh. A decision that departs from the request (it
  asked otherwise, or the change does more) has `departs: true`: declare every one, Acceptance
  finds the undeclared ones and scores them low. When a departure's reason is that the user
  agreed, give where in `agreed` (a link, their words): without it, Acceptance leaves it for the
  user to confirm.
- `evidence`: what proves it works. Each item names in `proves` the ids of the criteria and
  invariants it proves, says how to run it without guessing (`how`: a command, a test that fails
  on the base, steps in the app with the screenshot to take, with no Playwright version) and what
  one should see (`expect`), with the `files` running it needs (a script, test data). Every
  criterion and every invariant needs one; for an invariant, a test that already exists will do.
  Acceptance runs it: give no output.
- `language`: the language the user writes in this thread ("French"). Write every sentence of
  the manifest in it, titles, captions and diagram labels included; the reviewers write in it too.
  The commands, code and file names in `how` stay as they are.
- `diagrams` for a change of more than a few files: a data model, a flow with its error paths, or
  states.
- `files`: a document that helps to judge (a spec, a log). A measure goes in evidence, with how it
  was measured; a constraint is an invariant; a trade-off is a decision; the rest is context.

How to write a sentence the user understands (`lr prepare` refuses what breaks the first three):

- One statement with a verb, not a heading and a list after a colon.
  Not "Short text: limits in the manifest, rules for reviewers",
  but "`lr prepare` refuses a manifest title over 80 characters".
- Nothing the user cannot open: no file names, no finding ids, no evaluation numbers.
  The steps of an evidence item (`how`) may name files and commands.
- Short: the `what` of a criterion, an invariant or a decision 100 characters, the intent's
  `why` 300, any other `why` and an `expect` 160.
- The user's words, not the code's: what they see or do, not the function or the field that does it.
  Put a command or a field the user types in backticks.

When the change cannot meet the request as asked, say so in a departing decision rather than
stretch the request: the request stays what was asked.

Write only what is true: the agents check every item against the code, and a false claim scores
low. Paths in the manifest are relative to the manifest file, and may only point inside the
repository or the manifest's folder.

## 2. Prepare the evaluation and send its page's link

```sh
lr prepare --manifest <file> [--base B] [--head H]
```

Name no evaluation id in the commands that follow: `lr brief`, `lr show` and `lr page` take the
latest evaluation of the current branch. Other sessions may prepare evaluations at the same time,
so the next number is not yours to guess.

Every evaluation covers the branch's full diff from its merge base with the target branch
through its current head. On follow-up rounds, keep the same target branch and evaluate the
updated head. Use the repository's default branch when the user has not specified a target.
Use a narrower range, such as the latest commit or the changes since the last round, only
when the user explicitly requests that scope.

`lr prepare` checks the manifest and writes the evaluation page. The output gives the page's
path and its `file:///` link. Before you ask anything, send the user that link, clickable, in
its own message, with a short summary of the step. Do not display the page in your harness (an
HTML preview): its navigation does not work there. `lr page --open` opens it in their
browser. Never put the link inside a question: a question dialog may hide the rest of the
conversation. The page opens on its Request tab: the intent, the acceptance criteria, the
invariants, the decisions and the evidence, the rest of your manifest folded below.

## 3. Acceptance

Acceptance is LoopReview's own check, apart from the criteria: first, before the detailed review,
then once at the end of each series of its rounds (step 6). It judges
whether the acceptance criteria cover the intent and whether each decision holds, and runs each
evidence item, saving what it saw (its output, its screenshots) for the page, to score each
criterion and invariant from it. It does not judge
the code: it raises no finding. Its verdict is on the Request tab; its items below 10 are points
too, listed apart on the Review tab and not counted among the points to fix.

**Its agent**, in this order:

1. the one the user names in their request ("review with Opus high");
2. else the user's default: `lr config` prints it;
3. else ask the user, in one line, which agent runs it (a model and a reasoning level), then
   whether to keep it as their default; if they say yes, `lr config acceptance RUNNER[:MODEL][@EFFORT]`.
   They may change it later the same way (`lr config acceptance --unset` removes it).

```sh
lr brief --acceptance                                # the user's default
lr brief --agent RUNNER[:MODEL][@EFFORT]=acceptance  # the agent the user named
```

Acceptance runs the evidence: launch it in a harness where it can install, build, start the
app and drive a browser.

Launch it as step 5 says. **Acceptance iterates on its own until it scores 10**, without waiting
for the user: while it scores below 10, run a next round (step 7) with Acceptance alone and the
same agent. Answer each item below 10: fix it in the code or in the manifest (a missing
criterion or evidence, an undeclared departure), or dispute it with the evidence; commit, `lr prepare`,
and run Acceptance again. After each round, write the user one line, not a question:
`#13 Acceptance: 8/10, fixing: no evidence proves that an empty comment is refused`.

**An analysis does not iterate.** When the user asks for an analysis ("analysis", "analyse",
"analyse ma branche") rather than a review, run Acceptance once, fix nothing and commit nothing,
and show its result as below: the user may be reading a branch they are not responsible for. A
next round runs only when they ask for one (step 7). When they then ask you to fix the points,
the analysis becomes a review: iterate as above, unless they ask for a single round.

Stop at the first of these:

- Acceptance scores 10;
- 3 rounds in a row bring no progress: none of the last two beats the best score reached
  before them. With 7, 8, 7 you go on (round 2 beat 7); with 7, 8, 7, 8 or 7, 7, 7 you stop;
- an item is one the user must decide, because of what fixing it would cause: dropping or
  changing part of what was asked, choosing between two readings of the request, deleting or
  migrating data, breaking a behaviour or an interface others rely on, a security trade-off.
  Stop before fixing it, even in round 1. An item you can fix or dispute alone never stops the
  rounds, however low its score;
- Acceptance disagrees with one of your disputes: only the user can settle it (step 7). Answer
  its reason with a fix in the next round, or stop and let the user settle it.

Then send the page's link again (step 2) and write, in the user's language:

```
#14 Acceptance: 8/10, no progress in 3 rounds. The request is not met: one evidence item fails.
- 5/10 Criterion "The Review lists the worst point first": its evidence failed, the order is by file
- 6/10 Cover the intent: no criterion says that an empty comment is refused
Say when it is fine for the detailed review, or tell me what to do with these points.
```

- The first line: the score, and why you stopped (10, no progress in 3 rounds, the
  decision the user must make, a dispute to settle, or an analysis). For a decision, say what it is, its
  consequences, and what you recommend.
- The decisions, the coverage, the criteria, the invariants and the evidence scored below 10,
  with what keeps them from 10 (`lr show` prints them).
- When Acceptance disagrees with a dispute, say so with the point's number (`lr show` lists
  the contestations to settle by number): the user may refuse it or accept it.
- Then stop. Do not offer the detailed review until the user says Acceptance is fine. When they
  answer the decision or ask for more rounds, iterate again the same way: the count of rounds
  without progress starts over.

## 4. Ask the user which agents run the detailed review

Only once the user says Acceptance is fine. Never choose the agents yourself, unless the user
already told you which. Ask in one plain message, not with a question tool: a table of the
criteria with your recommendation and its reason, then the table of the models' codes, so that
the user answers every criterion at once in a few characters. Then end your turn and wait for the
answer.

```
| code | criteria       | model      | reason                                 |
|------|----------------|------------|----------------------------------------|
| 1B   | Code quality   | Sol high   | 3 short helpers, shared with approach  |
| 2F!  | No new bugs    | Opus high  | many failure paths to trace            |
| 3F!  | No regressions | Opus high  | squash-merge callers to follow         |
| 4B   | Clear approach | Sol high   | one choice, same code as quality       |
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

- The criteria are those `lr prepare` printed under "ask for each criterion", every one of them,
  numbered from 1 in the `code` column only: they come from the user's criteria files
  (`lr criteria` lists them again), so they may not be LoopReview's own. Write a `|` in any
  cell, a name or a reason, as `\|`, so that it does not split the row. When two criteria have the same
  name, add each one's id in brackets (`Compatibility (compat-api)`).
- `code` is your recommendation for the row, written as the user would answer it: the
  criterion's number, the model's code, then `!` when the criterion gets an agent of its own.
- `model` is the agent you recommend, a model and a reasoning level, or `none` when you
  recommend not evaluating the criterion.
- `reason` says in **6 words at most** (count them before you send) why the model, its reasoning level and the agent (its own or
  shared) fit what the criterion has to judge in this change: what there is to judge, how deep
  it goes, what it shares with the criteria on the same agent. For `none`, what you found that
  leaves the criterion nothing to judge. Always from this change, never a rule (not "always",
  not "on its own agent"), and never what the change does without why it calls for this agent.
- The models' table is the one above, with its codes fixed so that they stay the same from one
  review to the next: leave out the row of a model you cannot launch, without moving the other
  codes; `None` is always Q. Each model runs on the runner that offers it (Opus and Fable on
  `claude`; Sol on `codex`, as `gpt-6.2-sol`): write that runner in the `--agent` specs. Leave
  out the row of a model no runner of `lr` offers (Astra today). A model
  or a level that has no code (`claude`: max; `codex`: minimal; a runner's default model) is
  written in words, in the `code` column too (`3 Opus max!`); the user may answer in words the
  same way.
- Recommend `none` for each criterion that cannot find anything in this project and this
  change: Tested when the project has no tests (no test files, no test command, no test step in
  its CI), Docs in sync when it has no documentation the change could touch, UX and
  accessibility when the change touches nothing people see, Performance when no code runs on a
  hot path or large data. The size of the change shapes your recommendation, never whether a
  criterion is evaluated: a small change still has code to judge. When you are not sure, recommend an agent.
- When `lr prepare` printed No new bugs (`bugs`) or No regressions (`regressions`), always
  recommend for them a dedicated agent at a high reasoning level, never `none`: every change, a
  skill's or a prompt's text included, can misbehave or break something, and finding it takes
  tracing what the change sets off. The user may still answer `none`.
- Recommend, for the criteria you evaluate, from what each criterion's question asks and what
  the change is. With LoopReview's criteria: a small bug fix needs `bugs`, `regressions` and
  `tests`; a feature or a refactor adds `quality`, `architecture`, `approach` and `docs`;
  `security` for anything touching input, auth, files, dependencies or the network;
  `performance` for code on a hot path or large data; `ux` for anything people see (a screen, a
  command's output, a message).
- Recommend a dedicated agent by default. Recommend a shared one only for criteria that have
  little to judge in this change and look at the same thing (`quality` and `approach` on a small
  refactor, `docs` and `ux` on a change of a command's output): a shared agent costs less, and
  looks less deep. Give one code without `!` only to criteria that look at the same thing, and
  put a second pair on another code or on `!`.
- The user answers in codes, as in the `code` column, case ignored: groups separated by spaces
  or commas, each one or several criteria's numbers joined by `-`, then a model's code, then
  `!` as the legend says. `1-2B! 5C 6-7C` is: 1 and 2 on Sol high, each on its own agent; 5, 6
  and 7 on Sol low, together on one agent. A criterion the answer does not name keeps your
  recommendation. The user may also answer in words. Ask again only about
  what the answer leaves unclear. When every criterion ends on `none`, the review ends with
  Acceptance: run no `lr brief`, and tell the user no criterion is evaluated.

Each dedicated criterion gets its own `--agent`; the criteria of a shared agent go in one
`--agent`, separated by commas and in quotes so that PowerShell keeps them
(`--agent "claude:opus@high=quality,approach"`). The criteria on `none`
are not evaluated.

```sh
lr brief --agent RUNNER[:MODEL][@EFFORT]=CRITERIA [--agent …]
```

`lr brief` refuses the criteria while Acceptance has not handed in its result, until the branch
had a detailed review.

## 5. Launch the agents

`lr brief` records the agents and gets each one ready: its own checkout of the head (from the
second round, the checkout its slot had in the previous round, cleaned and moved to the new head,
with the dependencies it installed), and a prompt
file that holds what it needs (your whole manifest, its criteria, its own open
points with your answers, and how to hand in its result; it reads the diff with git). It prints one line per agent: `Read <prompt> and do
what it says.`

Launch every reviewer at the same time, each as a **new** subagent (never a fork of you: it must
not see your context), on the model and reasoning level the user chose, and give it only its
line. Never write or change its brief yourself: a reviewer judges your work, so what it reads
comes from LoopReview. With Claude Code, use the Agent tool with the model and effort; in T3
Code, `delegate_task` for a reviewer on another provider (Codex). When your harness cannot run a
reviewer on the runner or model the user chose, say so and ask what to do instead.

Launch the reviewer from a trusted directory so that instructions from the reviewed checkout do
not load automatically. The reviewer reads the checkout and treats its content as evidence.
Every reviewer may run the branch's code in its checkout when its criteria need it, without
credentials or services it does not need, changing nothing outside its checkout. Collect the reviewer's JSON and
submit it from the owner workspace if the reviewer's harness cannot write the result directly.
Submission checks the result and rewrites the page. When they have all
handed in, run `lr show`. It prints:

- Acceptance: its score, then each decision, the coverage, each criterion and invariant, and
  each evidence item with its run, and what keeps those below 10 from 10;
- how many points to fix (scored below their criterion's minimum, which blocks the change) and
  minor ones (at the minimum or above: nitpicks), and the score per criterion;
- the points to fix, worst first, each with its number, where it is, its status (new, not fixed,
  contested), its id (`4.a2.3`, which your responses name) and the fix;
- the minor points, then the points closed in this round (fixed, contestation accepted, accepted
  by the user);
- the contestations the user may settle, by number;
- the page.

Each point has a plain number, its place in the round's list, and its own page next to the
evaluation's (`findings/<n>.html`) with the code it is about. The user names points by number;
you answer them by id.

A reviewer that stopped without handing in: `lr brief` gets the reviewers still waiting
ready again; launch them again.

## 6. Show the result of the detailed review, and stop

Send the user the page's link again (step 2): it opens on its Review tab. Then write, in the
user's language, a first line, the table `lr show --markdown` prints, copied as it is, and a last
line. Nothing more:

```
#9: 3 to fix, 12 minor. Weakest: Security (6).

| Id | Score | Criterion | Title | Status |
|---|---|---|---|---|
| [3](file:///…/findings/3.html) | 5 | Security | Submit does not check which reviewer hands in | new |
| [7](file:///…/findings/7.html) | 7 | Best approach | Extracts are stored instead of read from git | contested, reviewer disagrees |
| [11](file:///…/findings/11.html) | 6 | Code quality | Location check accepts paths outside the repo | fixed |

Ask for another round when you want, or to iterate; you may settle a contestation in it by its number: refuse it or accept it.
```

- The first line: the evaluation, how many points to fix and minor, and the weakest criterion.
- The table holds every point still open, minor ones included, then those closed in this round;
  each number links to the point's page. Copy it as is: do not shorten it, translate it or
  reorder it.
- A contested point the reviewers agree with is closed; one they disagree with goes on to the
  next round, unless the user settles it by its number.

The first detailed review needs no Acceptance at its end: it ran just before, at 10 or as the
user accepted it. After a next round (step 7), unless the user asked to iterate, that round ends
the series: run Acceptance first, as **The end of a series of rounds** says below, and show the
result only then.

Then stop. Do not fix anything, and do not start another round, until the user asks for one.

**When the user asks to iterate** ("iterate", "up to 3 rounds", "iterate until 9"): run next
rounds (step 7) one after the other, without stopping between them, each with the same
reviewers and without Acceptance, minus the criteria step 7 leaves out: name those in the result,
each with its reason. Stop at the first of these:

- nothing blocks the change: `lr show` lists no point to fix (no finding below its criterion's
  minimum). The minor findings left do not count: you answered them, and fixing them was a
  bonus. When the user gave a score ("until 9"), every criterion must also reach it;
- 3 rounds are done;
- a contestation the reviewers disagree with waits for the user to settle it.

**The end of a series of rounds**: once a series of next rounds stops, whether the user asked for
one round or to iterate, run Acceptance once on its last round, after its reviewers, with its
agent (step 3): `lr brief --acceptance`, or `--agent …=acceptance`. It runs the evidence again
after the fixes. Then show the result (this step), its score in the Acceptance column, and ask
the user what to do next. Below 10, its own loop (step 3) takes over first: prepare each of its
rounds with `lr prepare --manifest <file> --acceptance-loop`, which runs Acceptance alone and
shows no earlier result, until the loop stops; then show the result. When the user then asks for
a round of the detailed review, prepare it without `--acceptance-loop`: it runs the reviewers
again, even when the user accepted Acceptance below 10.

When the user asks for a fresh start that does not answer the previous round,
run steps 1 to 6 again with `lr prepare --fresh`: it is a new round 1, and the next round answers
its points. Its reviewers do not get the rounds before it; the points the user closed stay
closed.

## 7. A next round

A next round runs when the user asks for one, or on your own while Acceptance iterates
(step 3). In that loop, the round has Acceptance alone, and you send neither the page's link nor
the result of step 6 between rounds: only the one-line progress, until the loop stops. After a
detailed review, prepare each round of that loop with `--acceptance-loop` (step 6).

1. **The agents.** In Acceptance's loop (step 3), the round runs Acceptance alone, with the same
   agent. When your harness can send a new message to the previous round's Acceptance subagent
   (Claude Code: `SendMessage` to its id), continue it with its new prompt instead of launching a
   new one: it knows the branch and its checkout already has what it installed. A round of the
   detailed review runs its reviewers only, together, without Acceptance: Acceptance runs once
   when the series of rounds ends (step 6), and the page and `lr show` give its latest result
   until then. They are the reviewers of the last round that had a detailed review, as they
   were: the `lr show` command `lr prepare` printed (with `--other-branch` when it needs one) ends
   with their `--agent` specs; leave Acceptance's out. Take out of a spec a criterion this round
   no longer has (`lr prepare` lists this round's criteria), and the spec itself when none is left. Do not ask with the table of step 4:
   the user names a change in words when they want one ("bugs on Opus xhigh this time"), and may
   drop or add criteria. When no round since the first (or the fresh one) had a detailed review,
   there are none to reuse: ask with the table of step 4, as `lr prepare` says. Leave out, and
   name with its reason, a criterion the fixes left with nothing to find (step 4), unless one of
   your responses is on one of its points: only its reviewer judges them.
2. **The contestations the user settles** are those they named in their request, by their
   point's number on the previous round's page: refused ones go in `declined`, accepted ones in
   `accepted`, as numbers. Do not ask about the others.
3. **Every point the previous round left gets an answer**, whatever its score:
   - each of its findings (`lr show <previous id>` lists them all with their ids, and `--json`
     adds their details under `findings`);
   - each Acceptance item below 10, by its item (`coverage:intent`, `evidence:page`);
   - each fix its reviewers judged `not_fixed`, and each dispute they disagreed with;
   - each contestation the user refused: it must be fixed now, not disputed again;
   - each response to a reviewer's point given in a round no reviewer ran in (one of
     Acceptance's own loop, shown as `fixed, not checked` or `contested, not checked`): nobody
     judged it, so give it again for this round's reviewers.

   For each, decide whether it holds. If it does, fix it as proposed (`fixed`), or another way
   when the proposed fix is wrong (`other_fix`, saying why); commit, and verify the fix. If the
   problem does not hold, change nothing and dispute it (`disputed`) with the evidence. When
   the reviewers disagreed with a dispute, answer their reason, or fix it. Fix only what the
   point is about.
4. **Update the manifest**: one entry in `responses` per point (`finding`: its id, or the list
   of the ids that report one problem; `status`: `fixed`, `other_fix` or `disputed`;
   `text`: the commit and how you verified it, or the reason and the evidence; `locations`: the
   lines of the new head where the fix is, required for a fix of a finding, or the code that
   backs a dispute), and the contestations the user settled in `declined` and `accepted`. Add the criteria, invariants,
   decisions and evidence the fixes call for. `lr help manifest` has the format.
5. **Prepare the round**: `lr prepare --manifest <file>`, same target branch. It refuses a
   manifest that leaves a point unanswered, names a point that is not open, or disputes a
   refused contestation, and lists what to change: fix the manifest and run it again.
6. Send the page's link, run the reviewers (steps 2 and 5), and show the result (step 6), or go
   on with the next round when you iterate; at the end of the series, run Acceptance (step 6).
   In Acceptance's loop, run Acceptance alone and send neither the link nor the result (above).
   The reviewers give a verdict on each response of their criteria: a fix holds or not, they
   agree with a dispute or not. Each point's page shows its code before and the code your answer
   points at after.

## 8. Split: prepare the pull requests

Create pull requests only when the user asks (or as the project's workflow says). Before the
first one, look at the branch: `lr split` lists its changes against the base, a hunk each (C1,
C2…), or a whole file when it cannot be cut. Split it when it holds more than one thing a
reviewer can read apart: each feature, each refactor it rests on, each fix on the way. Small pull
requests are better: under 50 changed lines is fine. But 20 pull requests of 50 lines are not:
find the best compromise between how many there are, how big each one is, and how easily each
one reads. Keep one pull request when the branch does one small thing.

1. **Group the changes into chunks.** A chunk is about one thing, and can be merged on its own:
   the base plus the chunk builds and passes its tests. Its tests and docs go with it. A chunk
   comes `after` another only when it cannot stand without it (it calls code the other adds):
   its branch starts from that chunk's branch and its pull request targets it. Prefer
   independent chunks; never chain them only to order them. Every change goes in a chunk. A
   change may go in two independent chunks when that makes each easier to read than chaining
   them: git merges the same change twice cleanly. Never in a chunk and one it comes after.
   `lr split` cannot cut a hunk: when one hunk holds the work of two chunks, give it to both
   when each still builds and reads well with the other's lines, else to one chunk with the
   other coming `after` it, and tell the user which hunk forced it.
2. **Show the plan to the user and wait.** One line per chunk: its title, its size, its base
   (the base branch, or the chunk it comes after), and what it holds in plain words; say which
   changes two chunks share. The user may move changes, merge chunks or keep one pull request.
3. **Make the branches.** Write the plan (`lr help split` for the format) outside the repository,
   with the `head` `lr split` printed, then run `lr split --plan <file>`. It makes one branch
   per chunk with one commit each, and leaves the user's branch as it is. It refuses a plan that
   leaves a change out, and makes no branch then. The evaluation page of this head gets a Split
   tab with the split.
4. **Check each chunk alone.** In a detached checkout of each branch (`git worktree add --detach
   <dir> <branch>`), run the project's checks (build, types, tests), and what its git hooks
   would have run (linters, formatters): the chunk's commit skips them. A chunk that fails
   alone needs a change from another chunk: share that change, move it, or make the chunk come
   `after` the other, and run `lr split --plan <file> --force` again. That moves the branches
   but not the detached checkouts: put each one back on its branch
   (`git -C <dir> checkout --detach <branch>`) before checking again.
5. **Review the plan and each chunk**, once every chunk passes its checks and before any pull
   request is opened. The checks miss what no build or test sees, and LoopReview's rounds
   reviewed the whole branch, not the chunks.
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
6. **Open the pull requests**, once every chunk passes its checks and the review: push each branch and open one pull
   request per chunk into the branch `lr split` printed, the independent ones and the first of
   each chain first. Each description says what the chunk does, the departures from the request
   that concern it, and how it was proved (the criteria and invariants that concern it with
   their evidence's runs, from `lr show --pr`), with no section about the evaluation.
7. **Link them together.** Record every pull request with `lr split --link BRANCH=URL [--link BRANCH=URL …]`, then
   add `lr split --markdown --chunk <branch>` at the end of each description: the whole split,
   each pull request under the one it comes after, with this one marked. The page shows the
   links too.
8. **Give the user the merge order.** Independent pull requests merge in any order. In a chain,
   a child targets its parent's branch, and GitHub retargets it to the base only once that
   branch is deleted: a child merged before that lands in its parent's branch, not in the base.
   So for each chain, from its first pull request:
   1. Merge the parent.
   2. When it was squashed or rebased on merge, the rest of the chain still holds the parent's
      original commits, and must be rebased onto the base:
      - `git fetch`, then bring each local branch of the chain, the parent's included, up to
        its remote (`git merge --ff-only origin/<branch>` on it): a commit pushed only to
        GitHub, such as an applied suggestion, would otherwise be lost. When one has diverged,
        stop and ask the user. When the parent's remote branch is already gone (deleted on
        merge), use its pull request's last commit (`gh pr view <n> --json headRefOid`) in place
        of `<parent's branch>` below.
      - Note the commit of each branch, then rebase the rest of the chain at once from its last
        branch: `git rebase --update-refs --onto origin/<base> <parent's branch> <last
        branch>`. Rebasing one child at a time replays the parent's commits from the third pull
        request on.
      - When a chunk has several chunks `after` it, rebase each of its other paths onto its new
        commit (`origin/<base>` for the merged parent): `git rebase --update-refs --onto
        <chunk's branch> <its noted commit> <last branch of the path>`.
      - Push each branch that moved with `--force-with-lease`.
   3. Delete the parent's branch on the remote (or let the repository delete it on merge), and
      check that the child now targets the base.
   4. Merge the child, which is now the parent of the rest of the chain.

   List the pull requests in that order for the user.

For a single pull request, its description starts from `lr show --pr`: the request with
its link and why, the decisions that depart from it and why, each acceptance criterion and
invariant with its evidence's result, and the screenshots to upload. Add what changed. Add no section about the evaluation (scores, findings, fixes over the
rounds, evaluation numbers, reviewers): it helped decide to open the pull request, and tells its
reader nothing.
