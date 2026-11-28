# How the review page renders

The page builds HTML strings without a framework. A diff can hold thousands of lines, so a render
replaces only the blocks (group header, file, end notes) whose HTML changed. Ticking "Viewed" or
opening a comment rebuilds one file. Highlighted lines are cached per file, off-screen files use
`content-visibility: auto`, and on the Code tab the tree and the diff keep their scroll across renders.
The cursor and the selection are applied to the page after each render, never written into a block's
HTML, so moving the cursor rebuilds nothing. A remote change reloads the review unless the user is
typing.

The diff layout defaults to "auto": side by side only when the diff element itself is at least 1000px
wide (two columns of about 60 characters with their gutters), unified otherwise. It measures the diff, not
the window, because the file tree and a docked comments panel take room the window width does not show;
a `ResizeObserver` on the diff redraws it when that width crosses the threshold, whatever caused it
(window resize, panel opened or closed). A layout picked in the View menu wins over "auto". The layout
and line wrap are remembered per browser in `localStorage`, like the file grouping, and every read or
write is wrapped in `try`/`catch` so a blocked storage falls back to the defaults.

Invisible and bidirectional control characters are shown in code as visible `U+XXXX` labels, because
they can hide what the code does.

Submitting a round takes one click, without a confirmation dialog: a reviewer whose drafts open a `fix`
or reopen one requests changes, one with other drafts (questions, suggestions, plain replies) comments,
one without approves, and when the owner waits for an opinion on the architecture the verdict applies to
it. Resolving is not a comment: resolves alone still approve. A human's `changes` overrides every agent
until the human approves (ADR 0005), so a question must not hold the review back; and `changes` means
what ADR 0004 says it means, a fix left for the owner. `lr` uses the same default verdict when a round is
sent without one. Because nothing asks for confirmation, submitting is refused while a comment is
still being typed, so it cannot be left out by accident. What the reviewer has not looked at yet
(files not marked viewed, threads waiting for them) is shown next to the button as a note, never as a
confirmation: the round stays one click.

The page opens on the Summary tab, which answers "what is expected of me and where should I look?" from
data the view already has: attention points and their threads, files viewed per component, the threads
waiting for the viewer (ADR 0004). "Since your last visit" compares with the later of the viewer's last
round and the end of their previous visit, and is shown only when something changed: there is no "nothing
new" line. A visit is kept in the browser's storage, refreshed when the page
loads data or is hidden, and ends after 30 minutes with the page closed or hidden, so a reload does not
reset it; without storage the last round alone is
used. Components are read in the Summary unless the manifest has diagrams, which get the Architecture
tab; threads on nodes of diagrams a later manifest dropped are then listed in the Summary. Old tab names in links (`overview`, `activity`) are redirected to `summary` and `history`.
