# A round limit for each reviewer

The limit used to count the owner's publications: past `maxRounds` publications without a ready
review, the owner could not publish and the human had to decide. A reviewer who joined late shared
the count with the others, and a review with several reviewers hit the limit sooner than one with a
single reviewer.

The limit now counts each reviewer's own rounds. `maxRounds` (3 by default) is how many rounds every
reviewer can send. LoopReview applies it when it asks for reviews, and does not tell the reviewers
about it (neither in their context nor in their JSON):

- Only `changes` and `comment` rounds count. An approval does not, so a reviewer who approved
  always has a round left.
- A new publication still voids the approvals. Each publication asks for a review from the
  reviewers still reviewing that have rounds left, including those who approved: they are told
  which publication they approved and are asked to check the new one.
- A reviewer at the limit is not notified, and `lr` refuses its rounds ("no review is asked of you
  for now").
- The owner can always publish. When every reviewer still reviewing and not approving has used its
  rounds, the review needs a human decision.
- The limit never goes down after the review is created: the human can only raise it. A lower
  limit could leave a reviewer who approved with no round left to check the next publication.
- In the decision panel, the human raises the limit ("More rounds"). The panel lists the reviewers
  that have not approved, checked: the new rounds apply to those the human keeps, the others are
  removed from the review (stop reason `removed`, no longer counted). The panel warns, for each
  reviewer unchecked, which of its threads will stop blocking: a removed reviewer's threads stay
  visible ("author removed") but no longer block, since nobody else can resolve them. The owner is
  notified, the reviewers kept that have not reviewed the latest publication are asked to review
  it, and the removed ones are told to stop.
- Relaunching the reviewers still starts over: the new reviewers have used no round.
- A human who requests changes gives every reviewer its rounds back: only the rounds sent after the
  human's last `changes` round count. The human sent the branch back for more work, which the
  reviewers must be able to check.
- Reviews created before this change keep their stored `maxRounds`, now read as rounds per reviewer.

A single limit for the review, rather than one per reviewer, keeps the synced data small; choosing
who goes on covers the case where only some reviewers deserve more rounds.
