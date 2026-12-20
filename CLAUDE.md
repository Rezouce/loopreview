# LoopReview: notes for agents

## Release label on pull requests

Every merge into main bumps the version and publishes lr to npm (`.github/workflows/release.yml`).
The merged pull request's label picks the bump. When you create a pull request, or push commits
that change what it does, give it the label its changes call for, from the whole diff against
main, and remove the other one:

- no label (patch): fixes, refactors, tests, docs, CI, and changes to prompts, guides or the page
  that do not add something a user can do;
- `release:minor`: something new a user can use, such as a command, an option, a criterion, a
  tool or a feature of the evaluation page;
- `release:major`: a command or an option removed or renamed, or one that now behaves in a way
  that breaks a script or a skill calling it. A change in the shape of stored evaluations,
  results, manifests or prompts is not one (see below).

Say in the pull request description which label you chose and why, in one line.

## Compatibility between lr versions

A break of compatibility between lr versions is always acceptable: stored evaluations, results,
manifests and prompts may change shape without a migration, and an older lr need not read what a
newer one writes. Do not add code, tests or pull requests to keep older data readable.

Why: each evaluation leaves a static HTML page that stays usable for the human reader whatever lr
becomes, and a branch whose stored evaluation an older lr wrote simply gets a new one: its
remarks start over, which costs a pass, not a migration.
