<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Evaluate a branch with AI agents before you review it. You choose what to check, LoopReview
launches the agents, and each one scores every part of the code from 0 to 10. The web UI colours
the code from red (a problem) to green (nothing to say), so you see at a glance where to look.

What can be evaluated:

| Criterion      | The question the agent answers                                              |
| -------------- | --------------------------------------------------------------------------- |
| Does the job   | Does the code do what it is supposed to do (the stated intent)?             |
| Code quality   | Is the code understandable, well structured and in line with best practices? |
| Best approach  | Is this the best implementation we could have made?                         |
| No new bugs    | Does the change introduce bugs?                                             |
| No regressions | Does the change break something that used to work?                          |
| Security       | Does the change introduce security holes?                                   |

Pick only the criteria a change needs (a one-line fix rarely needs "Best approach"), and give
them to as many agents as you like: one agent per criterion looks deeper, one agent for all costs less.

## What the owner provides: the manifest

Code alone does not show everything there is to judge. Every evaluation needs a manifest from the
owner of the branch (an agent or a person): a JSON file with what is not code. It must hold at
least one **proof** that shows at a glance that the change works: a before/after screenshot, a test
red on the base and green on the branch, or a command and its output. The proofs, with the project
checks on one line, open the evaluation under "Verification", each with the verdict of the agent on
"Does the job". The rest is optional: the task and its ticket, the decisions taken and why, the
risks they see, screenshots and videos, diagrams, notes (a measure, a
constraint…) and any document (a spec, a log, a PDF).

```sh
lr eval --manifest review/manifest.json   # paths in it are relative to the file
lr help manifest                          # the format, with an example
```

In the browser, "New evaluation" loads it too (its paths then start from the repository root).
The files are copied into the evaluation. The agents read the manifest as a claim to check
against the code. Each agent scores the items of its role only: the proofs and checks go to "Does
the job" (which replays them when it can; the checks also to "No regressions"), the decisions,
diagrams to "Best approach" and "Code quality", the risks to "No new bugs", "No
regressions" and "Security", the notes and documents to all. The evaluation page shows the rest
under "From the owner", each item with its scores, the weak ones open.

## Installation

Node.js 22 or later, and at least one agent CLI on the PATH, signed in:
[Claude Code](https://docs.claude.com/en/docs/claude-code) (`claude`) or
[Codex](https://github.com/openai/codex) (`codex`).

```sh
npm install -g loopreview
lr install-skills
```

From source: `npm install`, `npm run build`, then `npm link`.

## In the browser

```sh
lr serve          # opens http://127.0.0.1:4747
```

- **Projects**: the git repositories you added (by path), or where you ran `lr serve` or `lr eval`.
- **New evaluation**: the branch to evaluate and the one it is compared to, what the change
  should do (the agents check the code against it; "Use the commit messages" fills it in), the
  criteria, and the agents: a grid with one row per agent (Claude Code or Codex, an optional model)
  and one column per criterion.
- **The evaluation**: one tile per criterion with the agents' overall score and summary; the
  findings, worst first; then the code. Each part of the diff has a coloured bar and its scores
  per criterion; changed lines take the colour of their part, or of a finding that points at
  them, and the finding shows under its line. The lens ("All criteria" or one criterion) chooses
  which scores colour the code. Parts scored 9 or more are folded. The file list on the left gives
  each file's worst score.
- Agents run in the background; the page updates as they finish. Each agent has its log, and
  can be cancelled or run again.

## For agents

The agent that wrote the branch runs the evaluation itself with the `loopreview` skill: it
writes the manifest, runs `lr eval`, fixes what the agents found, evaluates again and sends you
the link. Install the skill for every harness:

```sh
lr install-skills           # ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…)
lr install-skills --local   # in this project only
lr install-skills --dir d   # only in d
```

It replaces older copies and removes the skills of earlier versions, `loopreview-owner` (now
`loopreview`) and `loopreview-reviewer` (LoopReview now launches the reviewing agents itself).

## In the terminal

```sh
lr eval                                   # current branch vs the default branch, every criterion, one agent each
lr eval --criteria bugs,security --one-agent --intent "Fix the crash on empty carts"
lr eval --agent claude=intent,quality --agent codex:o3=bugs,security
lr list                                   # the evaluations of this repository
lr show 3                                 # scores and findings of #3, worst first (--json for the data)
```

`lr eval` waits for its agents, then prints the scores, the findings below 8 and the link to the
page. It exits with 1 when no agent succeeded.

## How it works

- The diff (from the merge base) is cut into **parts**: a hunk, cut again where unchanged code
  separates two changes and at blank lines in long additions. Lockfiles and built files are not
  scored. The parts are stored with the evaluation, so later commits do not move its scores.
- Each agent runs headless in its own detached checkout of the head, removed after it. It can use
  the project's tools there: install the dependencies, run the tests, a build, the app
  (`claude -p` with read, search, shell and edit tools; `codex exec` without its sandbox, which on
  Windows hides the user's tools). It runs with your rights: it is told not to commit, push or change
  anything outside its checkout, and nothing else holds it back. It gets the
  intent, the commits, its criteria with how to score them, and every part with its line numbers.
  Claude reads the manifest's files from their folder (`--add-dir`); Codex gets its images
  (`--image`). It answers in JSON (checked against a schema): an overall score and summary per
  criterion, a score per part and criterion, findings with their lines, and a score per manifest item.
- Agents also receive every earlier evaluation of the same branch against the same base, oldest
  first: the overall scores and summaries, the findings with where they were, the notes on parts
  scored low, and the scores of the manifest's items. They check each point against the code as it
  is now, and report again only what still holds. When the history passes 40 000 characters, the
  older evaluations lose their details. The page links the evaluations its agents received.
- When several agents score the same criterion, the lowest score counts.
- Everything is stored in `.git/loopreview/evals/<id>/` (shared by every worktree, never
  versioned): the spec with the manifest, its files, the parts, and one state file and one log per agent. The list of projects
  is in `~/.loopreview/projects.json` (`LR_HOME` moves it). `LR_CLAUDE` and `LR_CODEX` override the
  agent commands.
- The server listens on 127.0.0.1 only, and refuses other hosts.

## Development

```sh
npm run dev       # continuous build
npm run check     # types, tests, build
```

- `src/core`: git, diff parsing, parts, prompts, agent runner, evaluations, scores.
- `src/cli`: the `lr` command.
- `src/server`: JSON API and live updates for the UI.
- `web`: the UI (TypeScript, no framework).

The project vocabulary is in [GLOSSARY.md](GLOSSARY.md).
