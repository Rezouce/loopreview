# Reviewers answer every attention point

The manifest's attention points (breaking, risky, unsure) are what the owner most wants checked, yet a
reviewer could approve without a word about them, and nothing showed it. A reviewer's round now carries
`attention`: for each point, by its index in the manifest of the reviewed publication, an answer
(`verified`, `not-verified` or `out-of-scope`) and an optional short note (what was checked, or why
not). `lr` refuses `approve` and `changes` while a point of that manifest has no answer from this
reviewer, and names each missing point. `comment` stays free: it does not judge the publication, and
answers alone are enough to make it a non-empty round (ADR 0004).

A point is identified by its level and its text, whitespace collapsed, never by its index or its refs.
The round stores the answered point's level and text with the answer, and a reviewer's latest answer to
that pair holds across rounds and manifest versions. Moving a point or editing its refs keeps the answers;
rewording it or changing its level asks every reviewer again, because the claim they checked is no longer
the same. An answer also holds when only the code changes; the owner context and the Overview then show
the revision it was given on, so a check older than the code is visible. Two identical points share their
answers. Threads on a point keep their own rule (ADR 0019): a
thread follows one point, an answer follows the claim.

Only agent reviewers are checked. The human answers through threads in the web UI, and their verdict
overrides the agents' anyway. Answers do not count in "Ready for PR": an approval already required them,
and a `not-verified` answer is information for the owner and the human, not a block.

The owner reads the answers in the context (an "Attention points" section, and each round's feedback);
the reviewer's context lists the points still to answer and puts them in the example round. The review
view (`ReviewView.attention`, computed by the pure `attention.ts`) gives each point of the current
manifest with every reviewer's answer and the active reviewers who have not answered, so any screen can
show it. Answers travel in round snapshots; an answer a machine cannot read is dropped rather than
rejecting the whole snapshot. An earlier lr reads the rounds without the field (ADR 0011), and a snapshot
it pushes again leaves out the answers it did not read; machines that already have those rounds keep
theirs, since a merge never replaces a known round.

Attention points later gained a kind (ADR 0023): owner's notes (since retired) took no answer, and a decision
is identified by its choice too.

A human no longer finds the risks without an answer among the items of "For you": they read their state in
one line at the top of the attention points, and a point judged with an lr from before this rule says so
(ADR 0027).
