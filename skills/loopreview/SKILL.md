---
name: loopreview
description: Get your branch evaluated by LoopReview before the pull request. Write the manifest (what is not code, with proofs that the change works), run lr eval with the criteria and agents the user asked for, fix what the agents found, evaluate again, then send the user the link. Use it when the user asks for a review in plain words ("review", "fais une review", "relis ma branche"), for a LoopReview (or lr) evaluation, or to get the branch checked by agents before the PR. Not for ordinary coding tasks.
---

# LoopReview: evaluate your branch

You wrote the code of this branch. LoopReview launches agents that score every part of the diff
from 0 to 10 on the criteria you choose, check what you claim in your manifest, and colour the code
from red to green for the human. Your job: give them what they need to judge, run the evaluation,
and act on it.

## 1. Choose what to evaluate

The criteria: `intent` (does the job), `quality` (code quality), `approach` (best approach),
`bugs`, `regressions`, `security`. Do what the user asked: which criteria, how many agents, which
runner (`claude` or `codex`) and model. If they said nothing, fit the change:

- a small bug fix: `intent,bugs,regressions`;
- a feature or a refactor: every criterion;
- anything touching input, auth, files or the network: add `security`.

By default each criterion gets its own agent (deeper, costs more); `--one-agent` puts them all in
one. `--agent RUNNER[:MODEL]=LIST` (repeatable) sets the agents one by one, for example
`--agent claude=intent,bugs --agent codex=security`.

## 2. Commit, then write the manifest

`lr eval` evaluates the commits of the branch, not your working tree: commit everything first.
Run the project's checks (typecheck, build, tests) and fix what you know is broken.

Write the manifest, a JSON file kept outside the repository (so you don't commit it). Run
`lr help manifest` for the format and a full example. What matters:

- `proofs` (required, at least one): what shows at a glance that the change works. Pick what a
  reader trusts in a few seconds:
  - a UI change: a before/after screenshot of each screen touched (`media` item, then a proof of
    kind `media`), a video for a flow;
  - a bug fix: a test red on the base and green on the branch. Run it on both and paste the real
    output excerpts;
  - otherwise: a command a reader can replay and its real output.
  The agent on "Does the job" replays the proofs: a proof that does not hold scores low, and so
  does the evaluation.
- `task`: what the change must do, from the user's request (the feature, the bug, the acceptance
  criteria). The agents judge the code against it.
- `checks`: the project checks you ran on the commit you evaluate, with their real result.
- `decisions`: each choice a reviewer should know about, with why, and the options you weighed.
- `risks`: what could break, honestly; `level` is `risk`, `unsure` or `breaking`.
- `diagrams` for a change of more than a few files: a data model, a flow with its error paths, or
  states.
- `notes` and `files`: anything else that helps to judge (a measure, a constraint, a spec, a log).

Write only what is true: the agents check every item against the code, and a false claim scores
low. Paths in the manifest are relative to the manifest file.

## 3. Run the evaluation

```sh
lr eval --manifest <file> [--criteria LIST] [--one-agent] [--agent …] [--intent "…"]
```

Run it from the repository, on your branch (`--head` and `--base` otherwise). It waits for the
agents, a few minutes or more: run it in the background, or with a long timeout. Each agent works
in its own throwaway checkout and may install dependencies and run the tests. The output gives:

- the overall score per criterion, with a summary;
- the verification: each proof with its score;
- the findings below 8, worst first, with their part and lines;
- the items of your manifest judged weak;
- the link to the page.

`lr show <id>` prints it again; add `--json` for the whole data, part by part.

## 4. Act on it

- Fix the real problems: anything below 5, and the 5–7 that are cheap to fix. Commit.
- The agents of the next evaluation of this branch receive every earlier analysis (scores,
  findings, notes): you don't need to copy the findings into the manifest. They check what you
  fixed and report what still holds.
- An agent can be wrong. When you disagree, do not change the code to please it: add a
  `decision` to the manifest that names the finding, what you chose and why. The next agents
  judge your reason, and the human sees it.
- A proof scored low: fix the code or the proof, rerun it, and update its output in the manifest.
- Then run a new evaluation with the updated manifest. Stop when no criterion is below 8, after
  three evaluations, or when what remains needs the user's decision.

## 5. Hand over to the user

Send the user the link of the last evaluation and, in a few lines: the scores per criterion, what
you fixed, what remains and why (including where you disagree with an agent). The page needs
`lr serve` running; if it prints another port than the link's, use that one.

Create the pull request only when the user asks (or as the project's workflow says).
