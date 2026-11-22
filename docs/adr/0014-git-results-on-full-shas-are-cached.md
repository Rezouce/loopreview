# Git results on full SHAs are cached in memory

The review view asks git for the same diffs, blobs, line counts and ancestry on every reload, and on
Windows each git process costs tens of milliseconds. Results whose arguments are only full SHAs never
change, so they are kept in bounded in-memory caches. A failure or a missing commit is never cached,
since a fetch can bring it. In a shallow clone, ancestry and commit counts are not cached either:
fetching more history can change them.

A branch name is never cached across operations, but within one it resolves once: one `lr` command
(except `lr serve`, which runs for as long as the server does), one web request, or one agent publish
or join sees a single state of the branches. Work a web request leaves running (agent notifications)
reads the branches again. lr never moves a code branch itself, so nothing inside an
operation needs to see a newer head.
