# An architecture review comes before the code

The owner can publish a manifest with `review: "architecture"` before writing code: the branch may have
no commit yet, and the manifest declares no symbols because there are no lines to point at. Rounds
on it carry `scope: "architecture"`. A verdict on an architecture never counts for the code, even when
it reaches a machine through sync after a code publication on the same head. The date order across
machines could put it after that publication, so the scope is stored on the round and checked.

A manifest saved before the `review` field existed reads as `code`.
