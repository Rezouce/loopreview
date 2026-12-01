---
name: loopreview
description: Get your branch evaluated by LoopReview before the pull request. Write the manifest (what is not code, with proofs that the change works), prepare the evaluation with lr prepare and show the user its page, ask the user which criteria and agents to run, run them with lr run, show the finished evaluation, fix what the agents found, then prepare the next one. Use it when the user asks for a review in plain words ("review", "fais une review", "relis ma branche", "évalue ma branche"), for a LoopReview (or lr) evaluation, or to get the branch checked by agents before the PR. Not for ordinary coding tasks.
---

# LoopReview: get your branch evaluated

You wrote the code of this branch. LoopReview has agents score every part of its diff from 0 to
10 on the criteria the user picks, check what your manifest claims, and colour the code from red
to green on a page: a single HTML file, opened from the disk, with no server. You prepare the
evaluation, the user chooses the agents, you run them and act on what they find.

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
low. Paths in the manifest are relative to the manifest file, and may only point inside the
repository or the manifest's folder.

## 2. Prepare the evaluation and show its page

```sh
lr prepare --manifest <file> [--base B] [--head H]
```

It checks the manifest, prepares the evaluation of your branch (against the default branch) and
writes its page; the output gives the page's path and its `file:///` link. Show the user the
page: if your harness can display an HTML file (an HTML preview, a browser pane), display it;
otherwise give the link, which opens in any browser (`lr page <id> --open` opens it for them).
The page shows the task, the proofs and the rest of your manifest.

## 3. Ask the user which agents to run

Never choose the agents yourself, unless the user already told you which. Ask, with your
harness's question tool when it has one (choices to click), else in a message:

- the criteria: `intent` (does the job), `quality`, `approach` (best approach), `bugs`,
  `regressions`, `security`, `tests` (tested). Suggest a set that fits the change: a small bug
  fix needs `intent,bugs,regressions,tests`; a feature or a refactor, every criterion; add
  `security` for anything touching input, auth, files or the network;
- how to split them: one agent per criterion (deeper, costs more) or one agent for several;
- for each agent: the runner (`claude` or `codex`), the model (the runner's default if they do
  not say) and the reasoning level (claude: low, medium, high, xhigh, max; codex: minimal, low,
  medium, high, xhigh).

## 4. Run the agents

```sh
lr run <id> --agent RUNNER[:MODEL][@EFFORT]=CRITERIA [--agent …]
```

One `--agent` per agent, e.g. `--agent claude:opus@high=intent,tests --agent codex@high=bugs,security`.
(`--criteria`, `--one-agent`, `--runner`, `--model` and `--effort` describe agents that all
share a runner, model and level.) Run it in the background with a long timeout: it waits for
every agent, rewriting the page as each ends. Each agent works in its own throwaway checkout,
and may install dependencies and run the tests. The output gives:

- the overall score per criterion, with a summary;
- the verification: each proof with its score;
- the findings below 8, worst first, with their part and lines;
- the items of your manifest judged weak;
- the page.

When it ends, show the user the page again (step 2), now with the result. `lr show <id>` prints
the result again; add `--json` for the whole data, part by part. `lr run <id> --again a2` runs a
failed agent again.

## 5. Act on it

- Fix the real problems: anything below 5, and the 5–7 that are cheap to fix. Commit.
- The agents of the next evaluation of this branch receive every earlier analysis (scores,
  findings, notes): you don't need to copy the findings into the manifest. They check what you
  fixed and report what still holds.
- An agent can be wrong. When you disagree, do not change the code to please it: add a
  `decision` to the manifest that names the finding, what you chose and why. The next agents
  judge your reason, and the user sees it.
- A proof scored low: fix the code or the proof, rerun it, and update its output in the manifest.
- Then prepare the next evaluation (step 2), show it and ask again for its agents (step 3).
  Stop when no criterion is below 8, after three evaluations, or when what remains needs the
  user's decision.

## 6. Hand over to the user

Show the page of the last evaluation and, in a few lines: the scores per criterion, what you
fixed, what remains and why (including where you disagree with an agent).

Create the pull request only when the user asks (or as the project's workflow says).
