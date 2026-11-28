# Late notifications say "nothing new"

A host may hold notifications while the agent is busy and deliver them afterwards. In T3 Code, an owner
that drove a whole review in one turn (its reviewers run as subagents it waits for) got five wakeups in
a row about rounds it had already handled. To stop them it paused its contact, and the user's comment
that came next was lost. `lr` cannot recall a notification it has sent, so it makes a late one cheap
and safe instead.

Each local key stores `seen`, a short hash of what its holder can have read: rounds, published comments
and thread statuses, reviewers' stops, the review state, the relaunch date, the auto-approval, the
publication limit and the branch the review follows. A human can change the last three without any
notification (the limit from the web UI, to clear a "limit reached" decision), so they must count. `lr resume` and
`lr start-reviewing` record it after printing the context; review creation records it too. `lr publish`
records it only if the key had read the latest state before the write: its output does not show other
people's activity, so marking it read would hide a round that landed between the key's last resume and
its publish. When the hash has not changed since the key's last call, the context says "nothing new" and
the next step starts with a sentence that tells the agent to end its turn if it already did what
follows, and to keep its contact working. The usual next step still follows, so an agent that has not
done it yet goes on.

The skills forbid pausing or deleting the contact before the PR is created or the review is closed.
