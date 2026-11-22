# Test files covered by declared tests are hidden by component

In the Code tab's "By component" view, a test file is hidden when every changed line falls inside a
test the manifest declares for a symbol: it is read from that symbol's pill instead. A test file with
any change outside a declared test goes to "Outside components", even if a component's pattern covers
it, so an unattached test is never hidden.

Some lines outside a test still count as covered: imports (multi-line ones included, recognized hunk
by hunk), the opening of a group (`describe(`) and closing punctuation. Without that, a new test file
would never be hidden. Setup code (`beforeEach`, helpers, fixtures) does not count. Deleted code must be
deleted inside a declared test, or replaced line for line by added lines inside one: a renamed test
does not cover a `beforeEach` deleted above it.

Only tests of a symbol whose pill can be shown (its range touches a shown part of the diff) count;
otherwise the file would be hidden with no way to reach it. A file that holds a declared symbol is
read as code. In "Since my last round", a hidden test changed since that round shows again, otherwise
its fix would go unnoticed.
