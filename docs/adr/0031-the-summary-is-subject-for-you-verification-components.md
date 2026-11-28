# The Summary is Subject, For you, Verification, Components

In review #10 (97 files), a human opened the Summary and was flooded. The topic of the branch did not stand
out under the "For you" callout, the decisions and risks sat in the left column of a two-column grid, where the
eye does not land first, and the reading path took the right column, next to them (it is gone since). The
screenshots came last, after both columns. A human is lazy: the page must show the essential first and let them
unfold the details.

The Summary is now four blocks in one column, in this order, on every screen width:

1. **Subject**: the Subject card (ADR 0024, amended): the title, where the branch goes, the summary and the
   description under "Why?": what the branch does, in plain words. The banner saying the manifest is older than the code stays right under it, since it qualifies what the
   card says.
2. **For you**: the "For you" callout (ADR 0027), then the decisions and the risks (ADR 0023):
   what waits for the human, and the points it leads to.
3. **Verification**: the proofs (the screenshots and videos, ADR 0026). What the reviewers checked is in the
   History tab, under each round (ADR 0025).
4. **Components**: for now, the line pointing to the Architecture tab when the manifest has diagrams. The map of
   the components comes with its own issue ("Components overview with zoom").

The threads on blocks missing from the current manifest come after the four blocks. A block with nothing to
show is left out. Each block is rendered as its current equivalent until its own redesign lands: the issues
"Subject block", "For you block", "Verification block" and "Components overview with zoom" change what a block
holds, not where it sits.

The two-column grid is gone. It put the reading path beside the attention points so that neither pushed the other
down, but on a wide screen it split the reader's eye between two unrelated lists, and on a narrow one it already
stacked them. One column gives one order to read in.

The order is a rendering choice: nothing stored changes, and reviews written by earlier versions render in the
new order (ADR 0011).

## Amended by ADR 0032

The Verification block holds the owner's proofs (media items among them) and the project checks, with who
reproduced each proof, and warns when the branch changes UI files without a screenshot.
