# One writer applies every round

The human submit, the agent publish, the review creation and the snapshot merge all write threads,
comments and rounds through `rounds.ts`, inside the store lock, after their own validation. It owns the
uids, the local numbers, where a comment goes and the thread status, so the paths cannot drift apart:

- Every item a round writes (manifest version, new threads, their comments, published drafts, replies
  and the round itself) shares the round's date and gets its uid from one sorted draw, in write order
  (ADR 0010). The round's uid used to be drawn on its own; it now joins the draw, which changes nothing
  in the merge order and leaves one rule. A draft thread keeps the uid it got when it was created: its
  date already orders it.
- A thread takes the next T number after the highest one; comments and rounds take `nextId`.
- A thread's comments are always its first comment, then the published ones by date then uid, then the
  drafts in their order. The status is replayed from the actions in that order, and each draft action
  records the status it replaces (`prevStatus`). The merge applied this rule, the local writes did not:
  an agent's reply went before the drafts but set the status over them, and a submitted draft stayed
  after the drafts of another human. Each write now replays the thread, so a local write gives what the
  next merge would, and deleting a draft restores the status of what is left. Publishing a draft drops
  its `prevStatus`.
