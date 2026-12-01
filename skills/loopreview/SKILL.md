---
name: loopreview
description: Get your branch evaluated by LoopReview before the pull request. Write the manifest (what is not code, with proofs that the change works), prepare the evaluation with lr prepare and send the user its link so they read it and choose the agents, wait for the agents with lr wait, fix what they found, then prepare the next evaluation. Use it when the user asks for a review in plain words ("review", "fais une review", "relis ma branche", "évalue ma branche"), for a LoopReview (or lr) evaluation, or to get the branch checked by agents before the PR. Not for ordinary coding tasks.
---

# LoopReview: get your branch evaluated

You wrote the code of this branch. LoopReview has agents score every part of its diff from 0 to
10 on the criteria the user picks, check what your manifest claims, and colour the code from red
to green. You prepare the evaluation; the user reads it and chooses the agents; you act on what
they find.

## 1. Commit, then write the manifest

`lr` evaluates the commits of the branch, not your working tree: commit everything first. Run
the project's checks (typecheck, build, tests) and fix what you know is broken.

Write the manifest, a JSON file kept outside the repository (so you don't commit it). Run
`lr help manifest` for the format and a full example. What matters:

- `proofs` (required, at least one): what shows at a glance that the change works. Pick what a
  reader trusts in a few seconds:
  - a UI change: a before/after screenshot of each screen touched (`media` item, then a proof of
    kind `media`), a video for a flow;
  - a bug fix: a test red on the base and green on the branch. Run it on both and paste the real
    output excerpts;
  - otherwise: a command a reader can replay and its real output.
  The agent on "Does the job" replays the proofs: a proof that does not hold scores low.
- `task`: what the change must do, from the user's request (the feature, the bug, the acceptance
  criteria). The user reads it first, and the agents judge the code against it.
- `checks`: the project checks you ran on the commit you evaluate, with their real result.
- `decisions`: each choice a reviewer should know about, with why, and the options you weighed.
- `risks`: what could break, honestly; `level` is `risk`, `unsure` or `breaking`.
- `diagrams` for a change of more than a few files: a data model, a flow with its error paths, or
  states.
- `notes` and `files`: anything else that helps to judge (a measure, a constraint, a spec, a log).

Write only what is true: the agents check every item against the code, and a false claim scores
low. Paths in the manifest are relative to the manifest file.

## 2. Prepare the evaluation and send the link

```sh
lr prepare --manifest <file> [--base B] [--head H]
```

It checks the manifest, prepares the evaluation of your branch (against the default branch) and
prints its link, starting `lr serve` in the background when it does not run. Send the user that
link: on its page they read the task, the proofs and the rest of your manifest, choose the
criteria and the agents (runner, model, reasoning level) and start it.

Do not choose the agents yourself. Only when the user tells you to (or said beforehand which
agents to use), start it from the terminal instead: `lr run <id> --criteria … [--runner …]
[--model …] [--effort …]`, or `--agent RUNNER[:MODEL][@EFFORT]=CRITERIA` for each agent.

## 3. Wait for the agents

```sh
lr wait <id>
```

Run it in the background, with a long timeout: it returns once the user has started the
evaluation and every agent has ended. Each agent works in its own throwaway checkout, and may
install dependencies and run the tests. The output gives:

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
  judge your reason, and the user sees it.
- A proof scored low: fix the code or the proof, rerun it, and update its output in the manifest.
- Then prepare the next evaluation (step 2) and send its link: the user chooses its agents again.
  Stop when no criterion is below 8, after three evaluations, or when what remains needs the
  user's decision.

## 5. Hand over to the user

Send the user the link of the last evaluation and, in a few lines: the scores per criterion, what
you fixed, what remains and why (including where you disagree with an agent).

Create the pull request only when the user asks (or as the project's workflow says).
