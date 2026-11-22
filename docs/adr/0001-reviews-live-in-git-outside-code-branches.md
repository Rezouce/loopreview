# Reviews live in git, outside code branches

Reviews are stored in `.git/loopreview/` (the git common dir, so every worktree sees them) and are
never committed on a code branch. They are shared between machines as snapshot commits on separate
refs, `refs/loopreview/<uid>`, written with git plumbing so the working tree and index are never
touched. Everything published is append-only (threads, comments, rounds, manifests, media are
identified by uid), so merging two machines' snapshots is a union; thread statuses are recomputed
from the published actions in date order (then write order), and only metadata (title, description, state, round limit) is
last-write-wins. Drafts, "viewed" marks, agent keys and contacts never leave the machine.

## Considered Options

- Files committed on the reviewed branch: they would pollute the pull request and every rebase.
- A server or a hosted service: LoopReview is meant to work offline, before any pull request exists.

## Consequences

- Every write to `.git/loopreview/` (reviews and `local.json`) takes one lock, because several agents
  can write at once, and lands through an atomic rename. The lock is not reentrant.
- A project in the UI is identified by its git common dir, so a repository and its worktrees are the
  same project.
