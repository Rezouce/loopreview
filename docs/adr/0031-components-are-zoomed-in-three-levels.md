# Components are zoomed in three levels

LoopReview exists to let a human analyse a branch fast, even a large one. In review #10 (97 files) the
components did not deliver that: the Summary's reading path was a list of names with file counts and a
"viewed" progress, the Code tab's groups ("Readiness, seen fingerprint, notifications ▸ 23 files") did not read
as distinct parts, and nothing gave an overall picture. The human had to open the code to learn what each
component did.

The owner now describes each component at three zoom levels, and the web UI shows them in that order.

1. **Overview**: the Summary's "Components" block has one card per component, with its name, its file count,
   one sentence on what it does (`summary`), and the titles of the decisions and risks that live in it, each
   with its kind. Components marked `supporting` (tests, docs, skills…) come after the others, under
   "Supporting". The files no component covers are one link to the Code tab.
2. **A component**: a click on a card expands it in place, full width, one at a time, with a "Collapse"
   control. It shows the component's `changes` (a few bullets), its decisions and risks with their actions (a
   decision's options as choices with "Other…", a free text, see ADR 0027; Comment; a link to the code the
   point cites first), its key files, one line each (path, the owner's note, +/- counts, a marker when a point cites the
   file, a small ✓ when viewed, and "diff →"), then the other files folded under "+ N follow-on edits".
3. **A file**: "diff →" opens the Code tab on that file, with a breadcrumb (`← component › file`) that goes back
   to the Summary with the component expanded. A point that cites a line (`path:42`) or a symbol
   (`path#Symbol`) is shown at that line of the diff, with its actions, when the line is in sight. Like a
   symbol, a `path:42` ref follows the code when commits came after the manifest: the server maps it to the current
   head (`ManifestView.lines`), a renamed file included; a line the commits removed cites the file alone.

The zoom is in the address: `…/summary/c/<component>` expands a component, `…/code/c/<component>/f/<path>`
opens a file with its breadcrumb. The back button collapses a component, and a link to a component can be
shared. A zoom belongs to its tab: elsewhere it is dropped.

## Where a point lives

A decision or a risk lives in the first component its `refs` cite, directly or through one of its files, in
the order of the refs. It is rendered there, with its actions; the Summary's For you block lists it as a link to
it, and answers there the points that cite no component (ADR 0027). An owner's note of an older manifest
(a retired kind, ADR 0023) never lives in a component. `pointHome()` (`web/components.ts`) is the pure rule, shared by the
Summary and the jumps to a thread: a jump to a thread on such a point expands its component first, and so does
"Submit" when a comment is still being typed in a collapsed component.

## The manifest

`ManifestComponent` gains optional fields, so a manifest written earlier stays valid and readable (ADR 0011):

- `summary`: the one sentence of the card, 160 characters at most. A component without one shows its
  `description`.
- `changes`: the bullets of the expanded card, 5 at most, 200 characters each.
- `files` may hold `{ "path", "note" }` objects next to the glob patterns: a key file, one path (no `*` or
  `?`) with what changed in it, 100 characters at most. A key file also counts as a pattern for the grouping.
  A plain string is a follow-on edit. A component with no key file lists all its files.
- `supporting`: `true` for tests, docs, skills…

The length rules hold for what is published (`lr publish`), not for stored data, like the summary's rules
(ADR 0024).

## The Code tab

The Code tab shows the same structure. The file tree's group headers are clearly separated, with the
component's name, its file count and its sentence. Each component's banner above its diffs shows the level-2
content in compact form: the sentence, the changes, the key files with their notes, then the points (as
before). Supporting components come after the main ones, then "Outside components". "Step N of M" is gone:
the manifest's order is no longer presented as a reading order to follow step by step.

## Viewed

"Viewed" only helps a human find their way in a large review. It stays, but discreet: a small ✓ per file in
the tree, in the expanded card and on the file's header. The progress bars and the `0/97 viewed` counters of
the Summary and of the Code toolbar are gone, and "N files not viewed" is no longer an item of "For you"
(ADR 0027): viewing files is not something a human owes the review. The note next to the send button still
mentions the files not viewed (ADR 0018).

This supersedes the reading path of ADR 0018 and the "files not viewed" item of ADR 0027. The
Architecture tab (diagrams, ADR 0006) stays as it is; the Summary keeps the link line to it.
