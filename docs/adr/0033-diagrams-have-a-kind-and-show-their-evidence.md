# Diagrams have a kind and show their evidence

A diagram in the manifest is nodes and edges with a diff status, always laid out top to bottom with the same
arrows. The reader cannot tell whether an arrow means "then", "calls" or "belongs to", and nothing in the
diagram says what was proven. A human understands a task faster from a picture of how it works now and of
where the evidence is, and a reviewer gets a precise mission from the same picture: check the paths nobody
proved.

The owner keeps choosing which diagrams the review needs. Each one now declares its kind, its nodes and edges
point to the proofs and tests that cover them, and reviewers check that the diagrams match the code. The
diagrams stay in the Architecture tab, where the reader looks for how the branch is built; the Summary keeps its
line pointing there (ADR 0031).

## Kinds

`kind` is optional on a diagram, so a manifest written earlier stays valid and renders as before (ADR 0011).

- `data` (the default): things and their relations, the data model of the skill's example. Laid out top to
  bottom. An edge's `label` names the relation ("belongs to").
- `flow`: what happens, in what order: a request, a pipeline, a command. Laid out left to right. A node has a
  `type`: `step` (the default), `decision`, `external` (a system outside the branch) or `human` (someone acts).
  An edge has a `type`: `next` (the default), `branch` (its `label`, required, is the condition: "if
  invalid") or `back` (a retry or a loop, drawn dotted).
- `states`: the states something goes through and the events that move it. Laid out left to right. A node may be
  `initial` (a dot points to it) or `final` (a double border); an edge's `label`, required, is the event.

The color keeps showing the diff status, and a dashed outline keeps meaning "removed" in the Changes mode. A node's
type is shown by its shape: pointed sides for a decision, a bar at each end for an external system, round ends
when a person acts. Never by another color or a dashed line. The diagram's legend lists the shapes it uses.

`type`, `initial` and `final` belong to their kind: `lr publish` refuses them on a diagram of another kind, with
their JSON path, like the rest of the manifest.

## Evidence

In a code review, a node and an edge may list their evidence: `proofs` (ids of the manifest's proofs, ADR 0032)
and `tests` (a `path` and a `name` declared under a symbol's `tests`). `lr publish` refuses an unknown proof id
or a test no symbol declares.

A node or an edge that is `added` or `modified` and lists no evidence is **unproven**. The Architecture tab marks
it, and the diagram's header counts them ("3 of 8 changed steps have no proof"). Unchanged parts are never
unproven: the branch does not owe evidence for them. Removed parts are not either, and do not count as changes in
the header: they are gone from the code the evidence is about, and the effect of a removal shows on the parts that
remain (the step that now refuses, the branch that replaced it). The Before drawing carries no mark for the same
reason. An architecture review comes before the code (ADR 0006),
so its diagrams take no evidence and show no unproven part.

A node's tooltip and its panel list its evidence, each item a link to the proof in the Verification block or to
the test in the Code tab.

## Reviewers check the diagrams

A diagram the owner writes describes what the owner believes the code does. Reviewers check it against the code,
like the proofs they reproduce. The reviewer's context lists each diagram with its unproven parts, and the
reviewer skill asks them to say where a diagram and the code disagree and which unproven paths matter. A
disagreement on a node is a thread on `@node:<diagram>/<node>`. A missing node or edge has nothing to point at,
so a diagram becomes a thread target too: `@diagram:<id>`, shown above the diagram.

## Not in the manifest

- A computed map of what the change touches (callers of the changed symbols, `dependsOn`) is drawn by `lr` from
  the code, never written by the owner, so it cannot disagree with the code. It comes with its own issue.
- A sequence diagram (who talks to whom, in time order) needs a renderer other than Dagre, and a diff status on
  messages is hard to read. It waits for a review that needs it.
- A before/after user journey is the media in the order of the user's steps. It belongs to the Verification
  block, next to the screenshots, not to the Architecture tab.
- The provenance of a relation (who asserted it, when) and a step's typed inputs and outputs were considered.
  Neither helps a reader of a code change more than the proofs and the symbols already do.
