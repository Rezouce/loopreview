# The summary leads, details are folded (details since retired)

The "What changes" card of the Summary tab is the first thing a human reads in a review (since ADR 0031, it is
the Subject block, at the top of the page). Owners are agents,
and in 7 real reviews they wrote the summary for agents: one paragraph of 800 to 1700 characters, with
function names, storage details, ADR numbers, file paths and commit hashes. What changes for the user was
there, but in the first sentence of a wall of text, and the human had to read it all to know what the branch
does.

The manifest now separates the two. `summary` says what changes for the user, and `details` (optional,
markdown) says how it is built. `lr publish` refuses a summary longer than 300 characters or 2
sentences, or one holding a code span, a code block, an `lr` command, a file path or a commit hash, with one error per
reason at the path `summary`, each saying to move how it is built into `details`. The rules check the form,
not the meaning, like the rest of the manifest: they catch the habits seen in real reviews and leave the
rest to reviewers. A path needs a slash and an extension and a hash needs a digit and a letter, so that
words like "Auto/Unified", "package-lock.json" or "1000px" pass. `details` needs a `summary`: it is the
second part of the card, never the whole.

The card shows the summary as its lead, the review description under "Context" (why the branch exists),
then `details` folded under "How it's built", closed when the page opens. A fold the viewer opens stays open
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

## Amendment: the Subject card, and 2 sentences

The title line and the "What changes" card were one too many things to read at the top: the branch's topic
did not stand out, and the card had three buttons. They are now one **Subject** card, first in the Summary:
the review title, one muted line (`head → base`, the owner, when the owner last published a revision or a
manifest; no revision or manifest version), the summary, and the description folded under "Why?", closed by
default and kept open while the page lives like the other folds. The time is not the review's last write,
which moves when the viewer marks a file viewed. A review with no summary shows its description openly, as
there is nothing else to read. The card has one Comment button, on the summary, or on the whole review when
there is no summary; a human asks the owner for edits in a comment, and the History tab keeps the Edit
button.

The summary is now at most 2 sentences. A sentence ends at ".", "!" or "?" followed by a space, counted as
for the cut above, so dots in numbers, file names and common abbreviations ("e.g.") do not count. Each
paragraph, list item and line counts as at least one sentence, so that a list does not slip past the limit;
a line that is indented, or does not start with a capital, continues the one before, as a sentence wrapped
by hand. A nested list item counts at any depth. An `lr`
command ("lr publish") is refused like code: it is how the owner works, not what the user sees. As before,
the rules hold for publishing only, and stored summaries of 3 sentences are read as they are (ADR 0011).

## Amendment: details are retired

Nobody opened "How it's built": the name did not tell a human what it was for, and it was folded. How the
pieces fit together now belongs to the components, each saying what it does and what changed in it (its
`summary`, its `changes` and the `note` of its key files). The Subject card shows the summary's lead and the
description under "Why?", nothing else.

`lr publish` refuses a manifest with `details`, and says to put that content in the components' `changes`
instead. The summary errors no longer say to move how it is built into `details`: they point at the
components' `changes`, and a commit hash at the review's description or the publication's message, where a
commit inherited from another branch belongs. A stored manifest that has `details` still loads (ADR 0011),
but its `details` is shown nowhere: not on the Summary, not in the PR body. An older summary longer than the
limit is still cut as above, and only its lead is shown: the rest is not folded any more.
