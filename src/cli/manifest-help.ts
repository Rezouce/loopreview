import { AGREED_MAX, CONTEXT_MAX, HOW_MAX, LINE_MAX, LIST_MAX, REQUEST_MAX, SENTENCE_MAX, SHORT_MAX, TITLE_MAX } from "../core/manifest.ts";

export const MANIFEST_HELP = `The manifest: what the owner of a branch provides besides the code.

Pass it with lr analyze --manifest manifest.json. The agents read it: verify checks its
criteria, invariants, assumptions, decisions and evidence ✓ or ✗ (the diagrams and the files
are context), the reviewers read it to judge the code, and the evaluation page shows it with
verify's checks. It is a claim the agents check against the code, so write what
is true.

It answers six questions, for a user who has not seen the code and reads the page in a minute:

1. Intent: why does the change exist? The request, as it was asked (an issue, a ticket, the
   first prompt), kept short, with a link to where it was made; not what the branch does. Then
   the problem it solves, and the context that helps to judge it but cannot be checked in the
   branch (real-use volumes, what happens elsewhere, what comes next). Every reviewer reads it.
2. Acceptance criteria: how will we know it is done? Each is one checkable thing the user sees or
   can do. Together they cover the intent: verify names a missing one.
3. Invariants: what must the change not break? Behaviour that must still hold after it. An empty
   list when nothing must keep working.
4. Assumptions: what does the change take for true about its users or the domain, that the
   branch cannot show? Who gets a message and what they already know, how they use the product,
   what a rule of the trade says. Write one whenever a criterion rests on it: "the email names
   the file" assumes that the people who get it know that file. Give its source when something
   backs it (a link, data, someone's words). Verify looks for what backs each one in the branch
   and the intent: one that nothing backs goes to the user to confirm, so a wrong one does not
   steer the whole review. Not the context (what helps to judge, with nothing to confirm) and not
   a criterion (what the change does). An empty list when the change rests on none.
5. Decisions: which choices and trade-offs shaped it? A gap the request left, a technical choice,
   a trade-off, something kept as is, each with why. A decision that departs from the intent
   (the request asked for something else) says so with departs: true; a reason that rests on the
   requester's agreement then needs it in agreed, or the user is asked to confirm it. An empty
   list when the change does what was asked, as asked.
6. Evidence: what proves that it works? Each item names the criteria and invariants it proves,
   how to run it (a command, a test, steps in the app) and what one should see. Every criterion
   and every invariant needs evidence; for an invariant, a test that already exists will do.
   Every criterion also needs a human proof: evidence whose shows says what a reader will see on
   the page, without running anything, that shows the criterion working. Pick the form that makes
   it plain: screenshots for how a screen looks, a video for an interaction or a sequence of
   steps, the command's output for a command, a measure for a speed or a size, the file itself
   for a generated document. A passing test proves to a machine, not to a reader: it is no human
   proof. Verify runs each item and makes what shows says, then checks that each criterion is
   shown (✓) or not (✗): give no output yourself.

Each sentence says what this user sees or can do, in their words: no file names, ids, evaluation
numbers or internal names (put a command or a field in backticks), and no heading followed by a
list after a colon. lr analyze refuses what breaks these rules. The steps of an evidence item may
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
  "assumptions": [
    { "id": "signed-in", "what": "Readers who want to comment already have an account",
      "source": "Most readers who write to support are signed in: https://stats.example/support" }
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
      "how": "npm run dev, then with Playwright: sign in as demo, open /articles/1, post two comments.",
      "expect": "The two comments under the text, oldest first",
      "shows": "Screenshots of the comments under the article, desktop and mobile" },
    { "id": "rules", "proves": ["refuse"],
      "how": "npm run dev, then with Playwright: post an empty comment, then one of 2,001 characters.",
      "expect": "Both are refused with a message, and neither is listed",
      "shows": "A video of both attempts and their error messages" },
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

The owner's answers to the remarks are not part of the manifest: lr respond records them (lr
help respond). A new lr analyze replaces the analysis and keeps the remarks and responses.

Who checks what: verify checks the acceptance criteria and whether they cover the intent, each
criterion's human proof, the invariants, the assumptions, the decisions and the evidence. An
assumption nothing backs, like a departure whose agreement is not shown, is for the user to confirm. An undeclared departure
is a ✗ on the coverage. The diagrams and the files are context: every agent reads them, none checks them.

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
  assumptions[]   required, empty when the change rests on none: what (required, one sentence:
                  what the change takes for true about its users or the domain), source (what
                  backs it: a link, data, someone's words, ${AGREED_MAX} characters at most), id
  decisions[]     required, empty when the change does what was asked, as asked: what (required,
                  one sentence), why (required), departs (true when it departs from the intent),
                  agreed (where the requester agreed: a link or their words; a departure whose
                  reason rests on their agreement needs it, or the user is asked to confirm it), id
  evidence[]      the fewest that prove every criterion and invariant: proves (required, the ids
                  of the criteria and invariants it proves), how (required, the steps or the
                  command, ${HOW_MAX} characters at most), expect (required, what one should
                  see), shows (the human proof verify makes: what a reader sees on the page
                  without running anything; every criterion needs evidence with one), id, files
                  (what running it needs: a script, test data; given to Verify, not shown as
                  documents)
  media[]      id, title, caption, before and/or after: png, jpg, gif, webp, mp4, webm
  diagrams[]   title and nodes (required), id, description, kind: data | flow | states
                 nodes[]  id (required), label, note,
                          status: added | modified | removed | unchanged,
                          type (flow): step | decision | external | human,
                          initial, final (states): true | false
                 edges[]  from and to (required), label, status, type (flow): next | branch | back
  files[]      path (required), id, title, caption: any document (spec, log, PDF…)

The page is read at a glance: a criterion's, an invariant's, an assumption's and a decision's
what hold ${SENTENCE_MAX} characters at most; a decision's why, an invariant's why and an expect ${LINE_MAX}; the intent's why ${SHORT_MAX};
titles ${TITLE_MAX}, captions ${SHORT_MAX}. Lists hold ${LIST_MAX} items at most; files 50 MB at most.
`;
