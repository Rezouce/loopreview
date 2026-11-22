# Snapshot merges converge on every machine

Merging snapshots (ADR 0001) must give the same shared content whatever the order, and merging again
must change nothing. Every rule depends only on the shared content:

- Identity goes through uids and pids, never through local numbers (#3, T5, revision 2, round 12) or
  written names. Revisions are keyed by head sha plus rank among revisions with the same head, since a
  branch can come back to a head. Order comes from the array (sorted by date), not from local numbers:
  an imported round gets a larger number even when it is older. An imported thread takes the next T
  number here.
- Items written together (one round) share one real date, and their uids are drawn sorted in write
  order, so date then uid gives the write order with no extra field that older versions would drop.
  The dates stay real times: they are never shifted to encode an order.
- Metadata (title, description, state, round limit) is last-write-wins on `metaAt`, with a fixed order
  on ties. The most recent relaunch wins. Participants are a union by pid: a stop is never undone (the
  oldest wins), and a mission is set once.
- Two machines can each have a "reviewer 1". In order of arrival, the later one takes a suffix from
  its pid, so both machines pick the same names.
- The snapshot is JSON with sorted keys, compared by code units (never `localeCompare`), so an
  unchanged review gives the same bytes and the same git tree, and pushing it writes no empty commit.
  Media are checked against the sha-256 prefix in their id before being copied.
- The local snapshot ref only moves by compare-and-swap (`update-ref <ref> <new> <old>`, an empty old
  value meaning it must not exist yet), so two `lr sync` running at once cannot overwrite each other.
- A push whose remote ref moved imports it, then writes a commit with two parents. A rejected push
  fetches and tries again, three attempts at most.
