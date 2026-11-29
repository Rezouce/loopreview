# The diff base is the most advanced base

A revision's base was the merge-base of its head with the local base branch. An agent that keeps its
branch up to date with `git merge origin/main` rarely pulls the local `main`, so that merge-base stayed
on an old commit, and every commit of `origin/main` merged since then showed in the diff as if the
branch had written it (97 files instead of 29 in one review).

The base branch now stands for the local branch and its remote-tracking branch: its upstream, or
`<remote>/<base>` on each remote when it has no upstream or does not exist locally. The revision's base
is the merge-base of the head with one of them, the one that leaves the fewest commits between it and
the head. When one contains the other this is the more advanced one; when they diverged, it is the side
the branch merged. With no remote-tracking branch nothing changes. lr does not fetch: it reads the refs
as they are, so a remote-tracking branch older than the local one simply loses.

`base` stays a branch name: `shared` keeps the name from creation (ADR 0008), and each machine resolves
it against its own refs. Two machines may compute different bases for the same head when their refs
differ; each revision keeps the base computed when it was recorded, so the review does not change under
its readers. An open review with a stale base gets the right one on its next revision.

The same set of commits decides whether a vanished branch was merged into the base (ADR 0008): merged
into `origin/main` counts even when the local `main` has not been pulled. Whether the base itself is gone
(stacked PRs) still depends on the local branch only: a stale remote-tracking branch, left by a fetch
without `--prune`, does not make lr guess.
