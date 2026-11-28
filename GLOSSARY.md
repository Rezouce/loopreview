# LoopReview

Local code reviews between two branches, before the real pull request. Humans review in a web UI,
agents through the `lr` CLI; everyone shares the same threads.

## Language

**Review**:
The review of one branch in LoopReview: its publications, threads, participants and state (open
or closed). It has a local number (`#3`) and a uid shared by every machine.
_Avoid_: using "review" for what a reviewer sends (that is a round)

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
Everything one participant sends in one go (verdict, comments, replies, and for the owner a
publication).

**Publication**:
The owner's round: it fixes a revision to review and, optionally, a new manifest.

**Revision**:
The branch head (and its merge-base) frozen by a publication; it is what reviewers read.

**Manifest**:
The owner's description of the branch: summary, attention points, media, components, diagrams,
symbols and their tests.

**Thread**:
A discussion anchored to code lines, to a manifest block or to the whole review, with a status
(open, fixed, disputed, resolved).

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

### Review types

**Architecture review**:
An early review of the manifest alone (components, diagrams), before the code is ready.

**Code review**:
The review of the published code, with symbols and their tests in the manifest.
