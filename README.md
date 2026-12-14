<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Agents write our code now, faster than we can review it. LoopReview (`lr`) checks an agent's
branch before it becomes a pull request, so that the person who reviews it gets work whose
quality was already checked, and what they need to judge it.

## The problem

When a person wrote the code, a few things were known before anyone opened the pull request:
the author knew what was asked, knew what they chose and why, had seen it work, and knew what it
touched. Then a colleague read the code.

When an agent writes it, fast and a lot of it, each of these becomes a question, and the
reviewer cannot read everything any more:

| The question                         | What answers it                                                                                  | In lr                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ | --------------------------------------- |
| Did the agent understand?            | **Alignment**: compare what was delivered with what was asked.                                   | `lr analyze`, `lr verify`               |
| What did it choose, and why?         | **Explicit decisions**: each choice written with its reason, each departure from the request flagged. | `lr analyze`, `lr verify`          |
| Has anyone seen it work?             | **Proof**: run the change and show what was seen.                                                | `lr verify`                             |
| What could it break?                 | **Impact**: rate blast radius, behavioral complexity and potential damage, to set how much attention the review needs. | `lr impact`     |
| How do we evaluate the code?         | **Evaluation**: make sure the code is well designed before it is shared.                          | the project's tools, `lr review`        |

And when one branch does too much for one review, `lr split` cuts it into pull requests that can
each be read and merged on their own.

## What answers each question

The examples follow one request: "export the invoices as CSV, and keep the date format".

**Alignment.** The agent delivers the CSV export, but it also moves the dates to ISO and adds an
option no one asked for. The reviewer sees only the result, and an agent that departs from the
request rarely says so. `lr analyze` records what was asked and how to see it is done, and
`lr verify` checks the change against it.

**Explicit decisions.** In the diff, `day = r.date.isoformat()` replaces `day = fmt(r.date)`: a
bug, or a choice? Without a written decision, the reviewer guesses. Written down, it reads "dates
move to ISO, because the accounting software accepts nothing else", marked as departing from the
request and agreed by the requester: the reviewer judges the reason. The decisions live in the
manifest that `lr analyze` records, and `lr verify` judges each one.

**Proof.** Forty-two passing tests and a green CI do not show that someone opened the export.
`lr verify` runs the change and shows what it saw: the exported file, a screenshot, a command's
output. The reviewer sees the result instead of trusting it.

**Impact.** The size of a diff says little. One line that changes a shared `format_date()` can
reach the export, the invoices and the public API. `lr impact` rates three axes, each low, medium
or high:

- **blast radius**: how far can a fault reach?
- **behavioral complexity**: how hard is the change to get right? Not the number of lines changed.
- **potential damage**: how bad is it where it lands? Criticality, consequence, recovery.

When all three are low, a quick read is enough. The more axes are high, the closer the review must
be.

**Evaluation.** Two kinds, before the pull request:

- *Deterministic*: tools that enforce the standards you set, the same way every time: a linter, a
  static analyzer, architectural boundaries, and tools of your own (if you want no comments, a
  tool that rejects every comment). They belong to your project: lr does not provide them, and
  the agent runs them as it works.
- *Agentic*: `lr review` gets reviewers, each an agent, to check the code on the criteria you pick
  (design, tests, security…). Their remarks go back to the agent, which fixes them, and the
  review runs again until nothing blocks.

## How lr fits

![The agent codes, the project's tools and lr check the branch, the agent fixes the remarks until everything passes, then the pull request goes to the reviewer.](assets/loop.svg)

The agent that wrote the branch drives lr, from a request in plain words ("review my branch",
"align my branch"). Every result lands on one evaluation page, a single HTML file with no server, and
`lr show --pr` writes from it what the pull request's reader needs: the request, the decisions
that depart from it, each criterion with its evidence, and the impact.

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

## Installation

Node.js 22 or later, and at least one agent CLI on the PATH, signed in:
[Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`) or
[Codex](https://github.com/openai/codex) (`codex`).

```sh
npm install -g loopreview
lr install-skills
```

From source: `npm install`, `npm run build`, then `npm link`.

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

Pick only the criteria a change needs (a one-line fix rarely needs "Design"), and give them to as
many agents as you like, each with its runner, model and reasoning level: one agent per criterion
looks deeper, one agent for all costs less.

### Your own criteria

Each criterion is a Markdown file, and the files of one folder are all the criteria. LoopReview
takes the first folder that exists: `.loopreview/criteria/` committed on the base branch, for the
whole team; then `~/.loopreview/criteria/`, yours, for all your projects; else its own nine.
`lr criteria init` writes the nine into `~/.loopreview/criteria/` (`--local`: into the
repository) to start from: edit them, remove those you do not want, add your own. `lr criteria`
lists the criteria in use and where they come from. The file's name is the criterion's id:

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

`question` and the text below the front matter tell the agent what to look at. A reviewer gives
no score to a remark: it says what the problem does (its harm: `breaks`, `misleads`, `slows` or
`polish`) and who meets it (its reach: `normal` users, the `maintainer` only, or a `rare` case).
A remark blocks when its harm is in `blocks` and its reach in `reach` (`all` lists every one,
`blocks: none` blocks nothing); the others are minor. Without these lines, what breaks or misleads
normal users blocks. `order` sorts the criteria.

## What the owner provides: the manifest

An analysis needs a manifest from the owner: a JSON file with what code alone does not show. It
gives the **intent** (the request as it was made, with its link), the **acceptance criteria**,
the **invariants** (what must not break), the **decisions** (each with why, those that depart
from the request marked) and the **evidence** (what proves it works, and a human proof for each
criterion). The agents read it as a claim to check against the code. Without a manifest,
`lr review` still runs a reviewer, which judges the changes against the base alone.

```sh
lr analyze --manifest review/manifest.json   # paths in it are relative to the file
lr help manifest                             # the format, with an example
```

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
