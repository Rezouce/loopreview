# For you tells a human what is theirs to do

On real reviews approved and marked "ready for PR", the Summary told the human "For you: 4 attention points
not verified, 8 files not viewed". It read as a contradiction: is the review ready or not? The count was of
risks no agent reviewer had answered, which the human cannot answer (answers are for agent reviewers,
ADR 0022), and on every review made before answers were required nobody ever could. The callout mixed what
the human must do with the state of the agents' work.

"For you" now depends on who reads it:

- **A human** (a viewer who is neither the owner nor an agent) gets only what they can act on: a human
  decision the agents stopped on, decisions to make (ADR 0023), threads waiting for them, drafts not sent
  (files not viewed were an item too, until ADR 0031 made "viewed" a discreet mark). When nothing else is left, their verdict: "approve or request changes", until they sent
  an approve or changes round since the publication on screen (none on an architecture publication). The
  human's verdict wins (ADR 0005), so it is theirs to give even on a review the reviewers made ready. On
  such a review the callout leads with "Nothing blocks the PR:", followed by what is left ("1 decision to
  make, then approve or request changes"), so that nothing it lists reads as a reason the review is not
  ready. Once they approved, "Nothing left for you: the review is ready for PR".
- **An agent reviewer** keeps the risks it has not verified among its items, with decisions, files and
  threads, since answering them is its job.
- **The owner** keeps the threads waiting for its answer.

The state of the risks leaves "For you" for one line at the top of the attention points, for every viewer:
"Risks: 2 verified by reviewers, 1 not verified, 1 out of scope, 1 with no answer yet", each risk counted
once by the reviewers' answers summed up as its pill shows them. Decisions are not in it: they have their
own section and are the human's to make.

A risk nobody answered is said to be "no answer (sent before answers were required)" in that line, and its
pill said "not asked" (the tooltip named the reviewers), when a reviewer judged it without an lr that asked
for answers. Since ADR 0028 the cards carry no "no answer" or "not asked" pill: the line counts them, and
the point's fold names the reviewers. The view gives each point `unasked`: the reviewers who sent an `approve` or `changes` round on
the last publication (the rounds that count for readiness, `onLastPublication`), whose manifest holds the
point (same key, ADR 0022), and who never answered it. That manifest is the latest version stored when the
publication was sent, the same rule `lr` uses to ask for answers. Since ADR 0022, `lr` refuses such a round
while a point of the reviewed manifest has no answer from that reviewer, so the round can only come from an
earlier lr: the detection needs no version number and no date. Only the last publication counts: once the
owner publishes again, `lr` waits on those reviewers and will ask them, so their missing answer is an
ordinary "no answer yet" until they send their next round. A point only judged by `comment` rounds is an
ordinary "no answer yet" too, and a reviewer who answers is no longer counted.

## Amendment: For you is an index of the decisions and risks, each answered at its home

On a large review the decisions and risks were buried, and a decision could only be answered with a free
comment. "For you" is now a block: the lead sentence above stays as it was, and under it every decision and
risk of the manifest is listed, decisions first, with its title, its kind badge (`decision`, or the risk's
level) and whether the viewer answered it. The line on the state of the risks moves into this block, and the
"To decide" and "Attention points" cards are gone.

Each point is answered in one place only, its **home**: the component it lives in (ADR 0031, `pointHome()` in
`web/components.ts`), or, when it cites no component, the For you block itself. An entry whose home is a
component is a link ("in Readiness and notifications →") that expands that component on the point: the human
judges it with the component's changes and files in view.

At its home a decision shows its options as choices, the owner's selected and marked "owner's choice", with
the reviewers who agree with it as small avatars, then "Other…", a free text. Picking another option, or
writing in "Other…", writes a draft thread on `@attention:<i>` whose body is "I choose: <the pick>"
(`src/core/choice.ts`), sent with the human's next round like any draft; picking again rewrites it, and going
back to the owner's choice deletes it. Once sent, the pick stays selected and is the one a new pick is measured
against; a pick made on a point that changed since (its thread is missing from the current manifest) is ignored. A
pick answers the decision, so it is no longer counted among the
decisions to make. Only a human picks: the owner made the choice, and agent reviewers answer through `lr`. A
risk has its Comment button and the link to the code it cites. Nothing has a "done" state or a counter: a
human who does not act agrees.

**Update:** the callout is gone, "Since your last visit" with it. Its items repeated what the header (human
decision needed, fixes to verify, the PR link) and the Decisions and risks list below already show, and a
human read it as noise. The block now opens directly on the decisions and risks; the risk-state line stays.
