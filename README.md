<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Evaluate a branch with AI agents before you review it. The agent that wrote the branch prepares
the evaluation, shows you what it did, asks you which agents to run, and runs them. Each agent
reports the problems it finds, scored from 0 to 9, each with the code it is about, inside the
diff or outside it (the caller the change breaks, a file that must change too). The page lists
them, each on its own page with its code. It is a single HTML file: no server runs.

The owner runs **Verify** first, as the skill does (`lr` itself lets any criterion run in any
order, verify included): an agent checks that the owner's acceptance criteria cover the
intent, runs the owner's evidence to see each criterion and invariant hold, keeping its output and
screenshots for the page, and judges whether the owner's decisions hold for the user. It scores no code and reports nothing
on the Review tab but its items below 10: its verdict is on the Analysis tab. The detailed review
waits until you say it is fine.

A branch has one evaluation per target branch, which lives as long as the branch: preparing it
against another target starts a separate evaluation, with remarks of its own, and so does a
branch deleted and made again under the same name (lr marks a branch in its git config, which git
removes with the branch), or renamed: the evaluation stays with the name it was prepared under. An evaluation holds its latest analysis, every
pass of the reviewers, and every **remark** they raised, each with its number and
its state (new, fixed to verify, fixed and verified, fix refused, disputed to judge, dispute
accepted, dispute refused) and the history of how it got there. A remark's number is given in the
order the passes handed in, and never changes.

Then, what the detailed review can evaluate, by default:

| Criterion            | The question the agent answers                                                          |
| -------------------- | --------------------------------------------------------------------------------------- |
| Code quality         | Is the changed code easy to read and in line with the project's conventions?            |
| Architecture         | Does the code sit in the right place, with dependencies in the right direction?         |
| Best approach        | Could a simpler way reach the same result?                                              |
| No new bugs          | Does the new code misbehave for some input or failure?                                  |
| No regressions       | Does the change break something that used to work, inside or outside the repository?   |
| Tested               | Would a test fail if someone broke this change?                                         |
| Security             | Does the change open a security, privacy or supply-chain risk?                          |
| Performance          | Does the change stay fast and light at realistic sizes?                                 |
| UX and accessibility | Can every user understand and use what the change shows them, errors included?          |
| Docs in sync         | Do the docs still describe what the code does?                                          |

Pick only the criteria a change needs (a one-line fix rarely needs "Best approach"), and give
them to as many agents as you like, each with its runner, model and reasoning level: one agent
per criterion looks deeper, one agent for all costs less. Agents do not only read: they run the
tests and try edge cases in their own checkout.

## Your own criteria

Each criterion is a Markdown file, and the files of one folder are all the criteria: 5 files
are 5 criteria. LoopReview takes the first folder that exists:

1. `.loopreview/criteria/` committed on the evaluation's base branch, for the whole team;
2. `~/.loopreview/criteria/`, yours, for all your projects;
3. else its own ten, above.

`lr criteria init` writes the ten into `~/.loopreview/criteria/` (`--local`: into the
repository) to start from: edit them, remove those you do not want (no `tests.md` if you never
write tests), add your own. `lr criteria` lists the criteria in use and where they come from.
Use `lr prepare --worktree-criteria` when you want to try policy changes from a trusted local checkout.
The file's name is the criterion's id (`docs.md` is `docs`):

```markdown
---
name: Documented
question: Is the change documented where users look?
# The manifest items it scores: decision, coverage, acceptance_criterion, invariant, evidence, diagram, file.
judges: decision, file
minimum: 7
order: 8
---

Read the README and the help of every command the change touches…
```

`name` shows on the page, `question` and the text below the front matter tell the agent what to
look at and how to score; `judges` says which items of the owner's manifest an agent on it
scores; `minimum` (0 to 10, 8 when absent) is the score below which a finding on it blocks the
change: at the minimum or above, a finding is a nitpick the owner may leave. LoopReview's own
minimums are 10 for security (every finding blocks), 8 for no new bugs, no regressions and UX,
and 7 for the others; each guide says what goes below its minimum. `order` sorts the criteria
(by name otherwise). Each evaluation keeps the criteria it
was prepared with. Verify is not one of them: `verify.md` is refused.

Every score below 10 says what keeps it from 10, precisely enough for the owner to reach 10:
`lr submit` refuses a result that does not. On the page, a score shows the reason on hover. What a reviewer writes is read at first reading: short sentences in plain words, no file
name, id or evaluation number, and a note below 10 that says only what keeps it from 10 and what
to do. `lr submit` refuses a sentence of more than 25 words, a file name, an id or a number.

## The workflow

1. The owner of the branch (an agent with the `loopreview` skill, or you) commits, writes the
   manifest and runs `lr prepare --manifest <file>`. It writes the evaluation's page and prints its
   path and `file:///` link.
2. The owner sends you the page's link, with a short summary, before any question: the page
   holds the intent, the acceptance criteria, the invariants, the decisions and the evidence.
3. Verify runs, with the agent you name, else your default (`lr config verify`), else the one
   you choose when the owner asks (and may keep as your default). The owner iterates on it alone,
   fixing or disputing what it reports, until it scores 10. It stops sooner, sends you the
   verdict and asks you what to do, when 3 passes in a row bring no progress (the last two do
   not beat the best score reached before them), when a remark needs your decision because of
   what fixing it would cause, or when verify disagrees with one of its disputes and you
   must settle it. Ask for a read-only check rather than a review ("analyse",
   for a branch you only read): verify then runs once, and the owner fixes nothing.
4. Once you say verify is fine, the owner sends you a table of every criterion with its
   recommendation: a code (`2F!`), the agent (a model and a reasoning level, or `none` for a
   criterion with nothing to judge, such as Tested in a project without tests) and a short
   reason, then the grid of the models' codes. You answer only what you change, in codes:
   `2-3H! 1-4A` puts 2 and 3 on Opus xhigh, each on its own agent (`!`), and 1 and 4 together on
   one Sol medium agent, joined by any criterion recommended on `A` without `!`; the other
   criteria keep the recommendation. You may also answer in
   words.
5. `lr brief --agent …` writes one prompt per reviewer. The owner launches each reviewer as a
   new subagent of its harness, on the model and level you chose, and gives it only its prompt.
   Each reviewer hands in its result with `lr submit`, which checks it and rewrites the page. The
   owner then sends you the finished page's link with a summary, and stops: it fixes nothing
   in the detailed review until you ask for another pass.

When you ask for another pass:

1. The owner fixes the remarks that hold, commits and verifies each fix: `lr respond` reads the
   code of an answer at the branch's last commit.
2. The owner answers the open remarks with `lr respond --file answers.json` (`lr help respond`):
   each one fixed (where the fix is, at the new head) or disputed (why the remark is wrong). A fix
   refused by a reviewer is answered again; a dispute you refused must be fixed. lr refuses an
   answer to a remark that does not exist or is closed. Nothing forces an answer to every remark:
   a pass may run while some wait.
3. You may settle a refused dispute by its number, with `lr settle <n> --accept|--refuse --note
   "…"`: accepted, the remark is closed; refused, the owner fixes it.
4. The owner runs `lr prepare` again (the evaluation of the branch keeps its passes and remarks;
   a changed manifest makes a new analysis, the same one keeps it), and launches the same
   reviewers, without verify; to change one, say it in words ("bugs on Opus xhigh this time"),
   or drop or add a criterion.
5. Each reviewer judges the open remarks of its criteria that wait for it: a fix holds or not, a
   dispute is right or not, an unanswered remark holds or is gone. Then it hunts again over the
   whole change. Each remark's page shows its history: the code raised, the owner's answers with
   their code, the verdicts. Each verify pass runs the evidence again, but for an item that
   passed in an earlier pass on the same commit with the same steps: that run is kept. What it
   saw counts for the commit and the analysis it ran on. After a new commit or a changed manifest,
   the page and `lr show` give verify as not run until it runs again, at the end of the series.

A pass judges the remarks as they stood when it was briefed, against the analysis it was given:
an answer the owner records while it is at work waits for the next pass of its criterion. A
reviewer that stopped without handing in keeps its criterion busy: `lr brief` gets it ready
again, or `lr brief --agent … --replace` drops it for a pass on the branch's head.

After the detailed review, you may also ask the owner to iterate: it runs the next passes on its
own, with the same reviewers, and stops when nothing blocks the change (no open remark below its
criterion's minimum), when every criterion reaches the score you gave ("iterate until 9"), after 3
passes, or when a dispute waits for you to settle it.

When a series of passes ends, the owner runs verify once more, after its reviewers, so that
the evidence runs again after the fixes. Below 10, the owner brings it back to 10 on its own
before showing you the result.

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
6. The owner pushes the branches and opens one pull request per chunk.
7. `lr split --link BRANCH=URL [--link BRANCH=URL …]` records the pull requests, and `lr split --markdown --chunk
   BRANCH` prints the split for each description: every pull request, each under the one it
   comes after, this one marked.
8. The owner gives the merge order. A chained pull request targets its parent's branch, and
   GitHub retargets it to the base only once that branch is deleted: merged before, it lands in
   the parent's branch. So merge the parent, delete its branch, check the child now targets the
   base, then merge the child. When the parent was squashed or rebased on merge, the rest of the
   chain is rebased onto the updated base first, all at once with `git rebase --update-refs`,
   or the child's pull request shows the parent's changes again.

The branch's page gets a **Split** tab, and `lr split --plan` makes that page when the branch
has none yet: each chunk with its pull request, the branch it targets, its changes (file names as
plain text) and, once reviewers passed, the number of open remarks on its code, each linked to
its page, each chunk under the one it comes after.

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
  how to run it (a command, a test, steps in the app with a screenshot to take), and what one
  should see. Every criterion and invariant needs one. The owner gives no output: verify runs
  it and the page shows what it saw.

The `language` the user writes in (English by default) is the one the manifest and the reviewers write in. Screenshots, diagrams and any document (a spec, a log, a PDF) are optional.
Every sentence is written for a user who has not seen the code: `lr prepare` refuses file names,
ids and lists after a colon in them.

```sh
lr prepare --manifest review/manifest.json   # paths in it are relative to the file
lr help manifest                             # the format, with an example
```

The files it points at must be in the repository or in the manifest's folder; they are copied
next to the page. The agents read the manifest as a claim to check against the code. Each agent
scores the items of its role only: the acceptance criteria, the invariants, the decisions and the
evidence go to "Verify"; the decisions also to "Architecture" and "Best approach", and the
diagrams to them alone; the documents to all.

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

- **Request**: the manifest in five sections, in this order. The intent: the request with its
  link, why and the context, verify's verdict and whether the acceptance criteria cover it.
  The acceptance criteria and the invariants, each with the evidence that proves it and whether
  it passed. The decisions, each with why and whether it holds, those that depart from the
  request marked. The evidence, each item with what it proves, its steps, and what verify saw
  running it (passed, failed or not run, its output and screenshots). Then the owner's
  open disputes of verify's remarks, and the rest of the manifest (screenshots, diagrams,
  files), folded. The page opens on this tab until a review has run.
- **Review**: every remark of the branch, each with its number (given when it was raised, kept for
  good) and its state, in cards: to settle (a dispute the reviewer refused, waiting for your
  ruling), to fix (scored below its criterion's minimum), verify's open remarks (counted apart,
  as `lr show` counts them), minor, to verify (answered, waiting for a reviewer's verdict), and
  closed; in each card, lowest score first. Each row opens the remark's page. The page opens on
  this tab once a review has run.
- **The page of a remark**, `findings/<n>.html` next to `index.html`: its number, score,
  criterion, title and state, the problem and the fix, and the code it is about: each location
  with its role (the problem, context, or a place to change), its note and its lines, those the
  change adds or removes marked, long ones folded. Then its history: who changed its state, on
  which commit, with the owner's answers and the code they point at, the reviewers' verdicts
  (with where a refused fix still fails) and your ruling. It links to the previous and next
  remarks and back to the review by relative paths with no anchor, so that it opens from a
  `file:///` link. lr writes again the pages whose content changed, and never removes one: a
  remark never goes away.
- **Split**, once the head is split: each chunk with its pull request, its target, its
  changes (file names as plain text) and, once the branch has remarks or a reviewer handed in,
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

It replaces older copies and removes the skills of earlier versions, `loopreview-owner` (now
`loopreview`) and `loopreview-reviewer` (the reviewers now read the prompt `lr brief` writes).

## In the terminal

```sh
lr prepare --manifest m.json              # prepare, write the page, print its path and link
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
lr split --link split/a=URL --markdown --chunk split/a
                                          # record a pull request; the split for its description
```

Without an id, `lr brief`, `submit`, `respond`, `settle`, `page` and `show` take the evaluation of
the current branch, and say which: the one `lr analyze`, `lr prepare` or `lr review` last used, when the branch has
several, and they name the others (each target has its own evaluation, with its own remarks; a
branch deleted and made again under the same name gets new ones, and the earlier branch's are left
out; `main`, `origin/main` and `refs/heads/main` are one target, a local branch named
`origin/main` another). To act on an earlier one, give its number. Evaluations are shared by every worktree of the repository, so from a branch
they refuse the id of another branch's evaluation; `--other-branch` allows it, for a branch
prepared from this checkout with `lr prepare --head`, or a pull request fetched into `lr/pr-N` by
`lr analyze --pr` or `lr review --pr`. A detached HEAD (a reviewer's checkout)
takes any id.

`lr show` prints verify's verdict on each decision, the coverage, each acceptance criterion, invariant and evidence item with its run, then the remarks by state: those you may settle by number, those to fix with their fix, verify's, the minor ones, those waiting for a reviewer's verdict, and the closed ones, then the page. `lr show --markdown` prints the table the owner sends you after each pass: every remark, open ones first (minor ones included), with its number (a `file:///` link to its page), score, criterion, title and state. `lr show --pr` prints what a pull request's reader needs: the request with its link and why, the decisions that depart from it and why, each acceptance criterion and invariant with its evidence's result, and the screenshots to upload; nothing about the evaluation (no score, remark or evaluation number).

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
  need it, with no credentials or services it does not need. The owner can collect the review JSON and submit it
  with `lr submit <id> <agent> FILE` when the harness cannot write the result directly.
- A reviewer's prompt is short. It holds the owner's whole manifest (without verify's verdict and runs), its
  criteria with what to do for each, and the list of changed files: no diff (it reads it with git
  in its checkout).
- Once remarks exist, a reviewer gets the open remarks of its own criteria that wait for its
  verdict, each with its state, its stored code, the owner's answer and the code the answer points
  at, and the disputes accepted on its criteria, one line each, so that it does not raise them
  again. It gets no remark of another criterion and no closed remark. It has two tasks, in order:
  a verdict on each of these remarks, then a fresh hunt over the whole change.
- It writes its result as JSON, following the schema in its prompt: an overall score and summary
  per criterion, the problems it found, and a score per manifest item. A problem gives its
  locations and a score from 0 to 9. A fix it does not accept gives where the problem still is.
  `lr submit` refuses a result that misses a criterion, an item or a verdict, has a location it
  cannot read (a line number that is no whole number from 1, no side or role, a path the commit of
  its side does not hold, a range past the end of the file), scores a criterion above its worst
  finding or a remark it keeps open (a fix it does not accept, a dispute it disagrees with, a
  remark that still holds), and
  says what is wrong.
- Verify's runs: it saves its screenshots in its checkout; `lr submit` copies them next to the
  page, which shows them once, under their evidence item; each criterion it proves shows only
  whether it passed, with a link to it.
- When several agents score the same criterion, the lowest score counts.
- Everything is stored in `.git/loopreview/evals/<id>/` (shared by every worktree, never
  versioned): the branch and target (`spec.json`), the commits it is at, each analysis with the
  manifest (`analyses/`) and the files it attaches (`files/`), the passes (`agents/`, with each one's prompt and result,
  and the extracts of its locations), the changed files, the events (`events/`, one file each: a
  pass handed in, the owner's answers, your rulings), the page and the remarks' pages. The
  remarks and their states are replayed from the passes and these events. A branch's claim on
  its evaluation, and the one it was last prepared or reviewed for, are in `.git/loopreview/branches/`.

## Development

```sh
npm run dev       # continuous build
npm run check     # types, tests, build
npm run mutate -- --mutate "src/core/scores.ts:90-110"   # mutation testing of the lines given
```

- `src/core`: git, diff parsing, extracts, remarks and their states, prompts, evaluations, scores, the page and the remarks' pages, the split into pull requests.
- `src/cli`: the `lr` command.
- `web`: the page's UI (TypeScript, no framework), built to `dist/web` and inlined into each page:
  `request.ts` (Request), `review.ts` (Review), `split.ts` (Split), `shell.ts` (what the tabs
  share), `manifest.ts`, `diagram.ts`.

The project vocabulary is in [GLOSSARY.md](GLOSSARY.md).
