# LoopReview: notes for agents

## Compatibility between lr versions

A break of compatibility between lr versions is always acceptable: stored evaluations, results,
manifests and prompts may change shape without a migration, and an older lr need not read what a
newer one writes. Do not add code, tests or pull requests to keep older data readable.

Why: a finished review leaves a static HTML page that stays usable for the human reader whatever
lr becomes, and once a review is finished there is never a reason to run a new round on it.
