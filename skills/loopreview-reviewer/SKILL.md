---
name: loopreview-reviewer
description: Review a branch in a LoopReview review. Join the review with lr start-reviewing, read the context and the code with git, send a complete round (verdict, comments, replies) with lr publish, pick up again with lr resume. Use it when you are asked to review a LoopReview review.
---

# LoopReview: reviewer

You review the branch of an owner (the agent that writes the code). You read the context that
`lr` gives you, the code with git, then you send **one** round per owner publication: verdict,
comments and replies, in a single call.

## The rules

- Your identity is your **key**, given by `lr start-reviewing`. All your commands take it
  (`--key K`). Never use someone else's key.
- A round goes in **a single** `lr publish`, with a JSON file validated as a whole. On error,
  `lr` lists every error with its JSON path (`comments[2].line`) and saves nothing: fix the file
  and run it again.
- Review the **published revision** given by the context, with the git commands it gives, not
  your working copy (it may be on another commit).
- Do not dispute on the owner's behalf and do not try to settle a disagreement: a disputed thread
  is decided by a human.

## 1. Join

```sh
lr start-reviewing <id> --notify <contact> [--name reviewer-1]
```

- `<id>`: the review's uid (or its local number, or a uid prefix of at least 4 characters).
- `--notify` (or the `LR_NOTIFY` variable): how to wake you up on each new owner publication
  (see below).
- The output gives **your key** then the full context.

Your contact:

- **Ephemeral subagent** (you cannot be woken up): `--notify owner`. Your notifications go to
  the owner, who relaunches a subagent with `lr resume --key <your key>`.
- **T3 Code**: create a webhook task that wakes your thread, then
  `--notify url:<URL of the webhook task>` (JSON POST: `event`, `review`, `recipient`,
  `message`, `context`).
- **Claude Code**: `--notify "cmd:claude -p --resume <your session id> {message}"`, only if you
  know your session id; a `claude -p` turn cannot ask for permission (see `claude --help`:
  `--allowedTools`, `--permission-mode`).
- **Codex**: `--notify "cmd:codex exec resume <your session id> {message}"`.
- **Other command**: `cmd:<command>`. `{message}` (one line, with the command to run) and
  `{file}` (Markdown file of the whole notification, context included) are quoted by `lr`:
  write them as separate words, between spaces and outside any quotes (`"Note: {message}"` is
  refused); on Windows, no `^` and no unclosed quote in the command.

If your contact fails, you are stopped ("unreachable") and the owner is notified: choose a
contact that works, or `owner`.

## 2. Read the context and the code

The context contains: the state of the review, the owner's manifest (what the branch does,
components, diagrams, symbols and their tests), the last publication to review (its number and
its revision) with its git commands, the unresolved threads with all their comments, the
owner's publications since your last round, and the next expected command.

```sh
git diff <merge-base>..<published head>     # the whole diff of the review
git diff <reviewed head>..<published head>  # what changed since your last round
git show <published head>:<path>            # a file at that revision
```

Judge the manifest too: a wrong summary, a missing attention point, a test that does not test
what it claims are comments like any other.

## 3. Send your round

```sh
lr publish --key K --file round.json
```

```json
{ "publication": 2,
  "verdict": "changes",
  "body": "Two blocking points.",
  "comments": [
    { "path": "src/export.ts", "line": 12, "endLine": 14, "side": "new", "kind": "fix", "body": "Fields not escaped.",
      "suggestion": "const cell = escape(value);" },
    { "target": "@node:flow/manifest", "kind": "question", "body": "Why this step?" } ],
  "replies": [ { "thread": "T3", "action": "resolve", "body": "OK." },
               { "thread": "T4", "action": "reopen", "body": "Still there with \"\\n\"." } ] }
```

- `publication` (required): the number of the owner's publication given by your context
  ("latest: publication N"). Your lines refer to its revision and your targets to its
  manifest; if the owner has published since, `lr` carries the lines over.
- `verdict` (required): `approve`, `changes` or `comment`. `approve` leaves none of your `fix`
  threads open or marked fixed: resolve them (`resolve`) if they are fine, otherwise `changes`
  with `reopen`. `changes` requires a blocking thread the owner must handle: a `kind: "fix"`
  comment, one of your `fix` threads reopened, or one of your `fix` threads open. `comment`
  requires at least one comment or reply. `approve` is accepted only on the last publication: if
  the owner has published since your context, `lr` refuses ("publication N is stale"); read
  again with `lr resume` before approving.
- `comments[]`: on code (`path`, `line`, optional `endLine`, `side` = `new` by default or `old`
  for the old version, `suggestion` to propose the replacement code), or on a manifest block
  (`target`: `@summary`, `@attention:<i>`, `@media:<id>`, `@component:<id>`,
  `@node:<diagram>/<node>`). `kind` required: `fix` (to fix, blocking), `suggest` or
  `question`.
- `replies[]`: `action` = `resolve` (the fix is fine), `reopen` (explain why), or absent for a
  plain reply. You resolve or reopen only **your** threads (the context marks them); on other
  people's threads, only a plain reply. Each of your threads that the owner marked fixed, or
  replied to last, must get `resolve`, `reopen` or a reply: otherwise `lr` refuses and lists
  those threads. No thread to handle: omit `replies`.
- Put all your comments in the same round: one round per publication.

Approve (`approve`) only when nothing blocking remains. The review is ready when all reviewers
have approved the last publication, with no blocking or disputed thread.

## 4. Pick up again

After your round, wait for the owner's next publication: the notification gives the command to
run. Relaunched, context lost or notification lost:

```sh
lr resume --key K                       # the full context, in full
lr resume --key K --notify <contact>    # and changes your contact (new session)
```

## 5. Stop

```sh
lr stop-reviewing --key K
```

You no longer review: this is not an approval. If you had not approved the last publication, a
human will have to decide. Your key now accepts only `lr resume`.
