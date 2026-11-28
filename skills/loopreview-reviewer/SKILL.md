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
  someone else's key. Run `lr` from inside the repository.
- Send one round per owner publication, in **one** publish. If the file is invalid, `lr` lists
  every error with its JSON path and saves nothing: fix the file and run it again.
- Read the **published revision** with the git commands from the context, not your working copy.
  To run it, use a worktree outside the repository (`git worktree add <dir> <published head>`,
  then `git worktree remove <dir>` when you are done). Never check out another commit in the
  owner's working copy.
- Keep your JSON files outside the repository.
- Resolve or reopen only your own threads. A disputed thread is decided by a human.
- A new publication voids your approval: you are asked to check it again. When the context's
  "Next step" says no review is asked of you, send nothing and end your turn.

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
test that doesn't test what it claims are findings like any other. A bug the owner already lists
in the manifest still gets its own thread if it must be fixed.

Reproduce the owner's proofs (listed under "Proofs" in the context): run the test on the base and on
the branch and check it goes from red to green, run the command and compare its output, open the UI
and compare it with the screenshots. A proof that does not convince you (the test passes on the
base too, the screenshot is of another screen) gets a comment on its target, given with each proof in
the context: `@proof:<id>`, or `@media:<id>` for a screenshot no proof refers to.

Check the owner's diagrams (listed under "Diagrams" in the context) against the code. The owner
drew them from what they believe the code does: a step, a branch or a relation the code does not
have, or a path the code has and the diagram leaves out, is a finding. Comment on the node
(`@node:<diagram>/<node>`), or on the diagram (`@diagram:<id>`) for a missing part. The context
lists each diagram's unproven parts, the changes no proof or test covers: test the ones you can,
and say in a thread which ones need evidence before the PR.

Other reviewers may be working at the same time. Just before sending, run `lr resume --key K`
again: if a thread already covers your finding, reply to it instead of opening a duplicate.

## 3. Send your round

Run `lr publish --key K --file round.json`. The context's "Next step" gives an example file:

```json
{ "publication": 2, "verdict": "changes", "body": "What you checked and what you found.",
  "checks": [
    { "how": "ran", "what": "npm test (412 tests) and the typecheck", "result": "all pass" },
    { "how": "browser", "what": "Exported 40 rows in headless Chrome at 390px", "result": "a cell starting with = runs as a formula" },
    { "how": "read", "what": "The whole diff and the manifest's claims" } ],
  "reproduced": [ "late-wakeup", { "proof": "export-e2e", "result": "failed", "note": "exits 1 on an empty list" } ],
  "comments": [
    { "path": "src/export.ts", "line": 12, "endLine": 14, "kind": "fix", "body": "Fields are not escaped.",
      "suggestion": "const cell = escape(value);" },
    { "target": "@review", "kind": "fix", "body": "Saving a 2 MB file freezes the page for 8 s. Steps: …" },
    { "target": "@component:export", "kind": "question", "body": "Why …?" } ],
  "replies": [ { "thread": "T3", "action": "resolve" } ],
  "attention": [
    { "point": 0, "answer": "verified", "note": "Ran the suite under PHP 8.4 and 8.5." },
    { "point": 1, "answer": "not-verified", "note": "No staging database to try the migration on." } ] }
```

- `publication` is the number in your context ("latest: publication N").
- `verdict`:
  - `approve` when nothing blocking remains in your own threads and your mission (other
    reviewers handle theirs);
  - `changes` needs at least one blocking (`fix`) thread;
  - `comment` otherwise.
- `checks`: what you checked, one entry per thing, so a human sees at a glance what was verified
  and how. It is the first thing they see of your round, in the review's History. `how` is `read`
  (the code or the docs), `ran` (a command, a script, the tests), `browser` (you drove the UI) or
  `measured` (time, memory, size); `what` and `result` are one line each (`result` is optional).
  List what you actually did in this round, including what passed: "ran the suite, all pass" is
  what the human needs to know. A problem you found still gets its own thread; `body` keeps the
  details.
- `reproduced`: the owner's proofs you reproduced in this round, by id, or
  `{"proof": "<id>", "result": "failed", "note": "what you ran and got"}` for one that did not hold.
  The Summary shows "reproduced by <you>" on each. List only what you actually ran or looked at;
  a proof that fails also deserves a thread when it shows a bug.
- `kind` is `fix` (blocking), `suggest` or `question`.
- A comment goes on one of these:
  - code lines: `path`, `line` and `endLine` in the published revision, or `side: "old"` for
    removed lines. A `suggestion` is the code that replaces lines `line` to `endLine`;
  - a manifest block: `@summary` (the summary), `@attention:<i>` (counted from 0), `@media:<id>`,
    `@proof:<id>` (a proof that does not convince you), `@component:<id>`, `@diagram:<id>` (a
    diagram that misses a part of the code) or `@node:<diagram>/<node>`;
  - `@review`, for a finding with no known code line such as a UI bug or a performance problem.
    Put the steps to reproduce and the measurements in the body.
- `replies`: each of your threads that the owner marked fixed or answered gets `resolve`,
  `reopen` (with why) or a reply. A `resolve` needs no `body`: the thread shows as resolved, which
  says the fix works. Add a body only for something new (a caveat, what is left), never to repeat
  the owner's reply. `lr` refuses a round that leaves one unanswered. If the thread
  waits for a decision by the user, reply and leave it open.
- `attention`: one answer per decision and risk of the manifest, by its index (`point`, counted
  from 0). `answer` is `verified` (you checked it), `not-verified` (you could not) or
  `out-of-scope` (not part of your mission), and `note` says briefly what you checked or why
  not. For a decision, the human decides: `verified` means you checked that the owner's choice
  holds, and your note gives your view of the options. `lr` refuses `approve` and `changes` while a
  decision or a risk has no answer from you. Your answers
  carry over to your next rounds: answer again only the points that are new or that the owner
  changed (the context lists them under "Attention points"), or to change an answer. An answer
  is not a finding: a problem you found still gets its own thread.

## 4. Afterwards

Once your round is sent, stop.
- **Ephemeral subagent:** end your turn. The owner starts a new one at its next publication.
- **Agent with its own contact:** wait for the notification, then run `lr resume --key K`. If it
  says "Nothing new since your last call with this key", the notification arrived late: end your turn
  with one short line, unless its next step is something you haven't done yet, and keep your
  contact working.

To stop reviewing, run `lr stop-reviewing --key K`. Stopping is not an approval.
