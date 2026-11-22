# Threads can target the whole review or a manifest block

A thread is either anchored to code lines or targets a block: the whole review (for a finding with no
code line, such as a UI bug or a measurement; it exists with or without a manifest), the summary, an
attention point, a media file, a component or a diagram node. A reviewer's target is checked against
the manifest of the publication they reviewed.

An attention point is identified by its index plus its text at the time of the thread. If the owner
removes or moves the point, the thread becomes "missing" instead of attaching itself to whatever point
now has that index. Missing threads get their own section.
