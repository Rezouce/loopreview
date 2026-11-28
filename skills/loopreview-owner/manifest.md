# The manifest

The manifest tells reviewers what the branch does and how to read it. LoopReview checks its
format, not its content: reviewers judge whether it is true.

## What to put in it

- Always a `summary`: what changes for the user, in at most 2 sentences, with no code. Put how
  it is built in the components' `changes`. See "Writing for a human" below.
- When there is UI: a before and after screenshot of each screen touched, and a video for a
  transition or a flow. The Summary warns the human when the branch changes UI files and has no
  screenshot.
- Proofs that the change works (`proofs`): the before/after of a UI change, and for a bug fix a test
  that fails on the base and passes on the branch. See "Proofs and project checks" below.
- The project checks you ran before publishing (`checks`): typecheck, build, tests, with their result.
- When the branch touches more than a few files: the components (see "Cutting components" below)
  and at least one diagram, of the kinds that explain this branch (see "Choosing diagrams" below).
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
  "proofs": [
    { "id": "comments-shown", "kind": "media", "title": "Comments are listed under the article", "media": "article-page" },
    { "id": "empty-comment", "kind": "test", "title": "An empty comment is refused with 400",
      "test": { "path": "tests/comments.test.ts", "name": "rejects an empty comment" },
      "base": { "result": "fail", "output": "Expected 400\nReceived 201" },
      "head": { "result": "pass", "output": "1 passed (12 ms)" } },
    { "id": "post-e2e", "kind": "command", "title": "Posting through the API stores the comment",
      "command": "curl -s -X POST localhost:3000/articles/1/comments -d text=hi", "output": "{\"id\": 12, \"text\": \"hi\"}" }
  ],
  "checks": [
    { "name": "typecheck", "command": "npm run typecheck", "result": "pass" },
    { "name": "build", "command": "npm run build", "result": "pass" },
    { "name": "tests", "command": "npx vitest run", "result": "pass", "summary": "604 tests", "output": "Test Files 40 passed (40)\nTests 604 passed (604)" }
  ],
  "components": [
    { "id": "comments", "name": "Comments", "status": "added",
      "summary": "Readers post comments, checked before they are saved.",
      "changes": ["A comment is refused when empty or longer than 2000 characters.", "The article page loads its comments with the article, in one query."],
      "files": [{ "path": "src/comments/service.ts", "note": "Validates, then inserts the comment" }, "src/comments/**", "src/models/comment.ts"],
      "dependsOn": ["articles", "users"] },
    { "id": "articles", "name": "Article page", "status": "modified", "summary": "Shows the comments under the article.",
      "files": ["src/articles/*.tsx"] },
    { "id": "tests", "name": "Tests", "status": "added", "summary": "Covers validation and the comment list.",
      "files": ["tests/**"], "supporting": true }
  ],
  "diagrams": [
    { "id": "domain", "title": "Data model",
      "nodes": [
        { "id": "Comment", "label": "Comment", "status": "added", "component": "comments", "note": "text, author, date" },
        { "id": "Article", "label": "Article", "status": "unchanged" }
      ],
      "edges": [ { "from": "Comment", "to": "Article", "label": "belongs to", "status": "added" } ] },
    { "id": "post", "title": "Posting a comment", "kind": "flow",
      "nodes": [
        { "id": "form", "label": "Reader sends", "status": "unchanged", "type": "human" },
        { "id": "check", "label": "Text valid?", "status": "added", "type": "decision", "component": "comments",
          "tests": [{ "path": "tests/comments.test.ts", "name": "rejects an empty comment" }] },
        { "id": "save", "label": "Save the comment", "status": "added", "component": "comments" }
      ],
      "edges": [
        { "from": "form", "to": "check" },
        { "from": "check", "to": "save", "type": "branch", "label": "if valid", "status": "added" },
        { "from": "check", "to": "form", "type": "back", "label": "error shown", "status": "added",
          "tests": [{ "path": "tests/comments.test.ts", "name": "rejects an empty comment" }] }
      ] }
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

The Summary tab opens on the Subject card: the review title, your `summary` under it, and the
review `description` folded under "Why?". A human reads it in a few seconds, before any code.
Each field has one job:

- `summary`: what changes for the user, in their words: the screen, the behaviour. The
  effect, not the mechanism. At most 2 sentences and 300 characters, with no code span, `lr`
  command, file path or commit hash. `lr` refuses the manifest otherwise and says why.
- `description` (of the review, not the manifest): why the branch exists, the problem it
  fixes. One or two sentences. The human opens it when they want to know why.
- the components: how it is built, in each component's `summary` and `changes` and in the `note`
  of its key files (see "Cutting components" below). Commits inherited from another branch go in
  the review `description`, or in the `message` of a later publication.
- Component `name`s, attention point titles, media and diagram titles: plain words a human
  understands without the code ("Duplicate notifications", not "seen fingerprint"). Keep
  identifiers (function, field, flag names) for the components' `changes`, `symbols` and the text
  after a point's first sentence.

Bad (one paragraph for an agent, the user's change lost in the implementation):

```json
"summary": "In the Activity tab, threads are now one compact list sorted by urgency. Each row shows the status, the thread id, a one-line title... The list is a self-contained render function (threadListHTML). The branch also carries 3f771a4 (settleScroll in web/scroll.ts)."
```

Bad too (agent jargon, even with no code): "Dedupes webhook wakeups by the key's last call, and
adds a needsHuman flag." The human does not know what a wakeup or a key is: say what they see.

Good (the effect for the user, in 2 sentences):

```json
"summary": "Agents approving is no longer enough: the PR now waits for your approval, unless you switch on auto-approve. An agent woken up late about something already handled is now told that nothing changed."
```

Good (the change first, the build in the components):

```json
"summary": "In the Activity tab, threads are now one list, most urgent first, instead of a four-column board. A filter shows only the threads waiting for you, and it is remembered.",
"components": [
  { "id": "threadlist", "name": "Thread list", "status": "added",
    "summary": "Lists the threads, most urgent first, with a filter on the ones waiting for you.",
    "changes": ["The list is one render function that other screens can call.", "The filter is remembered in the browser."],
    "files": [{ "path": "web/threadlist.ts", "note": "Renders the list and its filter" }] }
]
```

The two commits inherited from `t3/share-test-link` (3f771a4, 7465b5b) go in the review
`description`.

A manifest written before these rules is cut for display: its first paragraph, or its first
sentences, become the lead and the rest is not shown. `details` is retired: `lr publish`
refuses it, and the `details` of an older manifest is not shown.

## Format rules

- `version` (1) and `review` (`architecture` or `code`) are required. Everything else is optional.
- `summary`: 2 sentences and 300 characters at most, no code (`` `x` `` or a code block), `lr`
  command, file path or commit hash. There is no `details` field any more: `lr publish` refuses it.
- `attention[]`: `text` is required, and `kind` is `decision` or `risk` (the default).
  `refs` cites components, files, `path:line` or `path#Symbol`; a decision or a risk is shown in
  the first component its refs cite. Start `text` with one short sentence (120
  characters at most) that says what the point is about: the UI shows it as the point's title and
  folds the rest, so a human scans the titles. Put the reasons, numbers and paths after it.
  - `risk`: something to check. `level` is required: `risk`, `unsure` or `breaking`.
  - `decision`: a choice a human should make or confirm (a threshold, a default, a naming, a
    trade-off, how to label a version bump). Write the question and why it is open in `text`.
    `options` lists the answers (2 or more short strings, 120 characters at most), and `choice`
    is the one you picked, which must be one of the options; leave `choice` out when you have no
    preference. `level` is optional (`breaking` for a choice that breaks something on purpose).
    The UI lists decisions first, in the Summary's "For you" block, and the human answers each
    one in the component it cites (or in that block). A human who picks another option, or
    writes their own, sends you a thread on `@attention:<i>` that starts with "I choose:": treat
    it as their decision.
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
- `proofs[]`: `id`, `kind` and `title` are required; at most 12. `title` says in one line (200
  characters at most) what the proof shows. By `kind`:
  - `media`: `media` is the `id` of an item of `media[]`, and an item has at most one proof. A
    media item no proof refers to is still shown in the block, as a proof titled like the item.
  - `test`: `test` (`path` and `name`, as the runner prints it), then `base` and `head`, each with
    `result` (`pass` or `fail`) and an optional `output` excerpt.
  - `command`: `command`, and an optional `output` excerpt.
  Outputs are excerpts of 2000 characters at most: the relevant lines, not the whole log.
- `checks[]`: `name` (unique) and `result` (`pass` or `fail`) are required; `command`, `summary`
  (what the line shows in place of the name, like "604 tests") and `output` are optional; at most 12.
- `components[]`: `id`, `name` and `status` (`added`, `modified`, `removed`) are required. List
  the main components first, dependencies first. `files` holds glob patterns relative to the
  repository root (`*` and `?` within a folder, `**` across folders), and key files as
  `{ "path": "…", "note": "…" }` (one path, no pattern; the note is 100 characters at most). A file
  goes in the first component that covers it. `summary` is one sentence (160 characters at most),
  `changes` 5 bullets at most (200 characters each), `supporting` is `true` or `false`. An old
  `description` is still accepted: it is shown when `summary` is missing.
- `diagrams[]`: `id`, `title` and `nodes` are required. `kind` is `data` (the default), `flow` or
  `states` (see "Choosing diagrams" below). `nodes[].status` is `added`, `modified`, `removed` or
  `unchanged`. `nodes[].component` must exist. `edges[]` link two nodes of the same diagram.
  - `flow`: `nodes[].type` is `step` (the default), `decision`, `external` or `human`;
    `edges[].type` is `next` (the default), `branch` (its `label`, the condition, is required) or
    `back` (a retry or a loop).
  - `states`: `nodes[].initial` and `nodes[].final` are `true` or `false`; every edge needs its
    `label`, the event.
  - In a `code` review, a node or an edge may list its evidence: `proofs` (ids from `proofs[]`)
    and `tests` (`path` and `name` of a test declared under a symbol's `tests`).
  `lr` refuses a field of one kind on a diagram of another kind.
- `symbols[]` (`code` review only): `path`, `name` and `line` are required, with line numbers of
  the branch head. `endLine` defaults to `line`. The same goes for `tests[]`. Declare every test
  the branch touches or breaks, with a range covering all its code: an undeclared test sends its file to "Outside
  components".
- Ids are unique within each list, with no space or "/".

## Cutting components

A human reads a large branch through its components, at three zoom levels: the Summary shows one
card per component (its name, file count, `summary` and the titles of its decisions and risks); a
click expands it in place with its `changes`, its points with their actions and its files; "diff →"
opens a file in the Code tab. Write each level for that reader:

- A few main components (3 to 6), each a part a human can name: a feature, a screen, a CLI command,
  a storage change. Not one per folder, and not one per file.
- Mark tests, docs, skills and fixtures `"supporting": true`: they come after the main components,
  under "Supporting".
- `summary`: one sentence on what the component does for the user or the system, in words.
- `changes`: the main changes, one per bullet, 2 to 5 of them. Not the list of files.
- Key files: give a `note` only to the files a reviewer should open first, the ones where the change
  happens (a few per component). Every other file stays a plain pattern: it is folded under
  "follow-on edits" (imports, renames, small call-site changes).
- Cite the component in an attention point's `refs` (its id, or one of its files, or `path:line`
  for one line): the point is then shown in that component, with its actions, and at that line of
  the diff. A point that cites no component stays in the Summary's own cards.

## Choosing diagrams

A diagram shows a human how the branch works now, faster than the components' text. The
Architecture tab draws each one by its kind, with its diff status, and in a `code` review it marks
with a "!" every part the branch adds or changes that no proof or test covers. Draw the diagrams
that explain this branch, not one of each kind:

- `data`: things and their relations, for a new or changed model, schema, file format or set of
  types. A node is a thing (with its main fields in `note`), an edge a relation, its `label` naming
  it ("belongs to", "has many").
- `flow`: what happens, in what order, for a request, a command, a pipeline, a background job, a
  UI interaction. A node is a step; mark the decisions, the systems outside the branch (`external`:
  a database, an API, git) and the steps where a person acts (`human`). Give each `branch` its
  condition and draw retries and loops as `back` edges. This is the diagram that shows the error
  paths: draw them.
- `states`: the states something goes through and the events that move it, for a lifecycle (a
  review open or closed, a thread fixed or reopened, a job queued, running, failed). Mark the
  `initial` and `final` states and label every transition with its event.

Keep each diagram to what a human can read at once: about 4 to 12 nodes. Keep the unchanged nodes
that give context (where the flow starts, the thing a new relation points to), and leave out the
rest. Two small diagrams read better than one large one. A diagram of the files or the modules is
not useful: the components already show it.

In a `code` review, give each node and edge you add or change its evidence: the `tests` that cover
it (declared under their symbol) and the `proofs` that show it. A part nothing can show stays
unproven, and that is fine: the "!" tells reviewers where to look. Reviewers check your diagrams
against the code and comment on a node (`@node:<diagram>/<node>`) or on the whole diagram
(`@diagram:<id>`) when the drawing and the code disagree.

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

## Proofs and project checks

The Summary's Verification block shows your proofs first, then your project checks on one line
(`✓ typecheck  ✓ build  ✓ 604 tests`), their output folded. Evidence convinces a human faster than
prose:

- A UI change: the before/after of each screen (`media`), each referred to by a `media` proof whose
  title says what to see.
- A bug fix: a test that fails on the base and passes on the branch. Run it on both (`git stash` is
  not needed: check out the base in a worktree, copy the test in), and paste the relevant lines of
  each output.
- A behaviour hard to test: a command run end to end, with the lines of its output that show it works.

Run the project checks (typecheck, build, the test suite) on the commit you publish, and report each
one honestly: a failing check is `"result": "fail"` with its output, never left out.

Reviewers reproduce each proof and say so in their round; the block shows "reproduced by <name>", or
"not reproduced" when nobody did. A thread on a proof (`@proof:<id>`) marks it "challenged" until it
is resolved: answer it like any other thread. Changing a proof's `title` asks the reviewers to
reproduce it again.
