# How the review page renders

The page builds HTML strings without a framework. A diff can hold thousands of lines, so a render
replaces only the blocks (group header, file, end notes) whose HTML changed. Ticking "Viewed" or
opening a comment rebuilds one file. Highlighted lines are cached per file, off-screen files use
`content-visibility: auto`, and on the Code tab the tree and the diff keep their scroll across renders.
The cursor and the selection are applied to the page after each render, never written into a block's
HTML, so moving the cursor rebuilds nothing. A remote change reloads the review unless the user is
typing.

Invisible and bidirectional control characters are shown in code as visible `U+XXXX` labels, because
they can hide what the code does.

Submitting a round takes one click, without a confirmation dialog: a reviewer with draft comments
requests changes, one without approves, and when the owner waits for an opinion on the architecture the
verdict applies to it. Because nothing asks for confirmation, submitting is refused while a comment is
still being typed, so it cannot be left out by accident.
