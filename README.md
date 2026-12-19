<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Agents write code faster than we can review it. LoopReview (`lr`) checks an agent's branch before
it becomes a pull request, so that the reviewer gets work already checked, and what they need to
judge it.

## Why

When a person wrote the code, they knew what was asked, what they chose and why, that it worked,
and what it touched. When an agent writes it, each of these becomes a question:

| The question                 | What answers it                                                                   | In lr                        |
| ---------------------------- | --------------------------------------------------------------------------------- | ---------------------------- |
| Did the agent understand?    | **Alignment**: compare what was delivered with what was asked.                    | `lr analyze`, `lr verify`    |
| What did it choose, and why? | **Explicit decisions**: each choice written with its reason, each departure flagged. | `lr analyze`, `lr verify` |
| Has anyone seen it work?     | **Proof**: run the change and show what was seen.                                 | `lr verify`                  |
| What could it break?         | **Impact**: rate it to set how much attention the review needs.                   | `lr impact`                  |
| How do we evaluate the code? | **Evaluation**: make sure the code is well designed before it is shared.          | your tools, `lr review`      |

**Impact** gives you one thing to check first. It rates **blast radius** (how far a fault can
reach), **behavioral complexity** (how hard the change is to get right) and **potential damage**
(how bad a fault would be and how you recover). Each is low, medium or high. High needs a concrete
failure scenario that the change makes plausible, backed by code. The agent uses the project's
rules at the base. For example, dropping an old format is expected when the project explicitly
allows it. Open a row on the Analysis tab to read the cited lines. On the Split tab, expand a pull
request's levels to see the same detail.

**Evaluation** is of two kinds. *Deterministic*: your project's linter, static analyzer,
architectural boundaries and tools of your own (no comments wanted? a tool that rejects them).
lr does not provide them. *Agentic*: `lr review` gets agents to check the code on the criteria
you pick, until nothing blocks.

And when a branch does too much for one review, `lr split` cuts it into pull requests that each
read and merge on their own.

## How it works

![The agent codes, the project's tools and lr check the branch, the agent fixes the remarks until everything passes, then the pull request goes to the reviewer.](assets/loop.svg)

The agent that wrote the branch drives lr from a request in plain words. Each tool runs one pass
and stops; the request says how many passes and when to stop. Every result lands on one
evaluation page, a single HTML file with no server.

## Installation

Node.js 22 or later, and [Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`) or
[Codex](https://github.com/openai/codex) (`codex`) on the PATH, signed in.

```sh
npm install -g loopreview
lr install-skills           # the loopreview skill, and the lr-reviewer agent for Claude Code
```

`--local` installs them in the project only. From source: `npm install`, `npm run build`, then
`npm link`.

## Usage

Ask the agent:

| The request                             | What the agent runs                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| "review my branch"                      | `lr analyze`, then one pass of `lr verify` and of the reviewers you pick.                    |
| "align my branch"                       | `lr analyze` and `lr impact`, then `lr verify` and fixes, until no verify remark is open.    |
| "review the tests until no fix is left" | `lr review --criterion tests`, fixes and answers, again, until no remark of tests is open.   |
| "analyse then verify PR 12"             | `lr analyze --pr 12`, then `lr verify --pr 12` once, with no code change.                    |
| "split it for the pull requests"        | `lr split`, a plan you approve, `lr split --plan`, then `lr impact` on each.                 |

Each remark has a label that says what it is, and its text takes the form that lets you judge it:

| Labels                                                                                   | Its text                                                        |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `bug`, `regression`, `security`, `performance`, `ux`, `outdated-doc`, `missing-test`, `future-trap` | When (a concrete case), Result (what happens instead of what should) |
| `duplication`, `architecture`, `coupling`, `complexity`                                  | Observation (what the code is), Cost (what it will cost)        |
| `comment`, `naming`, `style`                                                             | Observation                                                     |

Then comes the fix, and how the reviewer knows, folded. A remark's page gives it as Markdown to
copy into a GitHub or GitLab comment.

The agent answers each remark: fixed, or disputed with why. A dispute the reviewer refuses stops
the loop until you settle it (`lr settle`).

An analysis starts from a **manifest** the agent writes: the request, the acceptance criteria,
what must not break, what it takes for true about its users, the decisions and the evidence that
proves it works (`lr help manifest`). An assumption nothing backs comes to you to confirm.

## Criteria

| Criterion            | The question the agent answers                                                        |
| -------------------- | ------------------------------------------------------------------------------------- |
| Code quality         | Is the changed code easy to read and in line with the project's conventions?          |
| Design               | Is this the simplest design that fits how the project is built?                       |
| No new bugs          | Does the new code misbehave for some input or failure?                                |
| No regressions       | Does the change break something that used to work, inside or outside the repository? |
| Tested               | Would a test fail if someone broke this change, with no test it does not need?        |
| Security             | Does the change open a security, privacy or supply-chain risk?                        |
| Performance          | Does the change stay fast and light at realistic sizes?                               |
| UX and accessibility | Can every user understand and use what the change shows them, errors included?        |
| Docs in sync         | Do the docs still describe what the code does?                                        |

Each criterion is a Markdown file. `lr criteria init` writes these nine into
`~/.loopreview/criteria/` (`--local`: `.loopreview/criteria/` in the repository, for the team) to
edit, remove or add to. In its front matter, `blocks` and `reach` say which remarks block: a
remark's harm (`breaks`, `misleads`, `slows`, `polish`) must be in `blocks` and who meets it
(`normal`, `maintainer`, `rare`) in `reach`.

```markdown
---
name: Documented
question: Is the change documented where users look?
blocks: breaks, misleads
reach: normal, maintainer
---

Read the README and the help of every command the change touches…
```

The reviewers of the code also get the repository's `AGENTS.md` and `CLAUDE.md`, at its root and
in the folders the change touches, as they are at the base: a branch that edits them is judged by
the rules it started from. Each reviewer keeps the rules that bear on its criteria. Verify does
not get them: it judges the result, not the code.

## In the terminal

```sh
lr analyze --manifest m.json    # record the analysis, print the page's link (--pr 12 for a pull request)
lr verify                       # one pass of verify
lr review --criterion tests     # one reviewer (--agent claude:opus@high, --pr 12)
lr impact                       # the prompt of an agent that rates the branch
lr respond --file answers.json  # record fixes and disputes
lr settle 4 --accept --note "…" # rule on a refused dispute
lr show                         # the evaluation (--markdown: the remarks; --pr: a pull request description)
lr split                        # the changes to group into pull requests
lr page --open                  # open the page
lr help                         # every command
```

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
