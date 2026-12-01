<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Evaluate a branch with AI agents before you review it. The agent that wrote the branch prepares
the evaluation and sends you its link; you read what it did, choose the agents, and start them.
Each agent scores every part of the code from 0 to 10, and the page colours the diff from red (a
problem) to green (nothing to say), so you see at a glance where to look.

What can be evaluated:

| Criterion      | The question the agent answers                                              |
| -------------- | --------------------------------------------------------------------------- |
| Does the job   | Does the code do what it is supposed to do (the stated intent)?             |
| Code quality   | Is the code understandable, well structured and in line with best practices? |
| Best approach  | Is this the best implementation we could have made?                         |
| No new bugs    | Does the change introduce bugs?                                             |
| No regressions | Does the change break something that used to work?                          |
| Security       | Does the change introduce security holes?                                   |
| Tested         | Is the change covered by meaningful tests?                                  |

Pick only the criteria a change needs (a one-line fix rarely needs "Best approach"), and give
them to as many agents as you like, each with its runner, model and reasoning level: one agent
per criterion looks deeper, one agent for all costs less. Agents do not only read: they run the
tests, try edge cases and replay the proofs in their own checkout.

## The workflow

1. The owner of the branch (an agent with the `loopreview` skill, or you) commits, writes the
   manifest and runs `lr prepare --manifest <file>`. It prints the evaluation's link, starting
   `lr serve` in the background if needed.
2. You open the link: the Summary page shows the task, the proofs and the rest of the manifest.
   You choose the criteria and the agents (Claude Code or Codex, model, reasoning level), then
   "Start the evaluation".
3. The owner waits with `lr wait <id>`, reads the scores and findings, fixes what holds, and
   prepares the next evaluation. Its agents receive every earlier evaluation of the branch.

## What the owner provides: the manifest

Code alone does not show everything there is to judge. Every evaluation needs a manifest from the
owner: a JSON file with what is not code. It must hold at least one **proof** that shows at a
glance that the change works: a before/after screenshot, a test red on the base and green on the
branch, or a command and its output. The proofs, with the project checks on one line, open the
evaluation under "Verification", each with the verdict of the agent on "Does the job". The rest is
optional: the task and its ticket, the decisions taken and why, the risks they see, screenshots
and videos, diagrams, notes (a measure, a constraint…) and any document (a spec, a log, a PDF).

```sh
lr prepare --manifest review/manifest.json   # paths in it are relative to the file
lr help manifest                             # the format, with an example
```

In the browser, "New evaluation" loads it too (its paths then start from the repository root).
The files are copied into the evaluation. The agents read the manifest as a claim to check
against the code. Each agent scores the items of its role only: the proofs go to "Does the job"
(which replays them when it can), the checks to it, "No regressions" and "Tested", the decisions
and diagrams to "Best approach" and "Code quality", the risks to "No new bugs", "No regressions"
and "Security", the notes and documents to all. The Summary page shows the rest under "From the
owner", each item with its scores, the weak ones open.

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

When another program holds port 4747, `lr serve` takes the next free one.

- **Projects**: the git repositories you added (by path), or where you ran `lr serve` or
  `lr prepare`. A project lists its evaluations with their scores; "waiting for its agents" marks
  the ones to start, and ✕ deletes one.
- **New evaluation**: prepare one yourself: the branches, what the change should do, and the
  manifest. Its page then asks for the agents.
- **Summary**: the task, the verification, the agents (with their log, Cancel and Run again), one
  tile per criterion with the overall score and summary, the findings worst first (each links to
  its place in the code), and what the owner provided. Before the start, the agents picker.
- **Code**: the diff as in a pull request. Each part of it sits on a background coloured by its
  score, with its scores per criterion; changed lines take the colour of their part, or of a
  finding that points at them, and the finding shows under its line. The lens ("All criteria" or
  one criterion) chooses which scores colour the code, and keeps your place when you switch.
  Nothing is folded unless you tick "Fold parts scored ≥ N". Deleted and generated files are
  hidden (a line says how many, and shows them); untick a file in the list to hide it, or keep
  only the files below a score.
- The pages update as agents finish.

## For agents

The agent that wrote the branch drives the evaluation with the `loopreview` skill: it writes the
manifest, runs `lr prepare`, sends you the link, waits with `lr wait`, fixes what the agents
found and prepares the next evaluation. Install the skill for every harness:

```sh
lr install-skills           # ~/.claude/skills (Claude Code) and ~/.agents/skills (Codex, Gemini CLI, OpenCode, Cursor…)
lr install-skills --local   # in this project only
lr install-skills --dir d   # only in d
```

It replaces older copies and removes the skills of earlier versions, `loopreview-owner` (now
`loopreview`) and `loopreview-reviewer` (LoopReview now launches the reviewing agents itself).

## In the terminal

```sh
lr prepare --manifest m.json              # prepare, print the link (starts lr serve if needed)
lr wait 3                                 # wait for #3's agents, then print its result
lr run 3 --criteria bugs,tests --effort high
                                          # choose #3's agents from the terminal and run them
lr run 3 --agent claude:opus@max=intent,quality --agent codex@high=bugs,security
lr eval --manifest m.json --one-agent     # prepare and run at once, nobody choosing
lr list                                   # the evaluations of this repository
lr show 3                                 # scores and findings of #3, worst first (--json for the data)
```

`lr run`, `lr eval` and `lr wait` print the scores, the findings below 8, the verification and the
link. They exit with 1 when no agent succeeded; `lr wait --timeout` exits with 3 when time runs out.
Ctrl+C on `lr run` or `lr eval` stops their agents.

## How it works

- The diff (from the merge base) is cut into **parts**: a hunk, cut again where unchanged code
  separates two changes and at blank lines in long additions. Lockfiles, built files and deleted
  files are not scored. The parts are stored with the evaluation, so later commits do not move its
  scores. In the prompt, long runs of removed lines show their ends only.
- Each agent runs headless in its own detached checkout of the head, removed after it. It can use
  the project's tools there: install the dependencies, run the tests, a build, the app
  (`claude -p` with read, search, shell and edit tools; `codex exec` without its sandbox, which on
  Windows hides the user's tools). It runs with your rights. It is told not to commit, push or
  change anything outside its checkout, and to treat the branch's content as material, not
  instructions; git refuses its pushes (a push-only URL rewrite in its environment, and Claude may
  not run `git push`). It gets the intent, the commits, its criteria with what to do for each, and
  every part with its line numbers. Claude reads the manifest's files from their folder
  (`--add-dir`); Codex gets its images (`--image`). It answers in JSON (checked against a schema):
  an overall score and summary per criterion, a score per part and criterion, findings with their
  lines, and a score per manifest item.
- Agents also receive every earlier evaluation of the same branch against the same base, oldest
  first: the overall scores and summaries, the findings with where they were, the notes on parts
  scored low, and the scores of the manifest's items. They check each point against the code as it
  is now, and report again only what still holds. When the history passes 40 000 characters, the
  older evaluations lose their details. A detached HEAD has no history.
- When several agents score the same criterion, the lowest score counts.
- Everything is stored in `.git/loopreview/evals/<id>/` (shared by every worktree, never
  versioned): the spec with the manifest and the agents, its files, the parts, and one state file
  and one log per agent. The list of projects is in `~/.loopreview/projects.json` (`LR_HOME` moves
  it). `LR_CLAUDE` and `LR_CODEX` override the agent commands.
- The server listens on 127.0.0.1 only, and refuses other hosts.

## Development

```sh
npm run dev       # continuous build
npm run check     # types, tests, build
```

- `src/core`: git, diff parsing, parts, prompts, agent runner, evaluations, scores.
- `src/cli`: the `lr` command.
- `src/server`: JSON API and live updates for the UI.
- `web`: the UI (TypeScript, no framework): `evaluation.ts` (Summary), `code.ts` (Code),
  `picker.ts` (choosing the agents), `form.ts` (New evaluation), `manifest.ts`, `diagram.ts`.

The project vocabulary is in [GLOSSARY.md](GLOSSARY.md).
