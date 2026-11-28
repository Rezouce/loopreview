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

The Summary shows a "Checked by reviewers" card under the reading path: next to the attention points on a wide
screen, after the reading path on a narrow one, so it pushes neither down. One row per reviewer other than the
viewer, in the order they first sent a round, then those who joined and have sent nothing yet ("no round yet").
A row gives the latest round's verdict and revision, marked "older code" when that revision is earlier than the one
the Summary shows, then its checks. Its body, the reviewer's mission and their earlier rounds are folded behind
"more", which stays open while the page lives, like the other folds of the Summary (ADR 0024). Earlier rounds matter:
a reviewer's latest round often checks only the delta of the last publication, while the first one ran everything.
With no reviewer at all the card says so in one line.

When the latest round has no checks, the row also gives the earlier rounds on the current manifest, newest first, one
line each labelled with its revision and marked "changes" when it requested them (their checks with their results,
so that a failure never reads like a pass, or the lead of their body, clamped to two lines), at most three;
the rest stays under "more". A prose-only reviewer's follow-up ("the two fixes answer the threads") says nothing of
the verification its first round did, and the card would otherwise hide it. Rounds before the current manifest
reviewed a branch the owner has since described differently, so they stay folded.

Rounds sent before `checks` existed, and rounds that leave it out, show the lead of their body instead: its first
paragraph when it fits in 200 characters, or else its first sentences, cut by the same pure function as an older
summary (`cutSummary`, ADR 0024), clamped to three lines. On the 27 reviewer rounds of reviews #1 to #11, the lead
names what was read, run or opened in each.

An earlier `lr` reads a snapshot round with `checks` and ignores the field, as it reads the rest of the round; a
`checks` entry this machine cannot read (an unknown `how`) is dropped, never the round (ADR 0011).

## Amended by ADR 0031

A reviewer's round also takes `reproduced`, the owner's proofs it reproduced (or failed to), validated
like `checks`. The proofs and their reproductions are shown in the Summary's Verification block.
