# LoopReview

Evaluates a branch with AI agents that score each part of its code, and shows the scores as
colours on the code.

## Language

**Evaluation**:
One run of agents on a branch compared to a base branch, at fixed commits. It has a number (`#3`)
local to the repository. The owner prepares it; until the human has chosen its agents and they
run, it is **waiting for its agents**.
_Avoid_: review, analysis

**Criterion**:
One thing an evaluation checks, with a question for the agent, how to score it and the manifest
items it judges. One Markdown file each, in `.loopreview/criteria/` (repository or user); by
default LoopReview's six: code quality, best approach, no new bugs, no regressions, security,
tested. An evaluation keeps the criteria it was prepared with.

**Does the job**:
LoopReview's own check, run before the criteria: whether the change gives the result the task
asks for, point by point, and whether the owner's proofs and changes say true. It does not judge
the code. The detailed review (the criteria) waits until the user says it is fine.
_Avoid_: intent criterion
_Avoid_: axis, dimension, check

**Intent**:
What the change is supposed to do, written when the evaluation is created: the manifest's task.
Does the job is judged against it.

**Owner**:
Who wrote the branch, an agent or a person. They may give a manifest with it.

**Manifest**:
What the owner provides besides the code to judge the work: the task, the changes with their choices and risks, proofs,
checks, screenshots, diagrams, notes and documents. Agents check it against the code
and score each of its items.
_Avoid_: brief, description

**Proof**:
What shows at a glance that the change works: a before/after screenshot, a test red on the base
and green on the branch, or a command and its output. A manifest holds at least one; the agent on
"Does the job" checks them.

**Verification**:
The top of an evaluation: the owner's proofs and the project checks, with the agents' verdict.

**Agent** (or reviewer):
A subagent the owner launches to evaluate the change on one or more criteria, with the model and
reasoning level the user chose. It reads the prompt `lr brief` writes and hands in its result
with `lr submit`. It is numbered in its evaluation (`a1`, `a2`…).
_Avoid_: bot

**Runner**:
The harness a reviewer runs on: `claude` (Claude Code) or `codex`.

**Part**:
A piece of the diff scored on its own: a hunk, or a slice of a long one. Parts are numbered
across the evaluation (`P1`, `P2`…) and stored with it.
_Avoid_: chunk, block, hunk (a hunk can hold several parts)

**Score**:
A number from 0 (serious problem) to 10 (nothing to say). Each agent gives one per part and
criterion, and one overall per criterion. Where several scores meet, the lowest counts.

**Finding**:
A concrete problem an agent reports, with its criterion, a score, a short title, its detail and
the fix. Scored 7 or less, it is a point to fix; 8 or more, it is minor. Its id
is `<evaluation>.<agent>.<n>` (`4.a2.3`). It
points at lines of a part, at a whole part, or at the whole change (a missing test).
_Avoid_: issue, comment, remark

**Round**:
One evaluation of the branch in a sequence. Round 1 is an analysis; each next round, asked for by
the user, answers every point the previous one left before the reviewers run again.

**Response**:
The owner's answer to a point the previous round left: `fixed` (with the commit and how it was
verified) or `disputed` (with the reason). A reviewer of the point's criterion gives it a
verdict: fixed or not_fixed, agree or disagree.

**Contestation**:
A disputed response, numbered on its evaluation's page (C1, C2…). The user refuses one by naming
it when asking for the next round, and the owner must then fix the point; one not named is
accepted, and the point is closed for good.
_Avoid_: objection, appeal

**Lens**:
Which scores colour the code: one criterion, or all of them (the lowest).

**Page**:
The HTML file of an evaluation, opened from the disk, with no server. It has three tabs:
**What it does** (the task, the change, and whether it works), **Review** (what this round's
reviewers found) and **Code** (the diff coloured by score).
