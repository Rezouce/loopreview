# Git results on full SHAs are cached in memory

The review view asks git for the same diffs, blobs and line counts on every reload, and on Windows each
git process costs tens of milliseconds. Results whose arguments are only full SHAs never change, so
they are kept in bounded in-memory caches. Nothing that depends on a branch
name is cached, and neither is a failure or a missing commit, since a fetch can bring it.
