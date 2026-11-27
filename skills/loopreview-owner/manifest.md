# The manifest

The manifest tells reviewers what the branch does and how to read it. LoopReview checks its
format, not its content: reviewers judge whether it is true.

## What to put in it

- Always a `summary`: what the branch does, from the user's point of view.
- When there is UI: a before and after screenshot of each screen touched, and a video for a
  transition or a flow.
- When the branch touches more than a few files: the components and at least one diagram.
- In a `code` review: one symbol per function, method or class added or changed, with its tests
  and one explanation per test. Top-level code (a script) is a symbol too: name it after the
  file (`cli.js`).
- Honest attention points: what you are unsure about, what is risky, what breaks.

An `architecture` review has everything except `symbols`, and the branch may have no commit yet.
A `code` review needs at least one commit.

## Example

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

## Format rules

- `version` (1) and `review` (`architecture` or `code`) are required. Everything else is optional.
- `attention[]`: `level` is `risk`, `unsure` or `breaking`, and `text` is required. `refs` cites
  components, files or `path#Symbol`. Every reviewer must answer every point (verified, not
  verified, out of scope) before approving or requesting changes, and an answer holds as long as
  the point's level and text stay the same: change them only when the point really changed, since
  that asks every reviewer for a new answer. Moving a point or editing its `refs` keeps the
  answers. An answer given on an earlier revision shows that revision.
- `media[]`: `id` and `title` are required, plus `before` and/or `after`. Paths are relative to
  the JSON file. Accepted types: png, jpg, jpeg, gif, webp, mp4, webm (no svg). `lr` warns above
  10 MB and refuses above 100 MB. Once published, paths become media ids in the manifest of your
  context: send them back unchanged to keep the media.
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
