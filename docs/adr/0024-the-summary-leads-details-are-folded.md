# The summary leads, details are folded

The "What changes" card of the Summary tab is the first thing a human reads in a review (since ADR 0031, it is
the Subject block, at the top of the page). Owners are agents,
and in 7 real reviews they wrote the summary for agents: one paragraph of 800 to 1700 characters, with
function names, storage details, ADR numbers, file paths and commit hashes. What changes for the user was
there, but in the first sentence of a wall of text, and the human had to read it all to know what the branch
does.

The manifest now separates the two. `summary` says what changes for the user, and `details` (optional,
markdown) says how it is built. `lr publish` refuses a summary longer than 300 characters (2 or 3
sentences) or one holding a code span, a code block, a file path or a commit hash, with one error per
reason at the path `summary`, each saying to move how it is built into `details`. The rules check the form,
not the meaning, like the rest of the manifest: they catch the habits seen in real reviews and leave the
rest to reviewers. A path needs a slash and an extension and a hash needs a digit and a letter, so that
words like "Auto/Unified", "package-lock.json" or "1000px" pass. `details` needs a `summary`: it is the
second part of the card, never the whole.

The card shows the summary as its lead, the review description under "Context" (why the branch exists),
then `details` folded under "How it's built", closed when the page opens. A context longer than a summary
may be (300 characters) is clamped to two lines under the lead, with a "more" toggle to read it whole: in
real reviews it ran to 550 characters and, on a phone, took more room than the lead it supports. A fold the viewer opens stays open
while the page lives (renders and tab switches rebuild the card), and is not remembered beyond it: the next
visit opens on the lead again. The PR body puts `details` under a "How it's built" heading after the summary.

A manifest written before `details` existed is not refused when read (ADR 0011): the rules only hold for what
is published, and snapshots read stored summaries of any length. Its summary is cut for display instead, by
a pure function shared with the CLI (ADR 0013):

- A summary of 300 characters or less is shown whole.
- Otherwise the lead is its first paragraph when it fits, or else its first sentences, as many as fit. A first
  sentence too long on its own is shown without its parenthesized asides, and the whole paragraph is folded.
- A first paragraph that introduces a list ("On the review page:") leads with the intro and the bold labels of
  the items (or each item's first sentence), and the list is folded whole.
- Sentences end at ".", "!" or "?" followed by a space, never inside a code span or parentheses, nor after a
  common abbreviation.

On the summaries of reviews #2 to #9 of this project, this gives a lead of 80 to 300 characters that says what
changes for the user in each case. The rest is folded under the same "How it's built", even when part of it
describes the user's change in more detail.

An earlier `lr` rejects a manifest that uses `details`, like any manifest with a field it does not know: a
snapshot holding one cannot be read there until that machine updates. Republishing an older manifest with a
long summary is refused, with the reasons, until the owner moves the rest into `details`.
