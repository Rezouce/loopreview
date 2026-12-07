import { CONTEXT_MAX, HOW_MAX, LINE_MAX, LIST_MAX, REQUEST_MAX, SENTENCE_MAX, SHORT_MAX, TITLE_MAX } from "../core/manifest.ts";

export const MANIFEST_HELP = `The manifest: what the owner of a branch provides besides the code.

Pass it with lr prepare --manifest manifest.json. The agents read it and score its items, and the
evaluation page shows it with their scores. It is a claim the agents check against the code, so
write what is true.

It answers five questions, for a user who has not seen the code and reads the page in a minute:

1. Intent: why does the change exist? The request, as it was asked (an issue, a ticket, the
   first prompt), kept short, with a link to where it was made; not what the branch does. Then
   the problem it solves, and the context that helps to judge it but cannot be checked in the
   branch (real-use volumes, what happens elsewhere, what comes next). Every reviewer reads it.
2. Acceptance criteria: how will we know it is done? Each is one checkable thing the user sees or
   can do. Together they cover the intent: Acceptance names a missing one.
3. Invariants: what must the change not break? Behaviour that must still hold after it. An empty
   list when nothing must keep working.
4. Decisions: which choices and trade-offs shaped it? A gap the request left, a technical choice,
   a trade-off, something kept as is, each with why. A decision that departs from the intent
   (the request asked for something else) says so with departs: true; a reason that rests on the
   requester's agreement then needs it in agreed, or the user is asked to confirm it. An empty
   list when the change does what was asked, as asked.
5. Evidence: what proves that it works? Each item names the criteria and invariants it proves,
   how to run it (a command, a test, steps in the app with a screenshot to take) and what one
   should see. Every criterion and every invariant needs evidence; for an invariant, a test that
   already exists will do. Acceptance runs each item and records what it saw, screenshots
   included: give no output yourself.

Each sentence says what this user sees or can do, in their words: no file names, ids, evaluation
numbers or internal names (put a command or a field in backticks), and no heading followed by a
list after a colon. lr prepare refuses what breaks these rules. The steps of an evidence item may
name files and commands. Paths are relative to the manifest file; the files are copied into the
evaluation. Every criterion and invariant has an id, which evidence names in proves; other
items without one get one (d1, e1…).

{
  "version": 1,
  "intent": {
    "request": "Let readers discuss an article under it. Anyone signed in can comment; an empty or too long comment is refused.",
    "link": "https://tracker.example/ABC-12",
    "media": "mockup",
    "why": "Readers write to support to discuss articles, and nobody else sees what they say.",
    "context": "The busiest article gets about 300 comments a week."
  },
  "acceptance_criteria": [
    { "id": "post", "what": "A signed-in reader posts a comment under an article" },
    { "id": "refuse", "what": "An empty comment or one of more than 2,000 characters is refused" }
  ],
  "invariants": [
    { "id": "anonymous", "what": "A reader who is not signed in still sees the article",
      "why": "Most readers never sign in." }
  ],
  "decisions": [
    { "id": "order", "what": "Comments are listed oldest first, not newest first", "departs": true,
      "why": "Newest first breaks the reading order of a discussion; product agreed.",
      "agreed": "https://tracker.example/ABC-12#comment-4" },
    { "id": "limit", "what": "Too long means more than 2,000 characters",
      "why": "It is the limit of the database column." },
    { "id": "server", "what": "Only the server checks a comment, so an error shows after sending",
      "why": "Enough for a first version; the form can check it later." }
  ],
  "evidence": [
    { "id": "page", "proves": ["post"],
      "how": "npm run dev, then with Playwright: sign in as demo, open /articles/1, post two comments, screenshot the comments.",
      "expect": "The two comments under the text, oldest first" },
    { "id": "rules", "proves": ["refuse"],
      "how": "npx vitest run tests/comments.test.ts -t refuses",
      "expect": "Both tests pass; they fail on the base branch" },
    { "id": "anon", "proves": ["anonymous"],
      "how": "npx vitest run tests/article.test.ts -t anonymous",
      "expect": "The test passes" }
  ],
  "media": [
    { "id": "mockup", "after": "shots/mockup.png" }
  ],
  "diagrams": [
    { "id": "send", "title": "Posting a comment", "kind": "flow",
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
  "files": [
    { "title": "Specification", "path": "docs/comments-spec.pdf", "caption": "Agreed with product on 3 May." }
  ]
}

From the second round of a branch on, the manifest answers the previous round (lr prepare
refuses it otherwise):

  "responses": [
    { "finding": "4.a2.3", "status": "fixed",
      "text": "Fixed in 1a2b3c4: the parser escapes quotes; tests/parse.test.ts covers O'Brien.",
      "locations": [{ "path": "src/parse.ts", "line_start": 40, "line_end": 52, "note": "The quotes are escaped here." }] },
    { "finding": ["4.a1.2", "4.a3.1"], "status": "fixed",
      "text": "Both report the same missing check, fixed in 5d6e7f8; tests/cache.test.ts covers it.",
      "locations": [{ "path": "src/cache.ts", "line_start": 18, "line_end": 22, "note": "The new check." }] },
    { "finding": "4.a1.1", "status": "disputed",
      "text": "The cache is per request, so it cannot go stale.",
      "locations": [{ "path": "src/cache.ts", "line_start": 12, "line_end": 12, "note": "Created per request." }] },
    { "finding": "coverage:intent", "status": "other_fix",
      "text": "A criterion now says that a reader edits their comment; a test proves it." }
  ],
  "declined": [2],
  "accepted": [3]

  responses[]  one per point the previous round left open, no more: each of its findings (their
               ids are on its page and in lr show), each Acceptance item below 10 (by its item,
               such as coverage:intent), each fix its reviewers judged not_fixed, each dispute
               they disagreed with, and each contestation the user refused. finding (required):
               an id, or a list of the ids that report one problem (it answers each); status:
               fixed (as proposed) | other_fix (the problem holds, the proposed fix does not:
               fixed another way) | disputed (the problem does not hold); text (required): the
               commit and how you verified it, why the proposed fix is wrong, or the reason and
               the evidence; locations: lines of the new head, each { path, line_start,
               line_end, note }, required for a fix of a finding (where the fix is), optional
               for a dispute (the code that backs it) and for an Acceptance item. lr reads their
               code at the head: the reviewers and the point's page show it beside the point's.
               A dispute the reviewers disagreed with is answered again: reply to their reason,
               or fix it. other_fix and disputed are contestations: they close when the
               reviewers agree.
  declined[]   the contestations of the previous round the user refused when asking for this
               round, by their point's number on its page (lr show lists them): their points
               must be fixed.
  accepted[]   the contestations the user accepted, by number: closed, whatever the reviewers
               said. The others close when the reviewers agree, and go on to the next round
               otherwise.

Who judges what: the acceptance criteria, the invariants, the decisions and the evidence go to
"Acceptance"; the decisions also to "Architecture" and "Best approach", and the diagrams to them
alone; files to every agent.

Fields:
  language        the language the user writes in (French, English…): the manifest's sentences
                  are written in it, and the reviewers write in it; English when left out
  intent          required: request (required, the request as it was made, ${REQUEST_MAX}
                  characters at most), why (required, the problem it solves, one or two
                  sentences), link (where it was made), media (the id of a picture that came
                  with it, a mockup), context (what helps to judge the change but cannot be
                  checked in the branch, ${CONTEXT_MAX} characters at most)
  acceptance_criteria[]  at least one: what (required, one checkable thing the user sees or can
                  do, one sentence), id
  invariants[]    required, empty when nothing must keep working: what (required, one sentence),
                  why, id
  decisions[]     required, empty when the change does what was asked, as asked: what (required,
                  one sentence), why (required), departs (true when it departs from the intent),
                  agreed (where the requester agreed: a link or their words; a departure whose
                  reason rests on their agreement needs it, or the user is asked to confirm it), id
  evidence[]      the fewest that prove every criterion and invariant: proves (required, the ids
                  of the criteria and invariants it proves), how (required, the steps or the
                  command, ${HOW_MAX} characters at most), expect (required, what one should
                  see), id, files (what running it needs: a script, test data; given to
                  Acceptance, not shown as documents)
  media[]      id, title, caption, before and/or after: png, jpg, gif, webp, mp4, webm
  diagrams[]   title and nodes (required), id, description, kind: data | flow | states
                 nodes[]  id (required), label, note,
                          status: added | modified | removed | unchanged,
                          type (flow): step | decision | external | human,
                          initial, final (states): true | false
                 edges[]  from and to (required), label, status, type (flow): next | branch | back
  files[]      path (required), id, title, caption: any document (spec, log, PDF…)

The page is read at a glance: a criterion's, an invariant's and a decision's what hold ${SENTENCE_MAX}
characters at most; a decision's why, an invariant's why and an expect ${LINE_MAX}; the intent's why ${SHORT_MAX};
titles ${TITLE_MAX}, captions ${SHORT_MAX}. Lists hold ${LIST_MAX} items at most (responses have no limit); files 50 MB at most.
`;
