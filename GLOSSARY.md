# LoopReview

Local code reviews between two branches, before the real pull request. Humans review in a web UI,
agents through the `lr` CLI; everyone shares the same threads.

## Language

**Review**:
The review of one branch in LoopReview: its publications, threads, participants and state (open
or closed). It has a local number (`#3`) and a uid shared by every machine.
_Avoid_: using "review" for what a reviewer sends (that is a round)

**Project**:
A git repository listed in the web UI, with its reviews. It is named after the repository (its
`origin` remote, else its main checkout's folder), not after the folder it was added from, which
may be a worktree.

### Participants

**Owner**:
The agent that writes the code of the branch and drives its review.
_Avoid_: author

**Reviewer**:
An agent or a human who reviews the owner's branch.

**Removed reviewer**:
A reviewer the human took out of the review when raising the round limit. It no longer counts
for the approval and is no longer asked to review.
_Avoid_: dismissed, dropped

**Ephemeral reviewer**:
A reviewer the owner starts as a subagent with `--notify owner`: its notifications go to the owner,
who relaunches it after each publication.

**Mission**:
What a reviewer is asked to check (read the diff, test the UI, measure performance…), set by the
user through the owner and kept with the reviewer across publications.
_Avoid_: brief, focus

**Key**:
The identifier `lr` gives a participant; it names both the review and the participant. It is not a
security secret, but no one can invent or mix it up.

**Contact**:
How `lr` wakes a participant when something happens in the review: a URL, a command, or the owner
(for an ephemeral reviewer).

### Exchanges

**Round**:
Everything one participant sends in one go (verdict, comments, replies, for a reviewer the answers
to the attention points, and for the owner a publication).

**Check**:
One thing a reviewer checked in their round, and how: read the code, ran a command or the tests, drove the UI
in a browser, or measured; with the result. The History shows them under the reviewer's round.
_Avoid_: test (a check can be reading the code)

**Publication**:
The owner's round: it fixes a revision to review and, optionally, a new manifest.
_Avoid_: "publication" in web UI labels, which a human reads: say "version N" (its revision), or "the published version" when the number is not shown

**Revision**:
The branch head (and its merge-base) frozen by a publication; it is what reviewers read.
_Avoid_: "revision" in web UI labels: say "version" ("version 3")

**Manifest**:
The owner's description of the branch: summary, attention points, media, proofs, project
checks, components, diagrams, symbols and their tests.
_Avoid_: "manifest" in web UI labels: say "the owner's description"

**Summary**:
What the branch changes for the user, in at most 2 sentences without code: the lead of the review,
shown in the Subject card under its title.
_Avoid_: describing the implementation in it (that is the components)

**Details**:
Retired: a manifest field that said how the branch is built, folded under "How it's built" below the
summary. `lr publish` refuses it; the components say how it is built.

**Attention point**:
A point of the manifest the owner raises for the reviewers, of one kind: a decision or a risk (the
default). A risk has a level: breaking, risky or unsure. Every reviewer answers decisions and risks:
verified, not verified or out of scope.

**Decision**:
An attention point that asks a human to choose: the question, its options and the owner's choice, if
any. Reviewers give their view; the human decides, at the point's home, by picking an option or writing
their own: a draft thread "I choose: …" for the owner. Not picking keeps the owner's choice.

**Home (of an attention point)**:
The one place where a human answers a decision or a risk: the component it lives in (the first its refs
cite), or the Summary's For you block when it cites none. The For you block lists every point and leads
to its home.

**Owner's note**:
A retired kind of attention point that only informed: a fact about the review itself (parallel
branches, inherited commits, machine load). `lr publish` refuses it; such facts go in the
publication message. Notes in old manifests still load, but take no answer and are shown nowhere.
_Avoid_: writing a process fact as a risk

**Answer**:
A reviewer's reply to one decision or risk in their round: verified, not verified or out of scope,
with an optional note. Every decision and risk needs one before approve or changes; it carries over
until the point changes. A point is identified by its kind, its level, its text and, for a decision,
the owner's choice, so it changes when any of them changes. Answers are the agents' work: a human
reads their state, never has to give one.
_Avoid_: using "answer" for a reply in a thread

**Not asked**:
A point a reviewer approved or requested changes on with an lr from before answers were required:
its missing answer is not a skipped check. The Summary says "no answer (sent before answers were
required)" in the risk line, and "Not asked" in the point's fold.

**Media**:
A screenshot or video in the manifest, with a before side, an after side or both. Two images are
shown side by side, or overlaid with a slider when they have the same size; a click enlarges them.

**Proof**:
Evidence in the manifest that the change works, with a title that says what it proves: a media item
(before/after), a test that fails on the base and passes on the branch, or a command run end to end.
A media item no proof refers to is shown as a media proof. Shown first in the Summary's Verification
block.
_Avoid_: calling a reviewer's check a proof (the owner provides proofs, reviewers reproduce them)

**Reproduced**:
A reviewer ran or looked at a proof and it held; they list it in their round's `reproduced`, or say it
failed with a note. A proof nobody reproduced reads "not reproduced"; one with a thread not resolved
yet reads "challenged".

**Project checks**:
The checks the owner ran on the published commit (typecheck, build, tests), listed in the manifest's
`checks` with their result and shown on one line under the proofs.
_Avoid_: confusing them with a reviewer's checks (what a reviewer checked in their round)

**Empty screenshot**:
An image of one uniform or nearly uniform color, usually captured before the page drew. `lr publish`
warns about it, the page says so instead of showing a blank box.
_Avoid_: blank image (in UI text)

**Component**:
A part of the branch declared in the manifest, with the files it covers, one sentence on what it does
and its main changes. The Summary shows one card per component, expanded in place on a click, and the
Code tab groups files by component.

**Key file**:
A file of a component that the owner describes in one line (its note); the component's other files are
follow-on edits, folded.
_Avoid_: main file

**Supporting component**:
A component of tests, docs or skills, listed after the main ones, under "Supporting".

**Symbol**:
A function, method or class the branch adds or changes, declared in the manifest with a summary and
its tests.

**Diagram**:
A picture in the manifest of how the branch works, of one kind: a data model (things and their
relations), a flow (what happens, in what order) or states (what something goes through). Shown in the
Architecture tab, with the diff status of each node and edge.
_Avoid_: graph (in UI text)

**Unproven**:
A node or edge of a diagram that the branch adds or changes and that no proof or test covers.
_Avoid_: untested (a proof may be a screenshot or a command, not only a test)

**Thread**:
A discussion anchored to code lines, to a manifest block or to the whole review, with a status
(open, fixed, disputed, resolved).

**Open**:
The thread is not settled: it waits for the owner's fix or answer, or, once the owner has answered,
for the reviewer.

**Fixed, to verify**:
The owner says the thread is fixed; the reviewer who opened it checks the fix, then resolves or
reopens it. Whatever its kind, a fixed thread blocks readiness until it is verified, even after the
user's approval; when its author no longer reviews or used its rounds, the human verifies it.

**Disputed**:
The owner disagrees with the thread; a human decides who is right.

**Resolved**:
The reviewer who opened the thread is satisfied. It can still be reopened.

**General thread**:
A thread about the whole review rather than a code line or a manifest block, for findings with no
known location (a UI bug, a performance problem).

**Comment**:
One message in a thread, with a kind (fix, suggest or question) when it opens the thread.

**Round limit**:
How many rounds each reviewer can send (3 by default), counted for each reviewer on its own. An
approval does not count as a round. A reviewer is asked to review each publication while it has
rounds left; the reviewers are not told the limit. The limit never goes down: the human can only
raise it, choosing who goes on.
_Avoid_: publication limit

**Verdict**:
A reviewer's judgement on a publication: approve, changes or comment.

**User's approval**:
The human's approve verdict on the last publication. A review is ready for the PR only with it,
unless the review is auto-approved. It carries the "Create the PR once ready" choice (checked by
default): the owner then creates the PR as soon as the review is ready.

**Auto-approved**:
A review whose user said they will not review it: the agents' approval is enough for the PR. The user
can still comment or request changes.
_Avoid_: self-approved (the owner does not approve its own code).

### Review types

**Architecture review**:
An early review of the manifest alone (components, diagrams), before the code is ready.

**Code review**:
The review of the published code, with symbols and their tests in the manifest.
