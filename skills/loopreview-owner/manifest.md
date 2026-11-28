# The manifest

The manifest tells reviewers what the branch does and how to read it. LoopReview checks its
format, not its content: reviewers judge whether it is true.

## What to put in it

- Always a `summary`: what changes for the user, in 2 or 3 sentences, with no code. Put how
  it is built in the components' descriptions. See "Writing for a human" below.
- When there is UI: a before and after screenshot of each screen touched, and a video for a
  transition or a flow.
- When the branch touches more than a few files: the components and at least one diagram.
- In a `code` review: one symbol per function, method or class added or changed, with its tests
  and one explanation per test. Top-level code (a script) is a symbol too: name it after the
  file (`cli.js`).
- Honest attention points, each of the right kind (see below): the decisions a human should
  make, and what is risky or breaks. Facts about the review itself go in the publication
  message, not in an attention point (see below).

An `architecture` review has everything except `symbols`, and the branch may have no commit yet.
A `code` review needs at least one commit.

## Example

```json
{
  "version": 1,
  "review": "code",
  "summary": "Readers can comment on an article. Comments are shown under the article, oldest first.",
  "attention": [
    { "kind": "decision", "text": "Comments are shown oldest first. Newest first suits long threads better, but breaks the reading order of a discussion.",
      "options": ["Oldest first", "Newest first"], "choice": "Oldest first", "refs": ["comments"] },
    { "kind": "risk", "level": "risk", "text": "The migration drops the legacy_id column.", "refs": ["comments", "db/migrations/0042.sql"] },
    { "kind": "risk", "level": "unsure", "text": "No pagination beyond 500 comments.", "refs": ["src/comments/service.ts#CommentService.list"] }
  ],
  "media": [
    { "id": "article-page", "title": "Article page", "caption": "The list under the article.",
      "before": "shots/article-before.png", "after": "shots/article-after.png" },
    { "id": "post-comment", "title": "Post a comment", "after": "shots/post-comment.webm" }
  ],
  "components": [
    { "id": "comments", "name": "Comments", "status": "added", "description": "A `Comment` model and `CommentService` (validation, then insert), with `POST /articles/:id/comments`.",
      "files": ["src/comments/**", "src/models/comment.ts"], "dependsOn": ["articles", "users"] },
    { "id": "articles", "name": "Article page", "status": "modified", "description": "Loads the comments with the article, in one query.",
      "files": ["src/articles/*.tsx"] }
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

## Writing for a human

The Summary tab opens on its Subject block, "What changes": your `summary` first, then the
review `description` under "Context". A human reads it in a few seconds, before any code. Each
field has one job:

- `summary`: what changes for the user, in their words: the screen, the behaviour, the
  command. 2 or 3 sentences, 300 characters at most, with no code span, file path or commit
  hash. `lr` refuses the manifest otherwise and says why.
- `description` (of the review, not the manifest): why the branch exists, the problem it
  fixes. One or two sentences.
- each component's `description`: what the component does and what changed in it: modules,
  functions, data, storage, ADRs. Write it for the reviewers who will read the code. Commits
  inherited from another branch go in the review `description`, or in the `message` of a later
  publication.

Bad (one paragraph for an agent, the user's change lost in the implementation):

```json
"summary": "In the Activity tab, threads are now one compact list sorted by urgency. Each row shows the status, the thread id, a one-line title... The list is a self-contained render function (threadListHTML). The branch also carries 3f771a4 (settleScroll in web/scroll.ts)."
```

Good (the change first, the build in the components):

```json
"summary": "In the Activity tab, threads are now one list, most urgent first, instead of a four-column board. A filter shows only the threads waiting for you, and it is remembered.",
"components": [
  { "id": "threadlist", "name": "Thread list", "status": "added",
    "description": "A self-contained render function, `threadListHTML`, so other screens can call it. The filter is kept in `localStorage`.",
    "files": ["web/threadlist.ts"] }
]
```

The two commits inherited from `t3/share-test-link` (3f771a4, 7465b5b) go in the review
`description`.

A manifest written before these rules is cut for display: its first paragraph, or its first
sentences, become the lead and the rest is not shown. `details` is retired: `lr publish`
refuses it, and the `details` of an older manifest is not shown.

## Format rules

- `version` (1) and `review` (`architecture` or `code`) are required. Everything else is optional.
- `summary`: 300 characters at most, no code (`` `x` `` or a code block), file path or commit
  hash. There is no `details` field any more: `lr publish` refuses it.
- `attention[]`: `text` is required, and `kind` is `decision` or `risk` (the default).
  `refs` cites components, files or `path#Symbol`. Start `text` with one short sentence (120
  characters at most) that says what the point is about: the UI shows it as the point's title and
  folds the rest, so a human scans the titles. Put the reasons, numbers and paths after it.
  - `risk`: something to check. `level` is required: `risk`, `unsure` or `breaking`.
  - `decision`: a choice a human should make or confirm (a threshold, a default, a naming, a
    trade-off, how to label a version bump). Write the question and why it is open in `text`.
    `options` lists the answers (2 or more short strings, 120 characters at most), and `choice`
    is the one you picked, which must be one of the options; leave `choice` out when you have no
    preference. `level` is optional (`breaking` for a choice that breaks something on purpose).
    The UI shows decisions first, under "To decide".
  - A fact about the review itself, not about the code (other branches or agents editing the
    same files, commits inherited from a base or a sibling branch, tests slowed down by the
    machine load, a step you could not run here) is not an attention point: write it in the
    `description` when you create the review, or in the `message` of a later publication, which
    the History tab shows. `lr` refuses the retired `note` kind. Never write a process fact as a
    risk: a risk that is not about the code wastes every reviewer's time.

  Every reviewer must answer every decision and risk (verified, not verified, out of scope)
  before approving or requesting changes. An answer holds as long as the point's kind, level and
  text, and a decision's choice, stay the same: change them only when the point really changed,
  since that asks every reviewer for a new answer. Moving a point, editing its `refs` or a
  decision's `options` keeps the answers. An answer given on an earlier revision shows that
  revision.
- `media[]`: `id` and `title` are required, plus `before` and/or `after`. Paths are relative to
  the JSON file. Accepted types: png, jpg, jpeg, gif, webp, mp4, webm (no svg). `lr` warns above
  10 MB and refuses above 100 MB, and warns about an empty PNG (one uniform color). Once published,
  paths become media ids in the manifest of your context: send them back unchanged to keep the media.
  See "Useful screenshots" below.
- `components[]`: `id`, `name` and `status` (`added`, `modified`, `removed`) are required. The
  order is the reading order, dependencies first. `files` holds glob patterns relative to the
  repository root (`*` and `?` within a folder, `**` across folders). A file goes in the first
  component that covers it.
- `diagrams[]`: `id`, `title` and `nodes` are required. `nodes[].status` is `added`, `modified`,
  `removed` or `unchanged`. `nodes[].component` must exist. `edges[]` link two nodes of the same
  diagram.
- `symbols[]` (`code` review only): `path`, `name` and `line` are required, with line numbers of
  the branch head. `endLine` defaults to `line`. The same goes for `tests[]`. Declare every test
  the branch touches or breaks, with a range covering all its code: an undeclared test sends its file to "Outside
  components".
- Ids are unique within each list, with no space or "/".

## Useful screenshots

The human sees the before and the after in one view, switching between them (or with a slider when
both images have the same size), each shown at most at its natural size. A screenshot helps when the
change can be seen in it at a glance:

- Crop to the part that changed: the card, the panel, the dialog, with a little context around it.
  A full window at 1400 pixels hides a small change and is shrunk to fit the card.
- Take the before and the after with the same viewport, the same data and the same crop: they then
  line up pixel for pixel and the slider works. Build the base branch for the before.
- Use a device scale factor of 1. One image pixel is shown as one screen pixel, so a capture at 2x
  shows twice too large.
- At phone width, capture at the real width (390 pixels), not a scaled-down desktop window.
- Wait for the page to draw (the data loaded, fonts and images in) before capturing. `lr publish`
  warns about an empty PNG; take it again, do not publish a blank image.
- One item per screen or state, with a caption that says what to look at. A flow or a transition is a
  video (webm or mp4), not a series of screenshots.
