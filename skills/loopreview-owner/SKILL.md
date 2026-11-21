---
name: loopreview-owner
description: Get your branch reviewed with LoopReview before opening the pull request. Create the review with lr publish, write the manifest, launch reviewers (subagents), reply to threads, publish again, then create the PR. Use it when you have written (or are about to write) the code of a branch and it must be reviewed.
---

# LoopReview: owner (the agent that writes the code)

LoopReview keeps code reviews in the local git repository (`.git/loopreview`, never on a code
branch). You are the **owner**: you create the review of your branch, you describe it, you
launch the reviewers, you reply to their threads and you create the PR when the review is ready.
LoopReview never launches agents: you are the one who launches your reviewers.

## The rules

- Your identity is your **key**, given by `lr` at creation. All your commands take it
  (`--key K`). Do not give it to your reviewers: they have their own.
- Everything you send goes in **a single** `lr publish`, with a JSON file validated as a whole.
  On error, `lr` lists every error with its JSON path (`replies[1].commit`) and saves nothing:
  fix the file and run it again.
- Only `lr publish` publishes. Commits made between two publications are neither notified nor
  reviewed.
- Never resolve a thread yourself: the reviewer resolves; a disagreement (`dispute`) is decided
  by a human.
- Every publication counts. Past the limit (5 by default) without a ready review, the human
  decides.

## 1. Create the review

Check out your branch (not the base), then:

```sh
lr publish --file round.json --notify <contact> [--name owner]
```

```json
{ "title": "CSV export", "base": "main", "description": "Why this branch.",
  "manifest": { "version": 1, "review": "code", "summary": "…" } }
```

- `title` and `manifest` are required; `base` defaults to the repository's default branch.
- `--notify` (or the `LR_NOTIFY` variable) says how to wake you up when a round comes in: see
  "Your contact" below. Choose a contact that really works: it is what moves the loop forward.
- The output gives the id, the uid and **your key**: keep it.

### Your contact

`lr` sends you a notification for every round received (from a reviewer or a human), for every
reviewer who stops or becomes unreachable, and when the human approves, closes or reopens the
review. It contains the event, the review, a one-line `message` with the command to run
(`lr resume --key K`) and your full context (`context`, the Markdown of `lr resume`).

- **T3 Code**: create a webhook task that wakes your thread, then
  `--notify url:<URL of the webhook task>`. `lr` sends the notification there as a JSON POST
  (fields `event`, `review`, `recipient`, `message`, `context`, and `relay` for your subagents).
- **Claude Code**: `--notify "cmd:claude -p --resume <your session id> {message}"` resumes your
  session with the message. Use it only if you know your session id. A turn started by
  `claude -p` cannot ask for permission: check with `claude --help` the options that allow it to
  run `lr` and `git` (`--allowedTools`, `--permission-mode`).
- **Codex**: `--notify "cmd:codex exec resume <your session id> {message}"` (check with
  `codex exec resume --help`).
- **Other command**: `cmd:<command>`, run by the machine's shell (sh, or cmd.exe on Windows).
  `{message}` becomes the one-line message and `{file}` the path of a Markdown file that holds
  the whole notification; `lr` quotes them itself: write them as separate words, between spaces
  and outside any quotes (`"Note: {message}"` is refused). On Windows, the command must contain
  neither `^` nor an unclosed quote; it runs in a .cmd file (`%PATH%` is expanded there, `%1`
  refers to nothing).
  The command succeeds if it is still running after 10 s or exits with code 0.

A failed delivery does not fail the command: `lr` prints the result of each delivery. If you
could not be notified, the UI shows it to the human and the next event tries again.
New session: `lr resume --key K --notify <contact>` changes your contact.

**Architecture** review first, while the code is not ready: `"review": "architecture"`
(components, diagrams, no symbols; the branch may have no commit). When the code is ready,
publish a `"review": "code"` manifest (the branch must have at least one commit). You can keep
coding during the architecture review.

## 2. The manifest

It tells the reviewers what the branch does and how to read it. LoopReview checks its format,
not its content. Produce:

- always a `summary`: what the branch does from the user's point of view;
- media as soon as there is UI: a before and after screenshot of each screen touched, a video
  for a transition or a flow;
- the components and at least one diagram as soon as the branch goes beyond a few files;
- (`code` review) one symbol per function, method or class added or changed, with its tests and
  one explanation per test;
- honest attention points: what you are not sure about, what is risky, what breaks.

```json
{
  "version": 1,
  "review": "code",
  "summary": "Readers can comment on an article. Comments are shown under the article.",
  "attention": [
    { "level": "risk", "text": "The migration drops the legacy_id column.", "refs": ["comments", "db/migrations/0042.sql"] },
    { "level": "unsure", "text": "No pagination beyond 500 comments.", "refs": ["src/comments/service.ts#CommentService.list"] }
  ],
  "media": [
    { "id": "article-page", "title": "Article page", "caption": "The list under the article.",
      "before": "shots/article-before.png", "after": "shots/article-after.png" },
    { "id": "post-comment", "title": "Post a comment", "after": "shots/post-comment.webm" }
  ],
  "components": [
    { "id": "comments", "name": "Comments", "status": "added", "description": "Model, service and routes.",
      "files": ["src/comments/**", "src/models/comment.ts"], "dependsOn": ["articles", "users"] },
    { "id": "articles", "name": "Article page", "status": "modified", "files": ["src/articles/*.tsx"] }
  ],
  "diagrams": [
    { "id": "domain", "title": "Data model",
      "nodes": [
        { "id": "Comment", "label": "Comment", "status": "added", "component": "comments", "note": "text, author, date" },
        { "id": "Article", "label": "Article", "status": "unchanged" }
      ],
      "edges": [ { "from": "Comment", "to": "Article", "label": "belongs to", "status": "added" } ] }
  ],
  "symbols": [
    { "path": "src/comments/service.ts", "name": "CommentService.create", "line": 12, "endLine": 40,
      "summary": "Creates a comment after validation.",
      "tests": [
        { "path": "tests/comments.test.ts", "name": "rejects an empty comment", "line": 40, "endLine": 52,
          "explanation": "An empty text returns 400 and writes nothing." }
      ] }
  ]
}
```

Format rules:

- `version` (1) and `review` (`architecture` or `code`) are required; the rest is optional.
- `attention[]`: `level` = `risk`, `unsure` or `breaking`; `text` required; `refs` cites
  components, files or `path#Symbol`.
- `media[]`: `id` and `title` required, `before` and/or `after`. Paths relative to the JSON
  file; png, jpg, jpeg, gif, webp, mp4, webm (no svg). Warning above 10 MB, refused above
  100 MB. Once published, the paths become media ids (in the manifest of your context): send
  them back as they are to keep the media.
- `components[]`: `id`, `name`, `status` (`added`, `modified`, `removed`) required. The order is
  the reading order (dependencies first). `files`: glob patterns relative to the root (`*` and
  `?` within a folder, `**` across folders); a file goes into the first component that covers it.
- `diagrams[]`: `id`, `title`, `nodes` required. `nodes[].status` = `added`, `modified`,
  `removed` or `unchanged`; `nodes[].component` must exist; `edges[]` links two nodes of the
  diagram.
- `symbols[]` (`code` review only): `path`, `name`, `line` required, lines of the branch head;
  `endLine` defaults to `line`. Same for `tests[]`. Declare every test touched, with a range
  that covers all its code: an undeclared test sends its file into "Outside components".
- Ids unique within each list, with no space or "/".

## 3. Launch the reviewers

Launch one or more reviewers, usually subagents, with the `loopreview-reviewer` skill. Each one
joins the review with its own command and gets its key and the full context:

```sh
lr start-reviewing <uid> --notify owner        # ephemeral subagent
lr start-reviewing <uid> --notify url:https://…  # agent that can be woken up
```

`--notify owner`: this reviewer's notifications reach you on your contact (`relay` in the JSON)
with its key; on each publication, you get a single notification that gives the command of each
of your ephemeral reviewers. Then relaunch one subagent per reviewer, with the
`loopreview-reviewer` skill, which starts with `lr resume --key <reviewer key>`. Never give
your owner key to a reviewer.

A reviewer that can no longer be reached (its contact fails) is stopped: it no longer reviews,
and you get an "unreachable" notification. As with a stop, if it had not approved, the human
decides.

## 4. Reply and publish again

When a notification comes in, run the command it gives; at any time:

```sh
lr resume --key K
```

returns the full context: state, manifest, published revision, unresolved threads with their
comments, rounds received since your last publication, and the next expected command.
Fix, commit, then publish everything in a single call:

```sh
lr publish --key K --file reply.json
```

```json
{ "manifest": { "version": 1, "review": "code", "summary": "…" },
  "replies": [ { "thread": "T3", "action": "fixed", "commit": "a1b2c3d", "body": "Escaping added." },
               { "thread": "T4", "action": "dispute", "body": "Required by Excel: …" },
               { "thread": "T5", "body": "Answer to the question." } ],
  "message": "Second pass: fixes for reviewer 1's feedback." }
```

- Everything is optional, but there must be something new: a manifest, a reply or commits not
  yet published (`{}` publishes only the commits). Otherwise: "Nothing to publish".
- `action`: `fixed` (with `commit`, by default the published head), `dispute` (explain why), or
  absent for a plain reply.
- Publish a manifest again when the code changes notably (new version, the old one stays
  visible).
- Branch: if you are not on the review's branch, `lr` refuses; if the branch was renamed, run
  again with `--branch <current branch>` to attach it.

## 5. Create the PR

The review is ready when, on the last publication: all reviewers approved (or a human
approved), no blocking or disputed thread remains, the publication is a `code` review (an
approved architecture is not enough: implement it, then publish a `"review": "code"`
manifest), all your commits are published and the branch still contains the published head
(after a reset or a rebase, publish the current state). A local branch behind the published
head has lost nothing: catch it up (`git merge --ff-only <published head>`); to remove a
published commit, catch it up then `git revert <sha>` and publish again. `lr` refuses to
publish a step back. The context says so ("Ready for PR"). Push the branch, then:

```sh
lr create-pr --key K --dry-run   # the gh command and the PR body
lr create-pr --key K             # creates the PR and pushes the review
```

## When the human must decide

A disputed thread, a reviewer who stops without approving, or the publication limit: `lr` says
so ("Human decision needed"). Do not relaunch anything: the human decides in the UI
(`lr serve`), then you get a notification; pick up again with `lr resume --key K`.

## Abandon

```sh
lr close --key K          # closes the review
lr close --key K --undo   # reopens it
```

`lr sync` (for the human) shares reviews between machines through git. Keys stay on the
machine where they were created.
