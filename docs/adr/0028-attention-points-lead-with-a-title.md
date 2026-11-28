# Attention points lead with a title

On the Summary, each attention point was a card with its level, its number, pills ("no thread",
"no answer" or "not asked", a thread's state), a Comment button, then its whole text, its refs, the
reviewers' answers and its threads. Owners are agents, and in real reviews (kanbai #1, LoopReview #2
to #14) they wrote 3 to 6 lines of dense prose per point. With 4 or 5 points the column ran several
screens long, and the grey pills repeated on every card what the risk line above already said ("Risks:
4 with no answer (sent before answers were required)"). A human could not scan the list to see what
each point was about.

A point now leads with a title, in bold: its first sentence, cut by a pure function shared with the
CLI (ADR 0013), next to the summary cut of ADR 0024:

- The first sentence when it fits in 120 characters, without its final period.
- Otherwise that sentence without its parenthesized asides, when that fits.
- Otherwise its last clause that fits (cut at ":", ";", a dash, then a comma), or else its first words,
  followed by "…".
- Sentences end as in ADR 0024 (never inside a code span or parentheses, nor after a common
  abbreviation). No cut falls inside a code span either, and a link shows its text, not its URL.
- A first paragraph on several lines (an intro and its list) takes its title from its first line,
  list or heading mark left out, and is folded whole so that the list keeps its layout.

A whole first sentence leaves the rest of the text to the fold. Any shorter title folds the whole text,
so that nothing is read out of its sentence. The title is the toggle of the fold (a button, so the
keyboard reaches it, with `aria-expanded`, and `aria-controls` while the fold is in the page); under it go the rest of the text, the refs and the
reviewers' answers one by one. A point with nothing to fold shows its title as plain text. A fold the
viewer opens stays open while the page lives, like the other folds of the Summary, and the next visit
opens on the titles again. A jump to a thread on a point opens its fold, so the point is read with its
thread. The threads themselves stay in view under the point: they are the discussion, not details. A
decision's options and the owner's choice stay in view too: the question is short, the options are the
point.

The card's pills only say what the risk line does not: each thread on the point with its status, and the
reviewers' answer summed up (verified, not verified, out of scope, or for a decision the wording of ADR
0023). "No thread" is gone: no pill says it. "No answer" and "not asked" are gone from the cards too:
the risk line counts the risks nobody answered (ADR 0027), so a risk card with no answer pill is one of
those, and repeating it on each card is what made the list hard to scan. Who judged a point before
answers were asked is still said, in its fold ("Not asked: claude judged this point before reviewers had
to answer attention points"). A decision with no answer shows no pill either: decisions are the human's
to make, and the agents' silence on one does not change that.

The Comment button stays on the title line. On a phone it shows its icon alone (its accessible name
stays "Comment on point N"), so the title line never wraps for it.

The Code tab recalls decisions and risks next to the code with the same title and fold, its pills and
thread states on the line under the title, and a decision's choice in view.
