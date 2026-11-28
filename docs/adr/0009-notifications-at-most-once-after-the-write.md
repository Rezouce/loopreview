# Notifications go out at most once, after the write

An event is saved first and notified after. A notification failure never fails the command or rolls
back what was saved, and the web server sends notifications after its response, since a delivery can
take 10 s. Before any delivery, under the lock, each recipient records the event id in `notified`. A
second lr (two syncs at once) skips it, and a failed delivery is not retried for that event.

A write returns the events it produced, and the CLI and the web server hand them to one dispatcher. It
queues them per review, reserves and records each recipient, and leaves the request's ref scope for the
deliveries the web server runs after its response (ADR 0014). Who gets what is planned by a pure
function; the delivery itself goes through an adapter: hooks in production, a recorder in tests.

Who gets what:
- A reviewer that cannot be reached for a publication stops (`unreachable`), and the owner is told.
  A failure towards the owner is recorded in their key, the UI shows it, and the next event retries.
- Reviewers on `--notify owner` get one relay notification to the owner, with every key, instead of
  waking the owner once per reviewer. The owner cannot use `owner` itself, or nobody would restart the
  loop. A publication made here sends no relay: only the owner publishes, and its `lr publish` already
  lists the reviewers to relaunch, so the relay only woke the owner once more, late (ADR 0030). A
  publication imported from another machine still sends it.
- After an import, several publications give one notification, for the latest; the others are recorded
  as received. Events of one review go out one after the other so an agent is not woken twice at once.
  Participants whose key is on another machine are notified by `lr sync` there.
- `LR_NOTIFY` sets the contact only when the owner creates the review or a reviewer joins. `lr resume` changes it only with an explicit `--notify`,
  because `LR_NOTIFY` may be inherited from another session.

A delivery never keeps lr alive: a URL succeeds on a 2xx status without reading the body or keeping
the connection, and a command still running after the timeout counts as a success and carries on. Its
`{file}` stays on disk for a day, since the command may read it after lr exits.
