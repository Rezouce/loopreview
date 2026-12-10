export const SPLIT_HELP = `The split plan: how a branch's changes become several pull requests.

lr split lists the changes of the branch against its base, numbered C1, C2…: a hunk, or a whole
file when it cannot be cut (added, deleted, renamed, binary). The branch needs no analysis and no
review. When it has an analysis, lr split also prints its intent and its decisions: group the
changes by the subjects they name. The plan groups every one of them into chunks.
lr split --plan FILE makes one branch per chunk, with one commit holding its changes; the branch
you are on stays as it is.

Each chunk is a pull request about one thing, small enough to read at once (under 50 changed
lines is fine, without making dozens), and that can be merged on its own: the base plus the
chunk builds and passes its tests. A chunk that cannot stand without another one says so with
"after": its branch starts from that chunk's branch, and its pull request targets it instead of
the base.

{
  "head": "4f2a9c1e07b3",
  "chunks": [
    {
      "branch": "split/parse-dates",
      "title": "Parse dates in the user's time zone",
      "body": "Optional: the rest of the commit message.",
      "changes": ["src/dates.ts", "tests/dates.test.ts", "C7"]
    },
    {
      "branch": "split/date-filter",
      "title": "Filter the list by date",
      "changes": ["C3", "C4", "C8"],
      "after": "split/parse-dates"
    }
  ]
}

- head: the head lr split printed. The plan is refused once the branch has moved: list again.
- changes: change ids, or file paths for all the changes of a file. Every change goes in a chunk.
  A change may go in two chunks that do not come one after the other, when that reads better
  than chaining them: git merges the same change twice cleanly.
- after: the branch of the chunk this one needs, when it cannot be merged without it.

lr split --plan refuses a plan that leaves a change out, repeats one in a chunk that comes after
it, names a branch that exists (--force replaces it) or makes chunks depend on each other in a
circle. It never replaces the branch split, its base or a branch in use in a worktree. It
checks that all the changes together give the head back, and moves every branch at once, or none
when a chunk fails. It keeps the split: the branch's page shows it in a Split tab, made now when
the branch has no page yet. Once reviewers passed, each chunk shows its open remarks there.

Once the chunks pass their checks, before the pull requests are open:

  lr split --rate

writes the prompt of an agent that rates each chunk, so that the person merging it knows how much
care it needs, on three axes, each low, medium or high:

- blast_radius: how far can a fault reach?
- complexity: how hard is the change to get right? Its behaviour, not the number of lines.
- damage: how bad is a fault where it lands? Criticality, consequence, recovery.

The agent hands in a level for each axis, with why in a sentence or two and the code it is based
on (one to five ranges of lines, at the chunk's commit or before it), with:

  lr split --ratings FILE

Each chunk's entry names its commit, as the prompt lists it. lr refuses ratings that leave a
chunk or an axis out, give a level other than low, medium or high, cite code that is not there,
or name a chunk's commit the split no longer has (it was made again since), and records none of
them then. A split made again drops the ratings.

Once the pull requests are open:

  lr split --link split/parse-dates=https://github.com/o/r/pull/12 --link split/date-filter=…
  lr split --markdown --chunk split/date-filter

The first records each chunk's pull request; the second prints the split as a section of that
pull request's description, every pull request listed under the one it comes after, with its
ratings.
`;
