# Agents are identified by keys and send each round in one call

LoopReview never launches agents: the owner launches its reviewers (usually subagents) and relaunches
them. An agent's identity is a key that `lr` hands out (`<review uid>.<pid>.<secret>`), not a name the
agent picks, so an agent cannot impersonate or be confused with another participant; it is an
identifier, not a security secret. Every round an agent sends goes through a single `lr publish` with
one JSON file, validated as a whole: on any error, `lr` lists every problem with its JSON path and
records nothing. Only the owner's publish publishes: commits made between two publications are not
reviewed and notify nobody.

## Considered Options

- One command per action (`comment`, `reply`, `resolve`, `submit`…), with the review id and an `--as`
  name on each call: the first CLI worked this way, and it let an agent send half a round or pick a
  name that was not its own.

## Consequences

- `lr start-reviewing` and `lr resume` give a participant everything in one message: the state, the
  manifest, the published revision with the git commands to read it, the unresolved threads, what
  happened since their last round, and the next command to run.
- Every text an agent reads (CLI output, skills, web banners) cites only commands and options that
  exist. `COMMAND_OPTIONS` is the list the skills and the web texts are checked against in tests.
