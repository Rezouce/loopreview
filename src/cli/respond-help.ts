export const RESPOND_HELP = `The owner's answers to remarks: what lr respond --file takes.

A remark stays on the branch's evaluation, with its state, as long as the branch lives. Answer any
open remark when you choose: lr never waits for every remark to be answered, and the next pass of
its reviewer judges the answer, or checks whether an unanswered remark still holds.

[
  { "remark": 3, "status": "fixed",
    "text": "Fixed in 1a2b3c4: the parser escapes quotes; a test covers O'Brien.",
    "locations": [{ "path": "src/parse.ts", "line_start": 40, "line_end": 52, "note": "The quotes are escaped here." }] },
  { "remark": [5, 7], "status": "fixed",
    "text": "Both report the same missing check, fixed in 5d6e7f8; a test covers it.",
    "locations": [{ "path": "src/cache.ts", "line_start": 18, "line_end": 22, "note": "The new check." }] },
  { "remark": 4, "status": "disputed",
    "text": "The cache is per request, so it cannot go stale.",
    "locations": [{ "path": "src/cache.ts", "line_start": 12, "line_end": 12, "note": "Created per request." }] }
]

  remark      required: the remark's number (lr show and the page give it), or a list of the
              numbers that report one problem: the answer goes to each.
  status      required: fixed (the problem is gone, as proposed or another way: say why not the
              proposed fix) | disputed (the remark is wrong, or, for a minor remark,
              the code is acceptable as is: give the reason and the evidence). There is no later:
              a promise to fix it in another change is no dispute.
  text        required: for a fix, the commit and how you verified it, and for a fix made another
              way, why not the proposed fix; for a dispute, the reason.
  locations   lines of the branch's head, each { path, line_start, line_end, note }: required for
              a fix of a code remark (where the fix is), optional for a dispute (the code that
              backs it) and for a verify remark. lr reads their code at the head.

What each answer does to a remark:
  fixed       → fixed, to verify. Its reviewer then confirms it (fixed and verified, closed) or
                refuses it (fix refused: answer it again).
  disputed    → disputed, to judge. Its reviewer then agrees (dispute accepted, closed) or not
                (dispute refused): the user settles it with lr settle. Refused by the user, the
                remark must be fixed; it cannot be disputed again.

lr refuses the whole file when one answer names a remark that does not exist or is closed, a fix
of a code remark gives no location, or a dispute is given where the user settles or refused it.
`;
