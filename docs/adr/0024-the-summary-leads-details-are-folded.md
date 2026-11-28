# The summary leads, the components say how it is built

The "What changes" card of the Summary tab is the first thing a human reads in a review (since ADR 0031, it is
the Subject block, at the top of the page). Owners are agents,
and in 7 real reviews they wrote the summary for agents: one paragraph of 800 to 1700 characters, with
function names, storage details, ADR numbers, file paths and commit hashes. What changes for the user was
there, but in the first sentence of a wall of text, and the human had to read it all to know what the branch
does.

The manifest separates the two. `summary` says what changes for the user, and the components say how it is
built. `lr publish` refuses a summary longer than 300 characters (2 or 3 sentences) or one holding a code
span, a code block, a file path or a commit hash, with one error per reason at the path `summary`, each saying
to put how it is built in the components' descriptions (a commit inherited from another branch goes in the
review's description or the publication's message). The rules check the form, not the meaning, like the rest
of the manifest: they catch the habits seen in real reviews and leave the rest to reviewers. A path needs
a slash and an extension and a hash needs a digit and a letter, so that words like "Auto/Unified",
"package-lock.json" or "1000px" pass.

The card shows the summary as its lead and the review description under "Context" (why the branch exists). A
context longer than a summary may be (300 characters) is clamped to two lines under the lead, with a "more"
toggle to read it whole: in real reviews it ran to 550 characters and, on a phone, took more room than the lead
it supports. A fold the viewer opens stays open while the page lives (renders and tab switches rebuild the
card), and is not remembered beyond it: the next visit opens on the lead again.

## Details are retired

The manifest first had a `details` field (optional, markdown) for how it is built, folded under "How it's
built" below the context and put under the same heading in the PR body. Nobody opened it: the name did not
tell a human what it was for, and it was folded. How the pieces fit together now belongs to the components,
each saying what it does and what changed in it.

`lr publish` refuses a manifest with `details`, and says to put that content in the components' descriptions
instead. A stored manifest that has it still loads (ADR 0011), but its `details` is shown nowhere: not on the
Summary, not in the PR body.

## Older summaries

A manifest written before these rules is not refused when read (ADR 0011): the rules only hold for what is
published, and snapshots read stored summaries of any length. Its summary is cut for display instead, by a pure
function shared with the CLI (ADR 0013), and only the lead is shown:

- A summary of 300 characters or less is shown whole.
- Otherwise the lead is its first paragraph when it fits, or else its first sentences, as many as fit. A first
  sentence too long on its own is shown without its parenthesized asides.
- A first paragraph that introduces a list ("On the review page:") leads with the intro and the bold labels of
  the items (or each item's first sentence).
- Sentences end at ".", "!" or "?" followed by a space, never inside a code span or parentheses, nor after a
  common abbreviation.

On the summaries of reviews #2 to #9 of this project, this gives a lead of 80 to 300 characters that says what
changes for the user in each case. The rest is not shown on the Summary: the components and the code carry it.

Republishing an older manifest with a long summary or with `details` is refused, with the reasons, until the
owner shortens the summary and moves how it is built into the components.
