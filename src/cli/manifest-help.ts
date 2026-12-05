import { HOW_MAX, REQUEST_MAX } from "../core/manifest.ts";

export const MANIFEST_HELP = `The manifest: what the owner of a branch provides besides the code.

Pass it with lr prepare --manifest manifest.json. The agents read it and score its items, and the
evaluation page shows it with their scores. It is a claim the agents check against the code, so
write what is true.

It says three things, for a user who has not seen the code and reads the page in a minute:

1. The request: what was asked, as it was asked (an issue, a ticket, the first prompt), kept
   short, with a link to where it was made. Not what the branch does.
2. The deviations: where the change does not do what the request asks, or does more, and why. An
   empty list says the change does what was asked. Acceptance judges whether each one holds.
3. The verifications: how to check that the change works. Each says what it shows, how to run it
   (a command, a test, steps in the app with a screenshot to take) and what one should see.
   Acceptance runs them and records what it saw, screenshots included: give no output yourself.
   They are the fewest that show the request is met, deviations included.

Each sentence says what this user sees or can do, in their words: no file names, ids, evaluation
numbers or internal names (put a command or a field in backticks), and no heading followed by a
list after a colon. lr prepare refuses what breaks these rules. The steps of a verification may
name files and commands. Paths are relative to the manifest file; the files are copied into the
evaluation. Items without an id get one (d1, v1…).

{
  "version": 1,
  "request": {
    "text": "Let readers discuss an article under it. Anyone signed in can comment; an empty or too long comment is refused.",
    "link": "https://tracker.example/ABC-12",
    "media": "mockup"
  },
  "deviations": [
    { "id": "order", "what": "Comments are listed oldest first, not newest first",
      "why": "Newest first breaks the reading order of a discussion; product agreed.",
      "agreed": "https://tracker.example/ABC-12#comment-4" }
  ],
  "verifications": [
    { "id": "page", "shows": "A signed-in reader comments under an article",
      "how": "npm run dev, then with Playwright: sign in as demo, open /articles/1, post two comments, screenshot the comments.",
      "expect": "The two comments under the text, oldest first" },
    { "id": "empty", "shows": "An empty or too long comment is refused",
      "how": "npx vitest run tests/comments.test.ts -t refuses",
      "expect": "Both tests pass; they fail on the base branch" }
  ],
  "media": [
    { "id": "mockup", "after": "shots/mockup.png" }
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
      "text": "The cache is per request, so it cannot go stale: see src/cache.ts:12." },
    { "finding": "coverage:request", "status": "other_fix",
      "text": "A test, not a screenshot, shows the empty comment refused: the page cannot show it." }
  ],
  "declined": ["C2"],
  "accepted": ["C3"]

  responses[]  one per point the previous round left open, no more: each of its findings (their
               ids are on its page and in lr show), each Acceptance item below 10 (by its item,
               such as coverage:request), each fix its reviewers judged not_fixed, each dispute
               they disagreed with, and each contestation the user refused. finding (required):
               an id, or a list of the ids that report one problem (it answers each); status:
               fixed (as proposed) | other_fix (the problem holds, the proposed fix does not:
               fixed another way) | disputed (the problem does not hold); text (required): the
               commit and how you verified it, why the proposed fix is wrong, or the reason and
               the evidence. A dispute the reviewers disagreed with is answered again: reply to
               their reason, or fix it. other_fix and disputed are contestations (C1, C2…):
               they close when the reviewers agree.
  declined[]   the contestations of the previous round (C1, C2… on its page) the user refused
               when asking for this round: their points must be fixed.
  accepted[]   the contestations the user accepted: closed, whatever the reviewers said. The
               others close when the reviewers agree, and go on to the next round otherwise.

Who judges what: the deviations and the verifications go to "Acceptance"; diagrams to
"Architecture" and "Best approach"; notes and files to every agent.

Fields:
  language        the language the user writes in (French, English…): the manifest's sentences
                  are written in it, and the reviewers write in it; English when left out
  request         text (required, the request as it was made, ${REQUEST_MAX} characters at most), link
                  (where it was made), media (the id of a picture that came with it, a mockup)
  deviations[]    required, empty when the change does what was asked: what (required, one
                  sentence), why (required), agreed (where the requester agreed: a link or
                  their words; a reason that rests on their agreement needs it, or the user is
                  asked to confirm the deviation), id
  verifications[] at least one, the fewest that show the request is met: shows (required, what
                  of the request it shows works, one sentence), how (required, the steps or
                  the command, ${HOW_MAX} characters at most), expect (required, what one
                  should see), id, files (what running it needs: a script, test data; given
                  to Acceptance, not shown as documents)
  media[]      id, title, caption, before and/or after: png, jpg, gif, webp, mp4, webm
  diagrams[]   title and nodes (required), id, description, kind: data | flow | states
                 nodes[]  id (required), label, note,
                          status: added | modified | removed | unchanged,
                          type (flow): step | decision | external | human,
                          initial, final (states): true | false
                 edges[]  from and to (required), label, status, type (flow): next | branch | back
  notes[]      text (required), id, title: anything else that helps to judge the work
  files[]      path (required), id, title, caption: any document (spec, log, PDF…)

The page is read at a glance: a deviation's what and a verification's shows hold 100 characters
at most; a why and an expect 160; titles 80, captions 300. Lists hold 30 items at most
(responses have no limit); files 50 MB at most.
`;
