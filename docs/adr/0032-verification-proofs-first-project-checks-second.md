# Verification: proofs first, project checks second

A human trusts evidence faster than prose: a before/after, a test that goes from red to green. Until
now the evidence was scattered. Screenshots had their own card at the bottom of the Summary, a
reviewer's "ran the tests" sat in the "Checked by reviewers" card (ADR 0025) or in the History, and
nothing told the human when evidence was missing: review #10 changed `web/` without any screenshot,
and the Summary said nothing.

## Proofs and project checks in the manifest

The manifest takes two optional lists (ADR 0011: a manifest without them reads as before).

`proofs` holds the owner's evidence, at most 12, each with a unique `id`, a `kind` and a `title` of
one line that says what it proves:

- `media`: `media` names an item of the manifest's `media` (one proof per item). The screenshots stay
  in `media`, where `lr publish` imports and checks them; the proof only gives them a claim.
- `test`: `test` (`path` and `name`), then `base` and `head`, each a run with `result` (`pass` or
  `fail`) and an optional `output` excerpt. The red-on-base, green-on-branch shape is what convinces;
  `lr` does not require it, since a proof of a refactor may pass on both.
- `command`: `command` and an optional `output` excerpt.

Outputs are excerpts, at most 2000 characters: the relevant lines, not the whole log. A field of
another kind, an unknown media id, a media item claimed by two proofs, a proof id equal to a media
id it does not show are refused with their JSON path, like the rest of the manifest.

`checks` holds the project checks the owner ran on the commit it publishes, at most 12: `name`
(unique), `result`, and optionally `command`, `summary` (what the line shows in place of the name,
"604 tests") and `output`. They ran on the manifest's revision, which the block shows.

A media item no proof refers to is shown as a media proof titled like the item, with its threads on
`@media:<id>` as before (`proofsOf`): manifests written before proofs keep their screenshots in the
block, and an owner who only adds screenshots gets them there too. A media proof also shows the threads
opened on its item (`@media:<id>`) before it became a proof, and they challenge it like its own. The
agent context gives each proof's target, so a reviewer never comments on `@proof:<id>` for an item
that has no proof.

## The block

The Summary's Verification block (third of its four blocks, ADR 0031) shows them, in place of the media card. The proofs come first, each in
its own frame: its title, its badges, a Comment button, then its body (the media comparator of ADR
0026, the two runs side by side labelled with the base branch and "this branch", or the command and
its output) and its threads. The project checks follow on one discreet line, `✓ typecheck  ✓ build
✓ 604 tests` with the revision they ran on, and an "output" fold, kept open while the page lives
like the other folds (ADR 0024). The block is left out when there is no proof, no check and nothing
missing.

## Who produces, who reproduces

The owner provides the proofs and the checks. Reviewers reproduce the proofs: a reviewer's round takes
an optional `reproduced` list, next to `checks` (ADR 0025) and validated the same way, against the
proofs of the publication it reviews. An entry is a proof id (it held), or `{"proof", "result":
"failed", "note"}`, the note required. `lr` stores each with the proof's title at the time. Each
reviewer's latest round that names a proof decides, and only while the proof keeps that title: a
proof whose claim changed must be reproduced again. The block shows "✓ reproduced by <names>", "✗ not
reproduced by <name>" (the note in its tooltip), or "not reproduced" when nobody said anything. Like
`checks`, `reproduced` alone does not make a `comment` round non-empty (ADR 0004).

A proof can be unconvincing, so it is a thread target, `@proof:<id>`, open to agents and humans. A
thread on a proof that is not resolved marks it "challenged" (the badge jumps to the thread) until
the reviewer resolves it.

The reviewer's context lists the proofs with their state and theirs ("you: to reproduce"), and its
example round fills `reproduced`; the owner's context lists the same states and gives each round's
reproductions under "Proofs:". An earlier `lr` reads a snapshot round with `reproduced` and ignores
the field; an entry this machine cannot read is dropped, never the round.

## The missing proof alert

When the diff changes UI files and no proof shows the UI (no media proof, fallback items included),
the block says so: "The branch changes the web UI but has no screenshot. Ask the owner for one." The
owner reads "add a before/after to the manifest's media". The alert also shows on a review with no
manifest, but not on an architecture review, which comes before the code.

"UI files" is one pure function, `isUiPath`, so the heuristic can grow in one place: a path under a
`web/`, `ui/` or `components/` directory, or ending in `.css`, `.scss`, `.html`, `.tsx`, `.jsx`,
`.vue` or `.svelte`, except test files (under `tests/` or named `*.test.*` / `*.spec.*`), which show
no UI.
