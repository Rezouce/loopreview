---
name: loopreview-owner
description: Run a LoopReview review of your branch before the pull request. Create it with lr publish, launch the reviewers the user asked for, answer their threads, publish again, send the user the review link for their own review, then create the PR. Use it when the user asks for a LoopReview (or lr) review, or asks you to get your branch reviewed by agents before the PR ("get it reviewed", "launch a review with 3 agents"). Not for ordinary coding tasks.
---

# LoopReview: owner

You wrote the code of this branch, so you drive its review. `lr` stores the review in git and
tells you at every step what to do next. LoopReview launches no agent: you launch the reviewers.

## Rules

- Your identity is the **key** that `lr` gives you when you create the review. Every later
  command takes `--key K`. Never give it to a reviewer. Run `lr` from inside the repository.
- Everything you send goes in **one** publish with one JSON file. If the file is invalid, `lr`
  lists every error with its JSON path and saves nothing: fix the file and run it again.
- Only a publish publishes. Commits made in between are not reviewed.
- Each reviewer has a limit of rounds (3 by default); an approval does not count. A publication
  asks for a review only from the reviewers that have rounds left. When none is left, the human
  decides. Before publishing, run the project's checks and
  fix what you know is broken.
- Keep your JSON files outside the repository, so you don't commit them.
- Never resolve a thread: the reviewer does. A disputed thread is decided by a human.
- When the context says "Human decision needed", relaunch nothing and wait to be notified.

## The loop

1. **Create the review** from your branch, not the base. Write the manifest first: read
   [manifest.md](manifest.md), next to this file.
   ```sh
   lr publish --file new-review.json --notify <your contact>
   ```
   The file is `{ "title": "…", "base": "main", "description": "Why this branch.", "manifest": { … } }`.
   A human reads the summary first: write it for them, what changes for the user (the effect,
   not the mechanism) in at most 2 sentences with no code, and put how it is built in the
   components (see "Writing for a human" in manifest.md). Good: "Agents approving is no longer enough: the PR
   now waits for your approval, unless you switch on auto-approve. An agent woken up late about
   something already handled is now told that nothing changed." Bad: "Adds `needsHuman` to
   `src/core/turn.ts` and dedupes webhook wakeups by the key's last call." For a branch of
   more than a few files, cut a few main components, mark tests and docs as supporting, and give
   each a one-sentence `summary`, its `changes` and a `note` on its key files only ("Cutting
   components" in manifest.md), then the diagrams that explain how it works: a data model, a flow
   with its error paths, or states ("Choosing diagrams" in manifest.md).
   Then give your proofs and project checks (manifest.md, "Proofs and project checks"): a
   before/after for a UI change, a test red on the base and green on the branch for a bug fix,
   and the result of the typecheck, the build and the tests on the commit you publish.
   Add `"autoApprove": true` only if the user said they will not review the branch themselves: the
   agents' approval is then enough for the PR. Keep the key from the output. If the code isn't ready, publish an `"architecture"` manifest
   first, keep coding, then publish a `"code"` one.
2. **Launch the reviewers** (see below).
3. **Read what came back** with `lr resume --key K`, even when a notification carries a copy of
   the context: that copy may already be stale. It gives the state, the threads, the rounds
   received (each opens with what the reviewer checked and how, under "Checked:", then the proofs
   they reproduced, under "Proofs:"), each reviewer's answer to your attention points, and a **Next step** with the exact command and an example
   file. Follow it. A point answered "not verified" is still open: check it yourself, or tell the
   user when you hand over the PR.
4. **Answer** in one publish: fix and commit, then send `replies` (`fixed` with its `commit`,
   `dispute` with why, or a plain reply). When you publish new commits, send an updated manifest
   (keep the attention points that still hold word for word), or `"manifestUnchanged": true` when
   its summary, components and symbols still describe the code: `lr` refuses new commits with
   neither, so the human never reads a stale description. Add a `message` for what the human should know about this publication (main merged in, commits
   inherited from another branch, a step you could not run): it is not an attention point.
   - Answer every thread, duplicates included.
   - When two reviewers disagree, choose, and say why in both threads.
   - A thread that needs a decision only the user can make: ask the user before answering.
5. **Relaunch** your ephemeral reviewers (see below), then go back to step 3.
6. **Hand the review to the user** once the agents are done: the Next step says the agents
   approved and the PR waits for the user's approval. Send the user the link from the "Web UI" line
   of `lr resume --key K`, so they can review the branch in turn. Say in a few lines what the reviewers found and what you changed,
   and that the page needs `lr serve` running (if it prints another port, use that one). Then
   wait: their round notifies you like any other. A round that only comments is not a go: answer
   its threads as in step 4, and its message, with no thread, in your conversation with the user.
   - They request changes: go back to step 3.
   - They approve in the web UI: go to step 7.
   - They tell you instead that they will not review: run `lr auto-approve --key K`, then go to
     step 7.
   A review created with `"autoApprove": true` skips this step.
7. **Create the PR** when the context says "Ready for PR: yes" and the Next step tells you to.
   When the user checked "Create the PR once ready", `lr` pushes the branch and creates the PR
   itself as soon as the review is ready: the context then gives its URL, and there is nothing to
   do. The Next step asks you only when that failed, or when the review is auto-approved.
   Push the branch, then run `lr create-pr --key K --dry-run` and `lr create-pr --key K`.
   When the user approved without asking for it, the Next step says so: leave the PR to them, or
   create it when they ask.
   - A thread marked fixed blocks the PR until it is verified, even after the user's approval.
     When no reviewer will verify it (its author stopped or used its rounds, or the user opened it),
     the Next step names it: ask the user to verify it in the web UI (resolve or reopen). When that
     is the whole step, end your turn.

## Your contact

`lr` uses your contact to wake you when a round arrives, a reviewer stops, or the human decides.
Pick one that really works:

- T3 Code: create a webhook task that wakes your thread, then `--notify url:<its URL>`.
- Claude Code: `--notify "cmd:claude -p --resume <your session id> {message}"`, only if you know
  your session id. A `claude -p` turn can't ask for permissions: check `claude --help`.
- Codex: `--notify "cmd:codex exec resume <your session id> {message}"`.
- Any other command: `cmd:<command>`, with `{message}` (one line) or `{file}` (the whole
  notification as Markdown) as separate words. `lr` refuses a command it can't run safely and
  says why.

Keep your contact working until the PR is created or the review is closed. Never pause or
delete it, even when the agents are done: the user can still comment, and that notification would be
lost.

Notifications sent while you are busy arrive late, sometimes several in a row, about things you
already handled. When `lr resume` says "Nothing new since your last call with this key", end your turn
with one short line, unless its next step is something you haven't done yet.

In a new session, `lr resume --key K --notify <contact>` changes your contact.

## Launching reviewers

The user decides how the branch is reviewed: how many reviewers, which models, and what each one
checks (for example "one for regressions, one tests the whole UI, one measures performance").
Do exactly that, with your host's way of starting agents. If the user said nothing, start one
reviewer with no mission.

Give each reviewer a prompt that contains:

- "Use the `loopreview-reviewer` skill."
- The command to join:
  `lr start-reviewing <uid> --notify owner --name <name> --mission "<mission>"`.
  - The mission is the part of the user's request about this reviewer, in the user's words.
  - The name is a short label for it (`regressions`, `ui`). A name stays taken after its
    reviewer stops: a replacement (after a stop, an unreachable reviewer or the human's "Relaunch
    reviewers") gets a new name (`regressions-2`) and the old mission, from the "Reviewers"
    section of `lr resume --key K`.
  - Use `--notify owner` for a subagent that can't be woken. An agent that can be woken uses its
    own contact instead.
- What the reviewer needs to work: the working directory, how to run the project, and the
  user's constraints.
- Nothing of your own that narrows or widens the mission. Never your key.

`lr` keeps each reviewer's mission. With `--notify owner`, the reviewers' notifications come to
you. At each publication, one message lists every ephemeral reviewer to relaunch, with its
`lr resume --key …` command and its mission. For each one, start a new subagent on the same
model, with the same prompt as the first time, but with that command instead of the
start-reviewing one, and the mission word for word. Relaunch each reviewer once per publication:
the notification, the publish output and the "Next step" may all ask, and they stop once its
key has resumed. Relaunch it once more only if its subagent ended without sending its round. If you lose track, the "Reviewers" section of `lr resume --key K` gives the same
commands.

## Other commands

- A different or renamed branch: `lr publish --key K --file f.json --branch <current branch>`
  attaches the review to the current branch.
- To abandon the review: `lr close --key K` (`--undo` reopens it).
