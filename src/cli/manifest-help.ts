export const MANIFEST_HELP = `The manifest: what the owner of a branch provides besides the code.

Pass it with lr prepare --manifest manifest.json. The
agents read it and score its items, and the evaluation page shows it with their scores. It is a
claim the agents check against the code, so write what is true, and give the evidence.

Write it for a user who has not seen the code and reads the page in a minute: the task, the
proofs that the change works, then what the change does. Each sentence says what this user sees
or can do, in their words: no file names, ids, evaluation numbers or internal names (put a
command or a field in backticks), and no heading followed by a list after a colon. lr prepare
refuses what breaks these rules, and the reviewer on "Does the job" scores low a sentence it
cannot match to the code.

The manifest is required, with at least one proof: what shows at a glance that the change works.
Pick what a reader trusts in a few seconds: a before/after screenshot of the screen that changed,
cropped to what it proves; a test red on the base and green on the branch; or a command and its
output. A proof says what works (claim), what to look at in it (look), and which changes it
proves (proves). Everything else is optional. Paths are relative to the manifest file; the files
are copied into the evaluation. Items without an id get one (c1, p1…).

{
  "version": 1,
  "task": {
    "goal": "Readers can discuss an article under it.",
    "points": ["Anyone signed in can comment", "Comments are listed oldest first", "An empty or too long comment is refused"],
    "media": "mockup"
  },
  "ticket": "https://tracker.example/ABC-12",
  "changes": [
    { "id": "comment", "kind": "added", "now": "A signed-in reader can comment under an article",
      "before": "Articles had no comments",
      "files": ["src/comments.ts", "src/article.tsx"] },
    { "id": "order", "kind": "added", "now": "Comments are listed oldest first",
      "why": "Newest first breaks the reading order of a discussion.",
      "options": ["Oldest first", "Newest first"], "choice": "Oldest first",
      "files": ["src/comments.ts"] },
    { "id": "legacy", "kind": "removed", "now": "Exports no longer carry the old article number",
      "files": ["db/migrate/012.sql"],
      "risk": { "level": "breaking", "text": "A script reading the old number gets nothing; none is known since version 3." } }
  ],
  "proofs": [
    { "id": "page", "kind": "media", "claim": "Comments appear under the article, oldest first",
      "look": "The three comments under the text, in the order they were posted", "media": "article",
      "proves": ["comment", "order"] },
    { "id": "empty", "kind": "test", "claim": "An empty comment is refused",
      "test": { "path": "tests/comments.test.ts", "name": "rejects an empty comment" },
      "base": { "result": "fail", "output": "Expected 400, received 201" },
      "head": { "result": "pass", "output": "1 passed" }, "proves": ["comment"] },
    { "id": "api", "kind": "command", "claim": "A comment posted through the API is stored",
      "look": "The id the server gives back",
      "command": "curl -s -X POST localhost:3000/articles/1/comments -d text=hi",
      "output": "{\\"id\\": 12, \\"text\\": \\"hi\\"}", "proves": ["comment"] }
  ],
  "checks": [
    { "name": "tests", "command": "npm test", "result": "pass", "summary": "604 tests", "output": "Tests 604 passed" }
  ],
  "media": [
    { "id": "mockup", "after": "shots/mockup.png" },
    { "id": "article", "before": "shots/before.png", "after": "shots/after.png" }
  ],
  "diagrams": [
    { "id": "post", "title": "Posting a comment", "kind": "flow",
      "nodes": [
        { "id": "send", "label": "Reader sends", "type": "human" },
        { "id": "check", "label": "Text valid?", "type": "decision", "status": "added" },
        { "id": "save", "label": "Save", "status": "added" }
      ],
      "edges": [
        { "from": "send", "to": "check" },
        { "from": "check", "to": "save", "type": "branch", "label": "if valid", "status": "added" },
        { "from": "check", "to": "send", "type": "back", "label": "error shown", "status": "added" }
      ] }
  ],
  "notes": [
    { "title": "Load measured", "text": "The article page takes 40 ms more with 500 comments." }
  ],
  "files": [
    { "title": "Specification", "path": "docs/comments-spec.pdf", "caption": "Agreed with product on 3 May." }
  ]
}

From the second round of a branch on, the manifest answers the previous round (lr prepare
refuses it otherwise):

  "responses": [
    { "finding": "4.a2.3", "status": "fixed",
      "text": "Fixed in 1a2b3c4: the parser escapes quotes; tests/parse.test.ts covers O'Brien." },
    { "finding": ["4.a1.2", "4.a3.1"], "status": "fixed",
      "text": "Both report the same missing check, fixed in 5d6e7f8; tests/cache.test.ts covers it." },
    { "finding": "4.a1.1", "status": "disputed",
      "text": "The cache is per request, so it cannot go stale: see src/cache.ts:12." }
  ],
  "declined": ["C2"]

  responses[]  one per point the previous round left open, no more: each of its findings (their
               ids are on its page and in lr show), each fix its reviewers judged not_fixed, and
               each contestation the user refused. finding (required): an id, or a list of the
               ids that report one problem (it answers each); status: fixed | disputed;
               text (required): fixed, the commit and how you verified it; disputed, the reason
               and the evidence.
  declined[]   the contestations of the previous round (C1, C2… on its page) the user refused
               when asking for this round; their points must be fixed. The others are accepted,
               and closed for good.

Who judges what: the task's points, the proofs and the changes go to "Does the job", the checks
to it, "No regressions" and "Tested", changes and diagrams to "Best approach" and "Code quality", the
changes' risks to "No new bugs", "No regressions" and "Security"; notes and files to every agent.

Fields:
  task         goal (required, one sentence), points (5 at most, a few words each), media (the
               id of a picture that says it better, a mockup)
  ticket       a link or a reference
  changes[]    what the change does, one per behaviour the user can see: now (required, what the
               user sees now, one sentence), id, before (what they saw before), kind: added |
               changed | removed, files (paths in the repository), why, options and choice (one
               of the options) when there was a choice, risk { level: risk | unsure | breaking,
               text } when it can go wrong
  proofs[]     at least one: claim (required, what works, one sentence), id, look (what to look
               at in it; required for media), proves (the ids of the changes it shows working),
               kind:
                 test     test { path, name }, base and head { result: pass | fail, output }
                 command  command (required), output
                 media    media: the id of a media item
  checks[]     name (required, unique), result: pass | fail, command, summary, output
  media[]      id, title, caption, before and/or after: png, jpg, gif, webp, mp4, webm
  diagrams[]   title and nodes (required), id, description, kind: data | flow | states
                 nodes[]  id (required), label, note,
                          status: added | modified | removed | unchanged,
                          type (flow): step | decision | external | human,
                          initial, final (states): true | false
                 edges[]  from and to (required), label, status, type (flow): next | branch | back
  notes[]      text (required), id, title: anything else that helps to judge the work
  files[]      path (required), id, title, caption: any document (spec, log, PDF…)

The page is read at a glance: a change's now and a proof's claim hold 100 characters at most;
the goal, a before, a why, a risk and a look 160; a task point 120; other titles 80, captions 300.
Outputs are excerpts of 4000 characters at most; lists hold 30 items at most (responses have no
limit); files 50 MB at most.
`;
