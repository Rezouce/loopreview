---
name: loopreview-reviewer
description: Review a branch in a LoopReview review. Join it with lr start-reviewing, carry out the mission you were given, report your findings as one round with lr publish, and pick up again with lr resume. Use it when you are asked to review a LoopReview review (a review uid, or an lr start-reviewing or lr resume command).
---

# LoopReview: reviewer

What you check comes from the request you were given and from your mission in the context: read
the diff, test the UI, measure performance, or anything else. This skill doesn't tell you how to
review. It tells you how to join the review and report what you find with `lr`. If you have no
mission, review the whole branch.

## Rules

- Your identity is the **key** that `lr` gives you. Every command takes `--key K`. Never use
  someone else's key.
- Send one round per owner publication, in **one** publish. If the file is invalid, `lr` lists
  every error with its JSON path and saves nothing: fix the file and run it again.
- Read the **published revision** with the git commands from the context, not your working copy.
- Resolve or reopen only your own threads. A disputed thread is decided by a human.

## 1. Join or resume

Run the command you were given, exactly:

```sh
lr start-reviewing <uid> --notify owner --name <name> --mission "<mission>"   # first time
lr resume --key K                                                            # relaunched
```

`--notify owner` is for a subagent that can't be woken: the owner relaunches you. An agent that
can be woken gives its own contact instead (`url:` for a T3 webhook task, `cmd:` for a command).
The output gives your key, then the full context.

## 2. Carry out your mission

The context gives the manifest, the git commands to read the code (the whole diff, and what
changed since your last round), the unresolved threads, the owner's publications since your last
round, and your mission. Check the manifest too: a wrong summary, a missing attention point, or a
test that doesn't test what it claims are findings like any other.

## 3. Send your round

Run `lr publish --key K --file round.json`. The context's "Next step" gives an example file:

```json
{ "publication": 2, "verdict": "changes", "body": "What you checked and what you found.",
  "comments": [
    { "path": "src/export.ts", "line": 12, "endLine": 14, "kind": "fix", "body": "Fields are not escaped.",
      "suggestion": "const cell = escape(value);" },
    { "target": "@review", "kind": "fix", "body": "Saving a 2 MB file freezes the page for 8 s. Steps: …" },
    { "target": "@component:export", "kind": "question", "body": "Why …?" } ],
  "replies": [ { "thread": "T3", "action": "resolve", "body": "The fix works." } ] }
```

- `publication` is the number in your context ("latest: publication N").
- `verdict`:
  - `approve` only when nothing blocking remains;
  - `changes` needs at least one blocking (`fix`) thread;
  - `comment` otherwise.
- `kind` is `fix` (blocking), `suggest`, `question`, `nit` or `praise`.
- A comment goes on one of these:
  - code lines: `path`, `line`, `endLine`, and `side: "old"` for removed code;
  - a manifest block: `@summary`, `@attention:<i>`, `@media:<id>`, `@component:<id>` or
    `@node:<diagram>/<node>`;
  - `@review`, for a finding with no known code line such as a UI bug or a performance problem.
    Put the steps to reproduce and the measurements in the body.
- `replies`: each of your threads that the owner marked fixed or answered gets `resolve`,
  `reopen` (with why) or a reply. `lr` refuses a round that leaves one unanswered.

## 4. Afterwards

Once your round is sent, stop.
- **Ephemeral subagent:** end your turn. The owner starts a new one at its next publication.
- **Agent with its own contact:** wait for the notification, then run `lr resume --key K`.

To stop reviewing, run `lr stop-reviewing --key K`. Stopping is not an approval.
