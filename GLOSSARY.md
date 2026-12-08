# LoopReview

Evaluates a branch with AI agents that report the problems in its code, and shows each problem
with the code it is about.

## Language

**Evaluation**:
One run of agents on a branch compared to a base branch, at fixed commits. It has a number (`#3`)
local to the repository. The owner prepares it; until the human has chosen its agents and they
run, it is **waiting for its agents**.
_Avoid_: review

**Criterion**:
One thing an evaluation checks, with a question for the agent, how to score it and the manifest
items it judges. One Markdown file each, in `.loopreview/criteria/` (repository or user); by
default LoopReview's ten: code quality, architecture, best approach, no new bugs, no regressions,
tested, security, performance, UX and accessibility, docs in sync. An evaluation keeps the criteria it was prepared with.
Not an acceptance criterion: a criterion judges how the change is made, an acceptance criterion
says what the change must do.

**Minimum**:
A criterion's score below which a finding blocks the change (`minimum` in its file, 0 to 10, 8
when absent). At the minimum or above, a finding is minor. Its guide says what goes below it.
With 10, every finding blocks. Rounds the owner runs on their own stop once no finding is below
its minimum.

**Verify**:
LoopReview's own check that the change does what was asked (`lr brief --verify`), run before
the criteria until the first detailed review, then once at the end of each series of rounds: whether the owner's acceptance criteria cover the
intent, whether each acceptance criterion and invariant is proved by evidence that passes when it
runs it, and whether the owner's decisions hold for the user. It keeps what it saw (outputs,
screenshots) as the proof that the change works. It does not judge the code. The detailed review
(the criteria) waits until the user says it is fine.
_Avoid_: Acceptance (its former name: it reads like a step of the review), validate (the user
validates), intent criterion, axis, dimension, check

**Intent**:
Why the change exists, the manifest's first section: the request as it was made, the problem it
solves, and the context that helps to judge it but cannot be checked in the branch (real-use
volumes, what comes next). Every reviewer reads it. The evaluation keeps the request, with its
link, as the text of what the change is supposed to do.

**Owner**:
Who wrote the branch, an agent or a person. They may give a manifest with it.

**Manifest**:
What the owner provides besides the code to judge the work. It answers five questions: the
intent (why the change exists), the acceptance criteria (how we will know it is done), the
invariants (what it must not break), the decisions (which choices shaped it) and the evidence
(what proves it works); then optional screenshots, diagrams and documents. Agents check it
against the code and score each of its items.
_Avoid_: brief, description

**Request**:
What was asked, as it was asked: an issue, a ticket, the first prompt, with its link. Part of the
intent. Not what the branch ended up doing: that is the request and the decisions that depart
from it.
_Avoid_: task

**Acceptance criterion**:
One checkable thing the user sees or can do once the change is done, written by the owner
(`acceptance_criteria` in the manifest). Together they cover the intent; verify names a
missing one. Each needs evidence that proves it.
_Avoid_: criterion alone (a review criterion), requirement

**Invariant**:
Behaviour that must still hold after the change, written by the owner. Each needs evidence, which
may be a test that already exists: verify judges it from that evidence's run, not by reading
the code.
_Avoid_: constraint

**Decision**:
A choice or a trade-off that shaped the change, declared by the owner with why: a gap the request
left, a technical choice, something kept as is. One that **departs** from the intent (the request
asked otherwise) is judged like a departure: when its reason is the requester's agreement,
verify needs its evidence (a link, their words); without it, the user confirms it.
_Avoid_: deviation, note

**Evidence**:
What proves that acceptance criteria or invariants hold, written by the owner: which ones it
proves, how to run it, what one should see. Verify runs it; its run (passed, failed or not
run, the output and screenshots) is the proof.
_Avoid_: verification, proof (the run is the proof), check

**Agent** (or reviewer):
A subagent the owner launches to evaluate the change on one or more criteria, with the model and
reasoning level the user chose. It reads the prompt `lr brief` writes and hands in its result
with `lr submit`. It is numbered in its evaluation (`a1`, `a2`…).
_Avoid_: bot

**Runner**:
The harness a reviewer runs on: `claude` (Claude Code) or `codex`.

**Score**:
A number from 0 (serious problem) to 10 (nothing to say). Each agent gives one overall per
criterion and one per finding (0 to 9). Where several scores meet, the lowest counts.

**Finding**:
A concrete problem an agent reports, with its criterion, a score, a short title, its detail, the
fix and its locations. Scored below its criterion's minimum, it is a point to fix, which blocks
the change; at the minimum or above, it is minor (a nitpick the owner may leave). Its id is
`<evaluation>.<agent>.<n>` (`4.a2.3`): it links the rounds, the user does not type it.
_Avoid_: issue, comment, remark

**Location**:
Lines of a file a finding, a refused fix or an owner's response is about: a path, a line range,
a side (`head`, or `base` for code the change removed), a role (`problem`: where the defect is;
`context`: code needed to understand it; `change`: a place outside the diff that must change
too) and a note on why it is shown. It may be outside the diff only when the change makes that
code wrong or must change it. The agent gives ranges, never code: lr reads the code with git at
the commit of its side and stores it with the evaluation (an **extract**), the lines the change
adds or removes marked, so that the page stays right once the branch moves.
_Avoid_: place, part

**Round**:
One evaluation of the branch in a sequence. Each next round answers every point the previous one
left before the reviewers run again. The owner runs verify's rounds on its own until it
scores 10; the rounds of the detailed review wait for the user to ask, run the reviewers without
verify, and verify runs once when their series ends.

**Analysis**:
The manifest as the page shows it, on its **Analysis** tab: what was asked and how to see it is
done, with verify's verdicts. Also what the user asks for instead of a review when the owner must
not touch the branch (one they only read): verify runs once, and the owner fixes nothing until
the user asks for a round.

**Point**:
What a round's list holds once its last reviewer has handed in: a finding, a verify item
below 10, or an earlier point the owner answered in this round. Each has a plain **number**, its
index in the list: the points of the agents that handed in first come first (verify's before
the first detailed review, the reviewers' when verify runs after them); in each, the open points
first (the reviewers' to fix before their minor ones), lowest score first, then those closed in
this round.
The user names points by number; lr keeps the finding's id to link the rounds, and a point's page
says what number it had in the previous round. Its **status**: `new`, `not fixed`, `fixed, not
checked` (no reviewer judged the fix yet: it closes only once one confirms it), `contested` (with
whether the reviewer agrees) while open; `fixed`, `contestation accepted` or `accepted by
the user` once closed in this round.

**Response**:
The owner's answer to a point the previous round left: `fixed` (with the commit and how it was
verified), `other_fix` (the problem holds but the proposed fix does not: fixed another way) or
`disputed` (the problem does not hold, with the reason), with locations at the new head: where
the fix is (required for a fix of a finding), or the code that backs a dispute. A reviewer of the
point's criterion gives it a verdict: fixed or not_fixed, agree or disagree.

**Contestation**:
A response that disputes the problem or the proposed fix (`disputed` or `other_fix`): contested
is a status of its point, which keeps its number. The reviewers agree with the dispute or accept
the other fix, and it is closed for good; or they do not, or no reviewer judged it, and the owner
answers again in the next round. The user may
settle one by its number when asking for the next round: refused, the owner fixes the point;
accepted, it is closed.
_Avoid_: objection, appeal, C1

**Split**:
The last step, when the user asks for the pull request: the branch's changes are grouped into
chunks, each made into its own branch and pull request. The branch itself stays as it is.

**Chunk**:
A group of the branch's changes that becomes one pull request, about one thing and mergeable on
its own. One that cannot stand without another comes after it: its pull request targets that
chunk's branch instead of the base. Two independent chunks may share a change. A chunk groups
hunks or whole files.
_Avoid_: slice, sub-PR

**Page**:
The HTML file of an evaluation, opened from the disk, with no server. Its tabs:
**Analysis** (what was asked, where the change departs from it, and whether it works),
**Review** (the round's points, each row linking to the point's page), plus **Split** once the
head is split. Next to it, one static page per point (`findings/<n>.html`): its number, score,
criterion, title and status, the problem, the fix, its extracts, and for an earlier point the
owner's answer with its code and the reviewers' verdicts; Previous and Next links, and a link back,
all relative with no anchor, so that it opens from a `file:///` link. lr rewrites `findings/`
whole each time.
_Avoid_: Code tab, lens
