export const MANIFEST_HELP = `The manifest: what the owner of a branch provides besides the code.

Pass it with lr prepare --manifest manifest.json. The
agents read it and score its items, and the evaluation page shows it with their scores. It is a
claim the agents check against the code, so write what is true, and give the evidence.

The manifest is required, with at least one proof: what shows at a glance that the change works,
at the top of the evaluation. Pick what a reader trusts in a few seconds: a before/after
screenshot of the screen that changed, a test red on the base and green on the branch, or a
command and its output. The agent on "Does the job" checks the proofs, and replays them when it
can. Then say what the change does in changes: with the proofs, it is what the user reads
first. Everything else is optional. Paths are relative to the manifest file; the files are copied into the evaluation. Items without an
id get one (d1, r1, p1…). Text fields accept several lines.

{
  "version": 1,
  "task": "What the change must do: the feature, the bug it fixes, the acceptance criteria.",
  "ticket": "https://tracker.example/ABC-12",
  "changes": [
    { "kind": "added", "title": "Readers can comment under an article",
      "text": "The form posts the comment; the list shows the newest last.",
      "files": ["src/comments.ts", "src/article.tsx"] },
    { "kind": "removed", "title": "The legacy_id column is gone", "files": ["db/migrate/012.sql"] }
  ],
  "decisions": [
    { "id": "order", "title": "Comments are shown oldest first",
      "text": "Newest first suits long threads, but breaks the reading order of a discussion.",
      "options": ["Oldest first", "Newest first"], "choice": "Oldest first" }
  ],
  "risks": [
    { "id": "drop", "level": "breaking", "title": "The migration drops legacy_id",
      "text": "Nothing reads it since v3; the export script did, and was removed." }
  ],
  "proofs": [
    { "id": "page", "kind": "media", "title": "Comments are listed under the article", "media": "article" },
    { "id": "empty", "kind": "test", "title": "An empty comment is refused with 400",
      "test": { "path": "tests/comments.test.ts", "name": "rejects an empty comment" },
      "base": { "result": "fail", "output": "Expected 400, received 201" },
      "head": { "result": "pass", "output": "1 passed" } },
    { "id": "api", "kind": "command", "title": "Posting through the API stores the comment",
      "command": "curl -s -X POST localhost:3000/articles/1/comments -d text=hi",
      "output": "{\\"id\\": 12, \\"text\\": \\"hi\\"}" },
    { "id": "api-error", "kind": "command", "title": "A too long comment is refused",
      "command": "curl -s -X POST localhost:3000/articles/1/comments --data-urlencode text@too-long.txt",
      "output": "{\\"error\\": \\"too long\\"}" }
  ],
  "checks": [
    { "name": "tests", "command": "npm test", "result": "pass", "summary": "604 tests", "output": "Tests 604 passed" }
  ],
  "media": [
    { "id": "article", "title": "Article page", "caption": "The list under the article.",
      "before": "shots/before.png", "after": "shots/after.png" }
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

Who judges what: the proofs go to "Does the job", the checks to it and "No regressions",
decisions and diagrams to "Best approach" and "Code quality", risks to "No new bugs",
"No regressions" and "Security"; notes and files to every agent.

Fields:
  task         text, what the change must do (fills the evaluation's intent)
  ticket       a link or a reference
  changes[]    what the change does, one per behaviour, shown first on the page: title (or
               text), text, kind: added | changed | removed, files (paths in the repository)
  decisions[]  text (required), id, title, options (list), choice (one of the options)
  risks[]      text (required), id, title, level: risk | unsure | breaking
  proofs[]     at least one: title (required), id, kind:
                 test     test { path, name }, base and head { result: pass | fail, output }
                 command  command (required), output
                 media    media: the id of a media item
  checks[]     name (required, unique), result: pass | fail, command, summary, output
  media[]      title (required), id, caption, before and/or after: png, jpg, gif, webp, mp4, webm
  diagrams[]   title and nodes (required), id, description, kind: data | flow | states
                 nodes[]  id (required), label, note,
                          status: added | modified | removed | unchanged,
                          type (flow): step | decision | external | human,
                          initial, final (states): true | false
                 edges[]  from and to (required), label, status, type (flow): next | branch | back
  notes[]      text (required), id, title: anything else that helps to judge the work
  files[]      path (required), id, title, caption: any document (spec, log, PDF…)

Outputs are excerpts of 4000 characters at most; lists hold 30 items at most (responses have no
limit); files 50 MB at most.
`;
