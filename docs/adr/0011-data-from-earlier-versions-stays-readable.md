# Data from earlier versions stays readable

Reviews live in users' repositories and travel between machines that run different versions of lr
(ADR 0001), so lr never requires a migration step. Fields added later are optional and read with a
default (`manifests`, `participants`: `[]`; `metaAt`: `createdAt`; `review`: `code`). Shared snapshots
read a manifest without `review` even though publishing requires it. A review saved before sharing
existed gets uids derived from its stored content, so every read gives the same uids without writing
anything; the next write saves them. Reading a review never takes the lock or writes. Older versions
ignore fields they do not know, such as `seq`.

Retired values stay displayable: the "nit" and "praise" kinds can no longer be created (they gave
agents nothing more than a suggestion), but old threads keep them and editing one turns it into a
suggestion. Old web addresses still open (the `files` tab, and `#/r/<id>` when there is a single
project), and skills an earlier lr
installed in `~/.codex/skills` are moved to `~/.agents/skills`.
