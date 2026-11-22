# When a review is ready for the PR

Readiness is decided on the owner's last publication only. The last human verdict wins (`approve`:
ready, `changes`: not ready). Without one, the review needs at least one reviewer, every counted
reviewer approving, and no blocking or disputed thread. In every case the last publication must be the
code one, with no unpublished commit, and the branch must still contain the published head.

The human's "Approve" carries the uid of the publication on screen. If the owner published since (while
the confirmation was open, or since the page loaded), it is refused, because it would count for code
nobody reviewed. It is also refused on an architecture publication (ADR 0006), and while the human has
drafts, since they would go out with it. These checks run under the lock that records the round. The decision card is offered even when the review is
not ready, so the human can approve right away or relaunch reviewers that go round in circles.

The review is shown as ready (web UI, project counter) only when a PR can also be created from here:
the branch exists and is not behind the published head. `lr create-pr` and the UI button share one
code path. An unpushed branch is flagged in the preview and refused only at creation. Sharing the review
after the PR is created can fail without undoing the PR: the failure is reported.
