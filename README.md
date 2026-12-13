<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Evaluate a branch with AI agents before you review it. Each agent reports the problems it finds,
with what each does and who meets it, from which lr tells what blocks, each with the code it is about, inside the diff or outside it (the caller the
change breaks, a file that must change too). The page lists them, each on its own page with its
code. It is a single HTML file: no server runs.

Why lr is built this way, problem by problem: [Why LoopReview](docs/why-loopreview.md), a short
slide deck for a first read.

## Five tools, one pass each

LoopReview is five tools an agent chains from a request in plain words. Each call runs one pass
and stops: how many passes run, and when to stop, is the request's call, not lr's.

| Tool         | What one call does                                                                                         |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| `lr analyze` | Records what was asked and how to see it is done: the owner's manifest. Runs no agent.                      |
| `lr verify`  | One agent checks the change does what was asked: it runs the evidence, makes each criterion's human proof, and judges the decisions, not the code. Each item is ✓ or ✗, with no score. |
| `lr review`  | One reviewer judges the code on the criteria the user picks, with the analysis or the diff alone.           |
| `lr impact`  | One agent rates how much care the change needs: blast radius, behavioral complexity, potential damage.      |
| `lr split`   | Groups the branch's changes into pull requests, each reviewable and mergeable on its own.                   |

None of them needs another first, except verify, which judges an analysis. A reviewer hands in its
result with `lr submit`, which checks it: a summary below 10 or a ✗ says what is wrong, a sentence
has at most 25 words, and no file name, id or number.

## Impact

`lr impact` gets an agent, a new subagent of its own, to rate how much care a change needs, so
that the person who reviews and merges it knows where to look hard. Three axes, each low, medium
or high, on its own: **blast radius** (how far a fault can reach), **behavioral complexity** (how
hard the change is to get right, not how many lines it changes) and **potential damage** (how bad
a fault is where it lands: criticality, consequence, recovery). The agent hands in a level for
each axis with why and the code it is based on, with `lr impact --submit <file>`, which refuses a
change or an axis left out, code that is not there, and ratings of another head.

It runs whenever you want, and the `loopreview` skill runs it after each `lr analyze` and after
each split into more than one pull request. On a branch, it rates the change as a whole: the
Analysis tab and `lr show --pr` show it, and once the branch moves, the page says it was rated on
an older head until `lr impact` rates it again. When the branch's head was split into more than
one pull request, it rates each one: the Split tab and `lr split --markdown` show them.
`--branch` rates the branch as a whole even then.

## The living manifest

A branch has one evaluation per target branch, which lives as long as the branch, and every tool
adds to it: its page gets the result of each call. It holds the analysis (when `lr analyze` ran),
every pass of verify and of the reviewers, every **remark** they raised, and the owner's answers.
There are no rounds: each remark carries its own state (new, fixed to verify, fixed and verified,
fix refused, disputed to judge, dispute accepted, dispute refused) and the history of how it got
there. A remark's number is given in the order the passes handed in, and never changes.

A pass of verify or of a reviewer judges its own open remarks, answered or not, then looks for new
ones. lr never refuses a pass because remarks wait for an answer: the owner decides when to run
the next one. Analysing the branch against another target starts a separate evaluation, and so
does a branch deleted and made again under the same name (lr marks a branch in its git config,
which git removes with the branch), or renamed: the evaluation stays with the name it was analysed
under.

## Chained requests

The agent with the `loopreview` skill reads the request and chains the tools; the request says how
many passes and when to stop:

| The request                                      | What the agent runs                                                                                   |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| "review my branch"                               | `lr analyze`, then one pass of `lr verify` and of the reviewers the user picks.                        |
| "analyse PR 12"                                  | `lr analyze --pr 12`, once.                                                                           |
| "analyse then verify PR 12"                      | `lr analyze --pr 12`, then `lr verify --pr 12` once. It fixes nothing on a pull request it does not own. |
| "align my branch"                                | `lr analyze` and `lr impact`, then `lr verify`, answers its remarks (`lr respond`), `lr verify` again, until a pass leaves no verify remark open. |
| "review the tests until no fix is left"          | `lr review --criterion tests`, fixes and answers, again, until no remark of tests is open.             |
| "review the performance of PR 12"                | `lr review --criterion performance --pr 12`, once, with no analysis.                                   |
| "rate the impact of my branch"                   | `lr impact`, once. The agent runs it after each `lr analyze` too.                                      |
| "split it for the pull requests"                 | `lr split`, a plan the user approves, `lr split --plan`, then `lr impact` on more than one.            |

A tool loops only when the request gives a condition, and each reviewer of a request loops on its
own. On a pull request the user does not own, each tool runs once and the agent changes no code. A
remark the owner disputes goes back to its reviewer; a refused dispute stops the loop until the
user settles it (`lr settle`), so a wrong remark cannot make a loop endless.

## Criteria

What a reviewer can evaluate, by default:

| Criterion            | The question the agent answers                                                          |
| -------------------- | --------------------------------------------------------------------------------------- |
| Code quality         | Is the changed code easy to read and in line with the project's conventions?            |
| Design               | Is this the simplest design that fits how the project is built?                         |
| No new bugs          | Does the new code misbehave for some input or failure?                                  |
| No regressions       | Does the change break something that used to work, inside or outside the repository?   |
| Tested               | Would a test fail if someone broke this change, with no test it does not need?          |
| Security             | Does the change open a security, privacy or supply-chain risk?                          |
| Performance          | Does the change stay fast and light at realistic sizes?                                 |
| UX and accessibility | Can every user understand and use what the change shows them, errors included?          |
| Docs in sync         | Do the docs still describe what the code does?                                          |

Pick only the criteria a change needs (a one-line fix rarely needs "Design"), and give
them to as many agents as you like, each with its runner, model and reasoning level: one agent
per criterion looks deeper, one agent for all costs less. Agents do not only read: they run the
tests and try edge cases in their own checkout.

## Your own criteria

Each criterion is a Markdown file, and the files of one folder are all the criteria: 5 files
are 5 criteria. LoopReview takes the first folder that exists:

1. `.loopreview/criteria/` committed on the evaluation's base branch, for the whole team;
2. `~/.loopreview/criteria/`, yours, for all your projects;
3. else its own nine, above.

`lr criteria init` writes the nine into `~/.loopreview/criteria/` (`--local`: into the
repository) to start from: edit them, remove those you do not want (no `tests.md` if you never
write tests), add your own. `lr criteria` lists the criteria in use and where they come from.
Use `lr analyze --worktree-criteria` or `lr review --worktree-criteria` when you want to try policy changes from a trusted local checkout.
The file's name is the criterion's id (`docs.md` is `docs`):

```markdown
---
name: Documented
question: Is the change documented where users look?
blocks: breaks, misleads
reach: normal, maintainer
order: 8
---

Read the README and the help of every command the change touches…
```

`name` shows on the page, `question` and the text below the front matter tell the agent what to
look at; `blocks` and `reach` say which findings on it block the change. A criterion names no
manifest items any more: lr refuses a file that still has a `judges:` line, which an older
`lr criteria init` wrote; delete that line. A reviewer gives no
score to a finding: it says what the problem does to who meets it (its harm: `breaks`,
`misleads`, `slows` or `polish`) and who meets it (its reach: `normal` users, the
`maintainer` only, or a `rare` case). A finding blocks when its harm is in `blocks` and its reach
in `reach` (`all` lists every one; `blocks: none`, no finding blocks); the others are minor: the
owner fixes them now or keeps the code as is. Without them, what breaks or misleads normal users blocks. lr derives each
finding's score from its two facts, from 3 (breaks for normal users) to 9 (polish), and each
criterion's score from its worst open finding. LoopReview's own rules: every security finding
blocks; on code quality, design and docs, what breaks or misleads users or
the maintainer; on bugs, regressions and tests, what breaks or misleads anyone, rare cases too; on
performance, what breaks or slows users; on UX, what breaks or misleads users. Each guide says how its harms and reaches read. `order` sorts the criteria
(by name otherwise). Each evaluation keeps the criteria it
was analysed or reviewed with. Verify is not one of them: `verify.md` is refused.

Every criterion's summary below 10 says what keeps it from 10, and every ✗ of verify what fails,
precisely enough for the owner to fix it: `lr submit` refuses a result that does not. On the
page, a ✗ shows the reason on hover. What a reviewer writes is read at first reading: short
sentences in plain words, no file name, id or evaluation number, and a note on a ✗ that says
only what fails and what to do. `lr submit` refuses a sentence of more than 25 words, a file name, an id or a number.

## Answering remarks

1. The owner fixes the remarks that hold, commits, and answers the open remarks with
   `lr respond --file answers.json` (`lr help respond`): each one fixed (where the fix is, at the
   new head) or disputed (why the remark is wrong, or, for a minor remark, why the code is
   acceptable as is). There is no later: a remark is fixed in this change or left as it is. A fix refused by a reviewer is answered again;
   a dispute you refused must be fixed. lr refuses an answer to a remark that does not exist or is
   closed. Nothing forces an answer to every remark.
2. You may settle a refused dispute by its number, with `lr settle <n> --accept|--refuse --note
   "…"`: accepted, the remark is closed; refused, the owner fixes it.
3. On the branch's next commits, `lr analyze` again keeps the evaluation, its passes and its
   remarks: a changed manifest makes a new analysis, the same one keeps it.
4. The next pass of each reviewer judges the open remarks of its criteria: a fix holds or not, a
   dispute is right or not, an unanswered remark holds or is gone. Then it hunts again over the
   whole change. Each remark's page shows its history: the code raised, the owner's answers with
   their code, the verdicts. A verify pass runs the evidence again, but for an item that passed in
   an earlier pass on the same commit with the same steps: that run is kept. What it saw counts
   for the commit and the analysis it ran on: after a new commit or a changed manifest, the page
   and `lr show` give verify as not run until it runs again.

A pass judges the remarks as they stood when it was briefed, against the analysis it was given:
an answer the owner records while it is at work waits for the next pass of its criterion. A
reviewer that stopped without handing in keeps its criterion busy: `lr brief` gets it ready
again, and `--replace` (on `lr review`, `lr verify` or `lr brief --agent`) drops it for a pass on
the branch's head.

Several reviewers at once: `lr brief --agent claude:opus@high=tests --agent "codex@high=bugs,security"`
writes one prompt each. The owner launches each one as a new subagent of its harness, on its model
and reasoning level, and gives it only its prompt.

## Split: one branch, several pull requests

A branch that does several things, or a lot of one thing, is hard to review in one pull request.
When the user asks for the pull request, the owner proposes a split into **chunks**: each about
one thing, each mergeable on its own (the base plus the chunk builds and passes its tests). Small
is better, under 50 changed lines is fine, but not at the cost of a pile of pull requests: the
owner looks for the best compromise between their number, their size and how easily each reads.

1. `lr split` lists the branch's changes against the base, numbered C1, C2…: a hunk each, or a
   whole file when it cannot be cut (added, deleted, renamed, binary). The branch needs no
   analysis and no review; when it has an analysis, `lr split` prints its intent and its
   decisions too, so that the owner groups the changes by subject.
2. The owner groups them into chunks in a plan, and shows it to the user, who may change it. A
   change may sit in two independent chunks when that reads better: git merges the same change
   twice cleanly.
3. `lr split --plan <file>` makes one branch per chunk, with one commit each, from the merge
   base. A chunk that cannot stand without another one comes `after` it: its branch starts from
   that chunk's branch, and its pull request targets it instead of the base. The branch itself
   stays as it is.
4. The owner runs the project's checks on each branch alone, and moves or shares the changes a
   chunk misses.
5. Before opening any pull request, the owner reviews the plan and each chunk, for what no check
   sees. In the plan, it looks for a chunk that refers to something arriving only in a chunk it
   does not come after, such as docs for a tab a sibling chunk adds. In each chunk's diff, read
   as its reader will, it looks for text or behaviour that only makes sense with the other
   chunks. A change in the wrong chunk is moved, shared or chained in the plan. Text that makes
   no sense alone is fixed by a commit on the branch, after which `lr split` lists the changes
   again for an updated plan. Then `lr split --plan <file> --force` runs again, and the changed
   chunks are checked and reviewed again.
6. `lr impact` gets an agent to rate each chunk (see "Impact" above), when the split has more
   than one. A split made again drops its ratings: rate the final one.
7. The owner pushes the branches and opens one pull request per chunk.
8. `lr split --link BRANCH=URL [--link BRANCH=URL …]` records the pull requests, and `lr split --markdown --chunk
   BRANCH` prints the split for each description: every pull request, each under the one it
   comes after, this one marked, with its three ratings.
9. The owner gives the merge order. A chained pull request targets its parent's branch, and
   GitHub retargets it to the base only once that branch is deleted: merged before, it lands in
   the parent's branch. So merge the parent, delete its branch, check the child now targets the
   base, then merge the child. When the parent was squashed or rebased on merge, the rest of the
   chain is rebased onto the updated base first, all at once with `git rebase --update-refs`,
   or the child's pull request shows the parent's changes again.

The branch's page gets a **Split** tab, and `lr split --plan` makes that page when the branch
has none yet: each chunk with its pull request, the branch it targets, its changes (file names
as plain text), its three ratings once an agent rated it, and, once reviewers passed, the number
of open remarks on its code, each linked to its page, each chunk under the one it comes after.

`lr split --plan` refuses a plan that leaves a change out, repeats one in a chunk that comes
after it, or makes chunks depend on each other in a circle, and makes no branch then. It never
replaces the branch split, its base or a branch in use in a worktree (checked out, or being
rebased or bisected), and moves all the branches at once or none. It also checks that all the changes together give back the branch, to
the byte. `--link` and `--markdown` work on the split branch or on one of its chunks. `lr help
split` gives the plan's format.

## What the owner provides: the manifest

Code alone does not show everything there is to judge. An analysis needs a manifest from the
owner: a JSON file with what is not code. The manifest answers five questions:

- the **intent**: why does the change exist? The request as it was made (an issue, a ticket, the
  first prompt), short, with its link; the problem it solves; and the context that helps to judge
  it but cannot be checked in the branch (real-use volumes, what comes next);
- the **acceptance criteria**, at least one: how will we know it is done? Each is one checkable
  thing the user sees or can do;
- the **invariants**: what must the change not break? An empty list when nothing must keep
  working;
- the **decisions**: which choices and trade-offs shaped it, each with why. One that departs from
  the intent says so (`departs`), with where the requester agreed when that is its reason; an
  empty list when the change does what was asked, as asked;
- the **evidence**: what proves it works. Each item names the criteria and invariants it proves,
  how to run it (a command, a test, steps in the app), and what one should see. Every criterion
  and invariant needs one. Every criterion also needs a **human proof**: evidence whose `shows`
  says what a reader will see on the page without running anything, in the form that makes the
  criterion plain (screenshots of a screen, a video of an interaction, a command's output, a
  measure, the generated file). A passing test is no human proof. The owner gives no output:
  verify runs the evidence, makes each human proof, and the page shows what it saw.

The `language` the user writes in (English by default) is the one the manifest and the reviewers write in. Screenshots, diagrams and any document (a spec, a log, a PDF) are optional.
Every sentence is written for a user who has not seen the code: `lr analyze` refuses file names,
ids and lists after a colon in them.

```sh
lr analyze --manifest review/manifest.json   # paths in it are relative to the file
lr help manifest                             # the format, with an example
```

The files it points at must be in the repository or in the manifest's folder; they are copied
next to the page. The agents read the manifest as a claim to check against the code. Verify checks
the acceptance criteria, the invariants, the decisions and the evidence, each ✓ or ✗; the
reviewers read it all, diagrams and documents included, to judge the code, and check none of it.

Without a manifest, `lr review` still runs a reviewer, which judges the changes against the base
alone.

## Installation

Node.js 22 or later, and at least one agent CLI on the PATH, signed in:
[Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`) or
[Codex](https://github.com/openai/codex) (`codex`).

```sh
npm install -g loopreview
lr install-skills
```

From source: `npm install`, `npm run build`, then `npm link`.

## The page

`.git/loopreview/evals/<id>/index.html`, one per evaluation, opens in any browser. It holds the
evaluation and the UI; the manifest's files and the agents' logs sit next to it.

- **Analysis**: the manifest in five sections, in this order. The intent: the request with its
  link, why and the context, verify's verdict and whether the acceptance criteria cover it.
  Under it, the branch's impact: its three ratings, which open on why each holds and the code it
  is based on, marked when they are of an older head, or "not rated yet". The acceptance criteria and the invariants, each with the evidence that proves it and whether
  it passed; each criterion also with its human proof, ✓ shown or ✗ missing with what to make. The decisions, each with why and whether it holds, those that depart from the
  request marked. The evidence, each item with what it proves, its steps, and what verify saw
  running it (passed, failed or not run, its output, screenshots and videos, and the script
  that makes them). Then the owner's
  open disputes of verify's remarks, and the rest of the manifest (screenshots, diagrams,
  files), folded. The page opens on this tab until a review has run.
- **Review**: every remark of the branch, each with its number (given when it was raised, kept for
  good) and its state, in cards: to settle (a dispute the reviewer refused, waiting for your
  ruling), to fix (blocking by its criterion's rule), verify's open remarks (counted apart,
  as `lr show` counts them), minor, to verify (answered, waiting for a reviewer's verdict), and
  closed; in each card, lowest score first. Each row opens the remark's page. The page opens on
  this tab once a review has run.
- **The page of a remark**, `findings/<n>.html` next to `index.html`: its number, score,
  criterion, title and state, the problem, how its reviewer knows and the fix, and the code it is about: each location
  with its role (the problem, context, or a place to change), its note and its lines, those the
  change adds or removes marked, long ones folded. Then its history: who changed its state, on
  which commit, with the owner's answers and the code they point at, the reviewers' verdicts
  (with where a refused fix still fails) and your ruling. It links to the previous and next
  remarks and back to the review by relative paths with no anchor, so that it opens from a
  `file:///` link. lr writes again the pages whose content changed, and never removes one: a
  remark never goes away.
- **Split**, once the head is split: each chunk with its pull request, its target, its three
  ratings (blast radius, behavioral complexity, potential damage), which open on why each holds
  and the code it is based on, or "not rated yet", its changes (file names as plain text) and, once the branch has remarks or a reviewer handed in,
  the number of open remarks that show its code, each linked to its page. A chunk with none
  reads "no open remark on its code" once a reviewer handed in on the current head and none is
  at work, else "not reviewed on this head"; each chunk under the one it comes after. While
  reviewers are at work, it says so.
  A page made by `lr split` alone, with no analysis and no review, opens on this tab. A remark's line
  counts for the change that holds it in the head, or that replaces it in the base; a remark whose
  code is all at an earlier pass's commit counts for every change of its files.

## For agents

The agent that wrote the branch drives the evaluation with the `loopreview` skill. Install it for
every harness:

```sh
lr install-skills           # ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…)
lr install-skills --local   # in this project only
lr install-skills --dir d   # only in d
```

It also installs `lr-reviewer` in `~/.claude/agents` (or in the project with `--local`; `--dir`
installs the skill alone): the Claude Code agent the skill launches the reviewers as, with only
the tools a reviewer needs (Bash, PowerShell, Read, Grep, Glob, Write, Edit, Skill), so that its
context holds no other tool. It has no MCP tool: a pass that drives a browser from an MCP server
runs as `general-purpose`.

It replaces older copies and removes the skills of earlier versions, `loopreview-owner` (now
`loopreview`) and `loopreview-reviewer` (the reviewers now read the prompt `lr brief` writes).

## In the terminal

```sh
lr analyze --manifest m.json              # record the analysis only (no agent, no review), print the link
lr analyze --manifest m.json --pr 12     # the same for a pull request, by number or address (gh)
lr config verify claude:opus@medium   # your default agent for verify
lr verify                             # one pass of verify on the analysis, with it (or --agent SPEC, --pr 12)
lr brief --verify                     # the same through lr brief (or --agent SPEC=verify)
lr brief --agent claude:opus@high=tests --agent "codex@high=bugs,security"
                                          # then add the reviewers, write their prompts
lr brief                                  # get the reviewers still waiting ready again
lr review --criterion tests --agent claude:opus@high
                                          # one reviewer on the current branch, analysed or not
lr review --criterion performance --agent codex@high --pr 12
                                          # one reviewer on pull request 12 (or its URL)
lr submit 3 a1 [result.json]              # hand in reviewer a1's result on #3 (reviewers run it)
lr page --open                            # write the page again and open it
lr list                                   # the evaluations of this repository
lr respond --file answers.json            # record the owner's fixes and disputes (lr help respond)
lr settle 4 --refuse --note "Fix it."     # rule on a dispute a reviewer refused
lr show                                   # verify, then the numbered remarks by state (--json for the data)
lr show --markdown                        # the remarks as a table, each number linking to its page
lr show --pr                              # a pull request description, without the evaluation
lr show 3                                 # evaluation #3, of this branch
lr split                                  # the branch's changes, numbered, to group into chunks
lr split --plan plan.json                 # one branch per chunk of the plan (lr help split)
lr impact                                 # the prompt of an agent that rates the branch, or each chunk of its split
lr impact --submit ratings.json           # the agent hands in its ratings (lr help impact)
lr split --link split/a=URL --markdown --chunk split/a
                                          # record a pull request; the split for its description
```

Without an id, `lr brief`, `submit`, `respond`, `settle`, `page` and `show` take the evaluation of
the current branch, and say which: the one `lr analyze`, `lr verify` or `lr review` last used, when the branch has
several, and they name the others (each target has its own evaluation, with its own remarks; a
branch deleted and made again under the same name gets new ones, and the earlier branch's are left
out; `main`, `origin/main` and `refs/heads/main` are one target, a local branch named
`origin/main` another). To act on an earlier one, give its number. Evaluations are shared by every worktree of the repository, so from a branch
they refuse the id of another branch's evaluation; `--other-branch` allows it, for a branch
analysed from this checkout with `lr analyze --head`, or a pull request fetched into `lr/pr-N` by
`lr analyze --pr` or `lr review --pr`. A detached HEAD (a reviewer's checkout)
takes any id.

`lr show` prints the branch's impact, then verify's check (✓ or ✗) of each decision, the coverage, each acceptance criterion and its human proof, each invariant and evidence item with its run, then the remarks by state: those you may settle by number, those to fix with their problem, how their reviewer knows and their fix (or the reviewer's last objection), verify's, the minor ones, those waiting for a reviewer's verdict, and the closed ones, then the page. `lr show --markdown` prints the table the owner sends you after each pass: every remark but the fixed and verified ones, open ones first (minor ones included), with its number (a `file:///` link to its page), mark (its score, or ✗ for a verify remark), criterion, title and state. `lr show --pr` prints what a pull request's reader needs: the request with its link and why, the decisions that depart from it and why, each acceptance criterion and invariant with its evidence's result, the screenshots to upload, and the branch's impact when `lr impact` rated its head; nothing about the evaluation (no score, remark or evaluation number).

## How it works

- A remark's code: a reviewer gives **locations** (a path, a line range, the side, `head` or
  `base` for code the change removed, a role and a note), never code. lr reads each range with git
  at the commit of its side and stores the extract with the evaluation, so the page stays right
  once the branch moves; lines the change adds or removes keep their marks. A location may be
  outside the diff only when the change makes that code wrong or must change it.
- Each reviewer is a subagent of the owner's harness. It reads its own detached checkout of the
  head, which `lr brief` makes. Each reviewer slot (one per evaluation and set of criteria) keeps
  its checkout for all the passes of a branch: the next pass's reviewer gets it at the commit it
  reviews, cleaned of what the previous one changed (`git checkout --force`, `git clean -fd`),
  with what git ignores (installed dependencies, builds) still there. Once the branch is deleted,
  the next `lr` command removes its checkouts, unless a reviewer is still at work in one. A
  reviewer cannot hand in from a checkout a later pass took, and `lr brief` refuses to give it
  back to it. Checkouts share
  Git and evaluation data. lr no longer removes the checkouts named `<id>-a<n>` by its earlier
  versions: delete them by hand from `.git/loopreview/worktrees/` (`git worktree remove --force`). A reviewer may run the branch's code in its checkout when its criteria
  need it, with no credentials or services it does not need, and the whole test suite only when
  one of its criteria's guides asks for it (No regressions does): the others run the tests they pick. The owner can collect the review JSON and submit it
  with `lr submit <id> <agent> FILE` when the harness cannot write the result directly.
- A reviewer's prompt is short. It holds the owner's whole manifest (without verify's verdict and runs), its
  criteria with what to do for each, and the list of changed files: no diff (it reads it with git
  in its checkout).
- Once remarks exist, a reviewer gets the open remarks of its own criteria that wait for its
  verdict, each with its state, its stored code, the owner's answer and the code the answer points
  at, and the disputes accepted on its criteria, one line each, so that it does not raise them
  again. It gets no remark of another criterion and no closed remark. It has two tasks, in order:
  a verdict on each of these remarks, then a fresh hunt over the whole change.
- It writes its result as JSON, following the schema in its prompt: a summary per criterion, the
  problems it found, and its verdicts on its open remarks. A problem gives its locations, its harm and its
  reach; lr derives its score, and the criterion's from the worst one. A fix it does not accept gives where the problem still is.
  `lr submit` refuses a result that misses a criterion, an item or a verdict, has a location it
  cannot read (a line number that is no whole number from 1, no side or role, a path the commit of
  its side does not hold, a range past the end of the file), and says what is wrong.
- Verify's runs: it saves its screenshots, videos and the scripts that make them under `.lr-runs/` in its checkout;
  `lr submit` copies them next to the page, which shows them once, under their evidence item; each
  criterion it proves shows only whether it passed, with a link to it. The next verify pass gets
  the scripts and runs them again, rather than finding its way in the app anew, while the
  evidence's steps and what it shows stay the same.
- Verify checks, it does not score: each item is ✓ (it holds) or ✗ (it does not), and verify's
  verdict is ✓ only when every item is. A human proof is ✓ only when a run that passed saved
  something to see. Each ✗ is a remark that blocks, shown with a ✗ instead of a score; lr keeps
  a check as 10 or 0 to sort it with the reviewers' scores.
- An item that cannot be checked is ✗: verify agrees with a dispute only when the item holds.
  Only the user takes an item unproved, by accepting a dispute verify refused: its remark is
  closed, the item stays ✗ with "accepted by the user, unproved", and verify's verdict stays ✗.
- When several agents score the same criterion, the lowest score counts.
- Everything is stored in `.git/loopreview/evals/<id>/` (shared by every worktree, never
  versioned): the branch and target (`spec.json`), the commits it is at, each analysis with the
  manifest (`analyses/`) and the files it attaches (`files/`), the passes (`agents/`, with each one's prompt and result,
  and the extracts of its locations), the changed files, the events (`events/`, one file each: a
  pass handed in, the owner's answers, your rulings), the page and the remarks' pages. The
  remarks and their states are replayed from the passes and these events. A branch's claim on
  its evaluation, and the one it was last analysed or reviewed for, are in `.git/loopreview/branches/`.

## Development

```sh
npm run dev       # continuous build
npm run check     # types, tests, build
npm run mutate -- --mutate "src/core/scores.ts:90-110"   # mutation testing of the lines given
```

- `src/core`: git, diff parsing, extracts, remarks and their states, prompts, evaluations, scores, the page and the remarks' pages, the split into pull requests.
- `src/cli`: the `lr` command.
- `web`: the page's UI (TypeScript, no framework), built to `dist/web` and inlined into each page:
  `analysis.ts` (Analysis), `review.ts` (Review), `split.ts` (Split), `shell.ts` (what the tabs
  share), `manifest.ts`, `diagram.ts`.

The project vocabulary is in [GLOSSARY.md](GLOSSARY.md).
