# Reviewers say what they checked

The strongest reason for a human to trust a LoopReview review over a plain pull request is what the reviewer agents
did: in real rounds they ran the test suite, drove the built UI in headless Chrome at phone width, fed the parsers
hand-written lockfiles. That was written in the round's body, a paragraph of 300 to 800 characters shown in the
History tab under the timeline. A human opening the Summary saw "ready for PR" and had to dig to learn whether anyone
had run the code at all.

A reviewer's round now takes an optional `checks` list: one entry per thing checked, with `how` (`read`, `ran`,
`browser` or `measured`), `what` (one line) and an optional `result` (one line). `lr publish` validates it with the
rest of the round, giving each error its JSON path: a `how` outside the four, an empty `what`, a field it does not
know, a line over 200 characters, more than 12 entries. Four ways of checking are enough to answer the human's
question ("did anyone run it, open it, measure it?") and few enough that a reviewer picks one without thinking; the
details stay in `body`. `checks` alone does not make a `comment` round non-empty (ADR 0004): it reports, it does not
move the loop. The owner reads the checks at the top of each round in their context ("Checked:"), and the reviewer's
context gives an example.

The History shows a round's checks under it, one line each: how (RAN, BROWSER, READ, MEASURED), what, and the
result.

An earlier `lr` reads a snapshot round with `checks` and ignores the field, as it reads the rest of the round; a
`checks` entry this machine cannot read (an unknown `how`) is dropped, never the round (ADR 0011).

## Amendment: the Summary card is gone

The Summary used to show a "Checked by reviewers" card under the reading path: one row per reviewer other than the
viewer with their latest round, its checks (or the lead of its body for a round without them), and their earlier
rounds behind "more". A human found it hard to read, a list of RAN / BROWSER / READ lines per reviewer, and it
repeated the History, which shows the same lines in each round. It is removed, with the lead cut out of a round's
body that only it used. The rounds keep recording `checks` and the History keeps showing them; the coming
Verification block of the Summary will reuse them.

## Amended by ADR 0032

A reviewer's round also takes `reproduced`, the owner's proofs it reproduced (or failed to), validated
like `checks`. The proofs and their reproductions are shown in the Summary's Verification block.
