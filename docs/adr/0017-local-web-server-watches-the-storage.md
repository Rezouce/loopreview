# The local web server watches the storage

`lr serve` listens on 127.0.0.1 only. In the UI the actor is always a human, named by git's
`user.name` for each project. Agents never go through the server: they write through the
CLI. So the server watches each open project's storage and polls branch heads, and pushes a change
signal to open pages.

Each tab sends an id with its requests. The signal of a write carries that id, and the tab that wrote
ignores it because it already updated itself. The storage watch also sees the server's own writes:
the store keeps a hash of the content it last wrote to each review, and a change is left out while the
file still holds exactly that content. Otherwise the tab that wrote would get a second signal without
an id and reload the whole review. A POST that writes nothing (a preview) sends no signal.

Media are served with a long immutable cache, because their id is their content hash, and with range
requests so videos can seek.
