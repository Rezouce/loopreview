# When a review is ready for the PR

Readiness is decided on the owner's last publication only. The last human verdict wins (`approve`:
ready, `changes`: not ready), with one exception: a thread the owner marked fixed blocks readiness
until it is verified, whatever its kind and even after the human's approve. A fix nobody verified is
not ready: the thread's author resolves or reopens it, or the human does from the UI. When no agent will
do it (the author stopped, is unreachable, was relaunched or used its rounds, or the thread is the
human's own), the owner's next step names the thread and asks the human to verify it: as the whole step once
the human approved and only such fixes are left, otherwise before what the step asks. A removed reviewer's threads never block. Without a human verdict, the review needs at least one reviewer, every counted
reviewer approving, no blocking or disputed thread, and the user's approval. The agents being done is
not the end: an owner that read "ready" stopped expecting anything, and paused the contact that would
have brought the user's comments. When only the user's approval is missing (`awaitingUser`), the owner
sends the user the link and waits. A review is `autoApprove` only when the user said they will not
review: at creation (`"autoApprove": true`) or later (`lr auto-approve --key K`, `--undo` to revert).
Then the agents' approval is enough, the UI shows it, and the PR body says the user did not review it.
The user can still comment or request changes, and their verdict still wins. In every case the last publication must be the
code one, with no unpublished commit, and the branch must still contain the published head.

The human's "Approve" carries the uid of the publication on screen. If the owner published since (while
the confirmation was open, or since the page loaded), it is refused, because it would count for code
nobody reviewed. It is also refused on an architecture publication (ADR 0006), and while the human has
drafts, since they would go out with it. These checks run under the lock that records the round. The decision card is offered even when the review is
not ready, so the human can approve right away or relaunch reviewers that go round in circles.

Every human approve carries a "Create the PR once ready" choice, checked by default, stored on the
approval round (`createPrWhenReady: true`; missing reads as false, ADR 0011). Checked, lr creates the PR
itself as soon as a write makes the review ready (right away, or later when the last blockers are
cleared): it pushes the branch to origin, runs `gh pr create`, records the PR and shares the review, before
it notifies anyone, so the owner's context already gives the PR's URL. Waiting on an agent to wake up only
delayed it. When that fails (no origin, gh missing or refusing), the owner's next step tells it to create
the PR with `lr create-pr --key K`. The page's "Create PR" pushes the branch first when needed ("Push and
create PR"). Unchecked, the owner is told the review is ready but leaves
the PR to the human, or creates it when asked. The web UI's main button follows the human's state:
"Submit round" with drafts, "Approve review", "Approved ✓" once they approved this publication, and
"Create PR…" once the review is ready.

The review is shown as ready (web UI, project counter) only when a PR can also be created from here:
the branch exists and is not behind the published head. `lr create-pr` and the UI button share one
code path. An unpushed branch is flagged in the preview and refused only at creation. Sharing the review
after the PR is created can fail without undoing the PR: the failure is reported.
