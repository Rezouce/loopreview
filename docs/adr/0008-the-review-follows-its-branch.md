# The review follows its branch

A new revision is recorded when the reviewed branch's head changes, unless the new head is behind the
last revision. A local branch that is behind (not pulled yet after a revision came from another
machine, or reset backwards) creates nothing: what was reviewed is not lost, the branch only needs
`git pull`. Publishing from a branch behind the published head is refused because it would move the
review back. A rebased head is recorded like any other move, and the owner can publish a head that
went back behind unpublished revisions: it becomes the new revision.

One backwards move is recorded without a publication: a `git reset` that abandons commits never
published. Otherwise the UI would show, and let people approve, commits the PR will not contain. It
counts as a reset when the last revision is unpublished, the current head still contains the published
head, and the branch's reflog went through the last head. Without a reflog (disabled or expired), it is
enough that no local or remote ref contains the last head.

When the branch disappears (renamed), the review follows the only local branch that contains its last
head. A branch tracked by another open review is not a candidate, and it does not guess when the head
is already merged into the base or when the base itself is gone (stacked PRs): `lr publish --branch` or
the UI relinks it. `head` and `base` are local and follow the rename, while `shared` keeps the names from
creation for other machines.
