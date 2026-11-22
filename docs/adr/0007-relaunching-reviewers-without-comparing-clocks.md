# Relaunching reviewers, without comparing clocks

"Relaunch reviewers" is the human's way out of a loop that goes nowhere. Everything before it stops
counting for approval (the reviewers' and the human's verdicts), the active reviewers move to
`stopped.reason = "relaunched"`, and the round limit starts again from zero. Without the reset, a
relaunch at the limit would change nothing and the human would have to decide again.

Whether a reviewer joined before a relaunch is never decided by `joinedAt`, because the human's and the
reviewer's machines can have different clocks. A reviewer records `knownRelaunch`, the last relaunch
its machine knew when it joined, and it predates any more recent relaunch. When a snapshot brings a
relaunch, reviewers that joined before it are stopped as of the relaunch date, which is the same on
every machine, so the merge stays stable.

Ephemeral reviewers (`--notify owner`) cannot be woken. `ranFor` records the publication a key last
started a run for, so the owner relaunches only those that have not run for the latest publication. It
is also told what to do if a subagent ended without a round, since only the owner can see that.
