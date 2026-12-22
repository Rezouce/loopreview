# LoopReview

Evaluates a branch with AI agents that report the problems in its code, and shows each problem
with the code it is about.

## Language

**Evaluation**:
The living record of a branch compared to its base: one per branch and target branch, with a
number (`#3`) local to the repository. It holds the owner's latest analysis (the manifest), every
pass of the reviewers and every remark with its history, for as long as the branch lives (a
branch made again under its name gets a new one). `lr analyze` creates it with an
analysis, or `lr review` without one, and on the branch's next commits `lr analyze` replaces its
analysis when the manifest changed and keeps the rest. Until a reviewer runs, it
is **waiting for its agents**.
_Avoid_: review, round

**Criterion**:
One thing an evaluation checks, with a question for the agent, what it looks at and which of
its findings block. One Markdown file each, in `.loopreview/criteria/` (repository or user); by
default LoopReview's nine: code quality, design, no new bugs, no regressions,
tested, security, performance, UX and accessibility, docs in sync. An evaluation keeps the criteria it was analysed or reviewed with.
Not an acceptance criterion: a criterion judges how the change is made, an acceptance criterion
says what the change must do.
_Avoid_: axis, dimension, check

**Harm** and **reach**:
The two facts a reviewer gives on each finding, in place of a score. Its harm is what it does to
who meets it: `breaks` (a wrong result, lost data, a crash, someone stuck, a leak), `misleads`
(someone told something false or led to a wrong step), `slows` (it works but costs time or
effort), `polish` (wording, style, looks). Its reach is who meets it: `normal` users, the
`maintainer` only, or a `rare` case (an input outside what the code accepts, an unsupported setup, or a case not shown
to happen). A documented option, an error path or several users at once is normal, however seldom.
lr derives the finding's score from them.

**Block rule**:
Which findings on a criterion block the change (`blocks` and `reach` in its file): those whose
harm and reach are both listed. Without them, what breaks or misleads normal users blocks. The
other findings are minor. Every verify remark blocks. A request to run passes "until nothing
blocks" stops once no open remark blocks: the request sets when passes stop, not lr.
_Avoid_: minimum, threshold

**Verify**:
LoopReview's own check, a pass like the reviewers': whether the owner's acceptance criteria cover
the intent, whether each acceptance criterion and invariant is proved by evidence that passes when
it runs it, whether each acceptance criterion has its human proof, and whether the owner's
decisions and assumptions hold. It keeps what it saw (outputs, screenshots, videos) as the proof
that the change works, and the scripts that make them, which its next pass runs again. It does not judge the code. It gives
no score: each item gets a **check**, and each item marked ✗ that no open remark is about becomes
a remark, unless the user accepted it unproved and the owner has not rewritten it since. `lr verify` runs one pass,
on a branch with an analysis only: it judges the owner's answers to its remarks, and does not run again the evidence that passed on the same commit with
the same steps.
_Avoid_: intent criterion

**Check**:
Verify's verdict on one item of the analysis: ✓ when it holds, ✗ when it does not, nothing
between. Verify's own verdict on the branch follows from them: ✓ when every item it checked is ✓
(a departure or an assumption left to the user aside). lr keeps a check as the score at either end (10 or 0) to
sort and colour it with the reviewers' scores, but never shows it as a number.
An item no evidence proves here is ✗: verify agrees with a dispute only when the item holds, and
marks it ✓. Only the user takes an item unproved, by accepting a dispute verify refused: the
item stays ✗, the page says the user accepted it, and it opens no new remark until the owner rewrites it in the manifest.
_Avoid_: verify score, verify note

**Align**:
A request, not a tool: get the branch to do what was asked. The agent runs `lr analyze` (and
`lr impact` after it), then `lr verify` in a loop, answering its remarks between passes, until a
pass of verify leaves none of its remarks open. On a pull request that is not the user's, each
runs once and nothing is fixed.
_Avoid_: alignment

**Intent**:
Why the change exists, the manifest's first section: the request as it was made, the problem it
solves, and the context that helps to judge it but cannot be checked in the branch (real-use
volumes, what comes next). Every reviewer reads it. The evaluation keeps the request, with its
link, as the text of what the change is supposed to do.

**Owner**:
Who wrote the branch, an agent or a person. They may give a manifest with it.

**Manifest**:
What the owner provides besides the code to judge the work. It answers six questions: the
intent (why the change exists), the acceptance criteria (how we will know it is done), the
invariants (what it must not break), the assumptions (what it takes for true about its users or
the domain), the decisions (which choices shaped it) and the evidence (what proves it works); then optional screenshots, diagrams and documents. Agents check it
against the code: verify checks each of its items ✓ or ✗, and the reviewers read it to judge
the code.
_Avoid_: brief, description

**Request**:
What was asked, as it was asked: an issue, a ticket, the first prompt, with its link. Part of the
intent. Not what the branch ended up doing: that is the request and the decisions that depart
from it.
_Avoid_: task

**Acceptance criterion**:
One checkable thing the user sees or can do once the change is done, written by the owner
(`acceptance_criteria` in the manifest). Together they cover the intent; verify names a
missing one. Each needs evidence that proves it, and a human proof.
_Avoid_: criterion alone (a review criterion), requirement

**Human proof**:
What a reader sees on the page, without running anything, that shows an acceptance criterion
working: screenshots of a screen, a video of an interaction, a command's output, a measure, the
generated file. Its form follows what the criterion says. The owner says what it is in the
evidence's `shows`; verify makes it while running that evidence, then checks it: shown (✓) or
missing (✗), never a score. A missing one is a remark that blocks. A passing test is no human
proof: it tells that a machine checked, not what one would see.
_Avoid_: screenshot (one form among others), visual proof

**Invariant**:
Behaviour that must still hold after the change, written by the owner. Each needs evidence, which
may be a test that already exists: verify judges it from that evidence's run, not by reading
the code.
_Avoid_: constraint

**Assumption**:
What the owner takes for true about the users or the domain, which the criteria rest on and the
branch may not show: who gets a message, what they know, how they use the product. Written with
what backs it, when something does. Verify looks for what backs it in the branch and the intent:
✓ when something does, ✗ when something says otherwise, and left to the user to confirm when
nothing does either. Not the intent's context, which helps to judge and asks no confirmation.
_Avoid_: hypothesis, premise

**Decision**:
A choice or a trade-off that shaped the change, declared by the owner with why: a gap the request
left, a technical choice, something kept as is. One that **departs** from the intent (the request
asked otherwise) is judged like a departure: when its reason is the requester's agreement,
Verify needs its evidence (a link, their words); without it, the user confirms it.
_Avoid_: deviation, note

**Evidence**:
What proves that acceptance criteria or invariants hold, written by the owner: which ones it
proves, how to run it, what one should see, and for a criterion what its human proof shows.
Verify runs it; its run (passed, failed or not run, the output, screenshots and videos, and the
script that makes them) is the proof.
_Avoid_: verification, proof (the run is the proof), check

**Agent** (or reviewer):
A subagent the owner launches to evaluate the change on one or more criteria, with the model and
reasoning level the user chose. It reads the prompt `lr brief` writes and hands in its result
with `lr submit`. Each launch is a **pass**, numbered in its evaluation (`a1`, `a2`…), on the commit the branch
was at.
_Avoid_: bot

**Runner**:
The harness a reviewer runs on: `claude` (Claude Code) or `codex`.

**Score**:
A number from 0 (serious problem) to 10 (nothing to say). lr derives a finding's from its harm
and reach (3 to 9), and a reviewer's criterion's from its worst finding or remark it keeps open
(10 without one). Verify gives no score: it checks. Where several scores meet, the
lowest counts. A score orders and colours remarks; whether one blocks is its criterion's block
rule.

**Finding**:
A concrete problem a reviewer reports in a pass, with its criterion, its harm and reach, its label,
a short title, the parts of its text its label's family asks for, the fix, how its reviewer knows
(its proof) and its locations. Each finding becomes a remark.
_Avoid_: issue, comment

**Label** and **family**:
What a finding is, for its reader (`bug`, `missing-test`, `duplication`, `comment`…). Each label
belongs to a family, which sets the form of the finding's text, the one that lets a reader judge
it: behaviour tells a scenario (`when`: a concrete action; `result`: what happens instead of what
should), structure says what the code is and what it will cost (`observation`, `cost`), polish
says what the code is (`observation`). A behaviour label is never rated `polish`, nor a structure
or polish one `breaks`. Verify's remarks have none: their problem is their item's note.

**Location**:
Lines of a file a finding, a reviewer's verdict or an owner's response is about: a path, a line range,
a side (`head`, or `base` for code the change removed), a role (`problem`: where the defect is;
`context`: code needed to understand it; `change`: a place outside the diff that must change
too) and a note on why it is shown. It may be outside the diff only when the change makes that
code wrong or must change it. The agent gives ranges, never code: lr reads the code with git at
the commit of its side and stores it with the evaluation (an **extract**), the lines the change
adds or removes marked, so that the page stays right once the branch moves.
_Avoid_: place, part

**Pass**:
One run of a reviewer (or of verify) on the branch at one commit, on its criteria. It raises
new remarks and gives a verdict on each open remark of its criteria that waits for it. Passes run
whenever the owner launches them, even while remarks are unanswered; two passes on one criterion
cannot be at work at once.
_Avoid_: round

**Analysis**:
What `lr analyze` stores of the owner's manifest, checked, with the criteria the reviewers may
score: an evaluation keeps each one, and a pass is judged against the one it was given. The page
shows the latest on its **Analysis** tab: what was asked and how to see it is done, with verify's
verdicts. An evaluation `lr review` made has none until `lr analyze` writes one: its reviewers
judge the changes against the base alone, and verify has nothing to judge.

**Read-only check**:
What the user asks for instead of a review when the owner must not touch the branch (one they
only read, "analyse ma branche"): verify runs once, and the owner fixes nothing until the user asks.
_Avoid_: analysis (that is what lr analyze stores)

**Remark**:
A problem an evaluation keeps: a finding, or a verify item marked ✗. It has a plain
**number** in its evaluation, given when it is raised and kept for good; the user names remarks by
number. When its criterion's block rule blocks it, it is to fix and blocks the change; otherwise
it is minor (the owner fixes it now or keeps the code as is). There is no later: no remark
waits for a follow-up change. It has one of seven **states**, and keeps the
history of every change of state (who, on which commit, with what text and locations):
- `new`: raised by a pass, waiting for the owner.
- `fixed, to verify`: the owner says it is fixed; a reviewer of its criterion judges it.
- `fixed and verified`: a reviewer confirmed the fix, or found the problem gone. Closed.
- `fix refused`: the reviewer says the problem is still there; the owner answers again.
- `disputed, to judge`: the owner says the remark is wrong; a reviewer judges the dispute.
- `dispute accepted`: the reviewer, or the user, agreed with the dispute. Closed.
- `dispute refused`: the reviewer disagreed; it waits for the user's ruling.
_Avoid_: point, issue, comment

**Response**:
The owner's answer to an open remark, recorded with `lr respond`: `fixed` (how and where, with
locations at the head: required for a remark in the code) or `disputed` (why the remark is wrong, or, for a minor remark, why the code is acceptable as is,
with the code that backs it). lr refuses an answer to a remark that does not exist or is closed.
A later pass of the remark's criterion gives it a verdict: fixed or not_fixed, agree or disagree;
on a remark nobody answered, holds or gone.

**Ruling**:
The user's decision on a refused dispute, recorded with `lr settle`: accepted, the remark is
closed; refused, it stays open and the owner fixes it (no new dispute).
_Avoid_: contestation, objection, appeal

**Split**:
The last step, when the user asks for the pull request: the branch's changes are grouped into
chunks, each made into its own branch and pull request. The branch itself stays as it is. It
needs no analysis and no review: it uses the analysis to group the changes by subject, and shows
each chunk's open remarks, when the branch has them.

**Chunk**:
A group of the branch's changes that becomes one pull request, about one thing and mergeable on
its own. One that cannot stand without another comes after it: its pull request targets that
chunk's branch instead of the base. Two independent chunks may share a change. A chunk groups
hunks or whole files.
_Avoid_: slice, sub-PR

**Rating** (the **impact**):
How much care a change needs, as an agent rates it with `lr impact`: the branch as a whole,
after each analysis, or each chunk's pull request, after a split into more than one. One check
to make first and three independent levels. Judge failures against what the project supports
at the base. Each high needs a credible failure scenario specific to the changed behaviour,
backed by code. A scenario that requires inventing another edit does not qualify.
- **Blast radius**: local or repeated cosmetic flaw (low), one impaired feature across its
  callers (medium), or the same fault preventing several independent tasks (high).
- **Behavioral complexity**: direct (low), several cases that can be checked separately (medium),
  or interacting rules that can fail in combination (high).
- **Potential damage**: a small inconvenience (low), a blocked or incorrect operation that a
  fix restores (medium), or serious harm such as a security breach, a critical outage or loss
  of valuable data that is costly or impossible to recover (high).

The Analysis tab marks a rating of an older head. `lr show --pr` omits it. The Split tab and
each chunk's pull request description show the chunks' ratings. A split made again has none
until an agent rates it.
_Avoid_: score (a reviewer's 0 to 10), risk

**Page**:
The HTML file of an evaluation, opened from the disk, with no server. Its tabs:
**Analysis** (what was asked, the branch's impact, where the change departs from it, and whether it works),
**Review** (every remark of the branch, grouped by state, each row linking to the remark's page),
plus **Split** once the head is split (each chunk with its ratings and its open remarks). Next
to it, one static page per remark
(`findings/<n>.html`): its number, score, label, criterion, title and state, the parts of its
label's family (verify's: its problem), the fix, how its reviewer knows (folded), its Markdown
for a GitHub or GitLab comment (folded), its extracts, and its history (the owner's answers with their code, the reviewers' verdicts, the
user's ruling); Previous and Next links, in the order of the Review tab (closed verify remarks last), and a link back,
all relative with no anchor, so that it opens from a `file:///` link. lr writes a remark's page
again only when it changed, and never removes one: a remark never goes away.
_Avoid_: Code tab, lens
