# Every round moves the loop forward

A round sent on the latest publication is refused unless it gives the other side something to do,
because otherwise the owner and the reviewer wait for each other. Each of the reviewer's threads that
waits for them (the owner marked it fixed, or replied last) gets `resolve`, `reopen` or a reply.
`approve` leaves none of their blocking threads unresolved. `changes` leaves at least one blocking
thread for the owner: a new `fix`, a reopened `fix`, or an open `fix` that is not waiting for the
reviewer (or that they reply to in this round). `comment` carries at least one comment, reply or answer to an attention point (ADR 0022). On an earlier publication (stale context)
only the `changes` rule applies, and `approve` is refused there: an approval only covers what the
reviewer read.

A reviewer resolves or reopens only their own threads and can reply to any. The human, in the web UI,
can resolve anything.
