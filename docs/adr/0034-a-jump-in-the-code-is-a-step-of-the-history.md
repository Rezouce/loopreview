# A jump in the code is a step of the history

A human reading code in the Code tab clicked a test of a symbol (`tests/cli.test.ts:198-240`, in the symbol's
"n tests" panel). The diff jumped to the test, but the back button did not bring them back to the code they were
reading: the jump changed nothing in the address, so Back left the review or went to an older address.

The address already leads the tabs and the component zoom (ADR 0031). A jump inside the diff now leads it too:

- A jump to a place in the diff is a new address, hence an entry of the browser's history:
  `…/code/f/<path>/l/<line>` for a ref to a line (a test, a symbol, a point's "See in …", a `path:42` ref),
  `…/code/f/<path>` for a ref to a file, `…/code/t/<id>` for a jump to a thread on the code. A `/l/` or `/t/`
  after a breadcrumb's `/c/<component>/f/<path>` keeps the breadcrumb.
- Back returns to the address the jump left, scrolled where it was, on the line the cursor was on, in the view
  (by component or by file, "since your last round" or not) it was in. Forward returns to the jump's place the
  same way. The page remembers this for each address while it lives; an address it never showed (a shared link,
  a reload) goes to the jump's place.
- The Code tab's button returns to the last address of the Code tab, where it was left: a human who opens the
  Summary while reading a test finds the test again.
- Scrolling, the keyboard (`j`/`k`, the next file or thread) and a click on a file of the tree create no entry: the
  history holds the places a human chose to go to, not every step of their reading.

The address keeps the jump while the human scrolls away from it, like it keeps a breadcrumb: it says where the
last jump went, not where the eye is.
