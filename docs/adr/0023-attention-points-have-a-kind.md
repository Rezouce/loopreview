# Attention points have a kind

In real reviews, owners used attention points for three different things under the same three
levels: choices a human should make ("the 1000px threshold is a judgement call"), technical risks to
check ("composer.lock updates 59 packages") and facts about the review itself ("other agents edit
web/review.ts at the same time"). The human saw them all alike, so the decisions, the most valuable
items for them, read like technical doubts, and the process facts took a place among the points to
check.

An attention point now has a `kind`: `decision`, `risk` or `note`. A missing kind is a risk, so every
manifest written before stays valid and means what it meant. A risk keeps its required `level`. A
decision may carry `options` (two or more short strings) and the owner's `choice`, which must be one
of them; its `level` is optional, and leaving out `choice` says the owner has no preference. A note
has no level, options or choice. `lr` checks all of it with the rest of the manifest and gives each
error its JSON path.

What each kind asks:

- **Risk**: as before (ADR 0022). Every agent reviewer answers it before approve or changes.
- **Decision**: agent reviewers answer it too, with the same answers: `verified` says they checked that
  the owner's choice holds, and the note gives their view of the options. The decision itself stays the
  human's: the Summary shows decisions first, under "To decide", with the options and the owner's choice
  marked, and the "For you" callout counts a decision until the viewer comments on it or sends a round
  since the decision took its current form: the first manifest version of the latest run of versions that
  all hold it unchanged (`since` in the view). A new manifest that only changes other points does not ask
  the human again. The agents' answers do not settle it for the human, and the UI words
  them as opinions so that they do not read as settled: "agrees with the choice" (`verified`), "doubts
  the choice" (`not-verified`), "no opinion" (`out-of-scope`). The stored values do not change.
- **Note**: it takes no answer. `lr` refuses an answer to a note, never lists it among the points to
  answer, and the context shows notes in their own "Owner's notes" section. The Summary folds them in a
  small section with no "no answer" pill and leaves them out of "For you"; the Code tab does not recall
  them next to the code; the PR body leaves them out, since they describe the local review, not the
  change.

A point's identity (ADR 0022) gains the kind and, for a decision, the choice: re-kinding a point or
changing the owner's choice asks every reviewer again, because the claim they checked changed. Editing a
decision's options does not. A risk keeps exactly the key it had before kinds existed, so its answers
carry over. A round stores `kind: "decision"` and the choice with an answer to a decision, and nothing
new with an answer to a risk. A snapshot answer of a kind this machine cannot read is dropped, as
before.

An earlier `lr` rejects a manifest that uses `kind`, like any manifest with a field it does not know:
a snapshot holding one cannot be read there until that machine updates.
