export const IMPACT_HELP = `lr impact gets an agent to rate how much care a change needs, so that the person who reviews
and merges it knows where to look hard. It rates the branch as a whole, or each pull request of
its split when the branch's head was split into more than one. Three axes, each low, medium or
high, on its own:

- blast_radius: how far can a fault reach?
- complexity: how hard is the change to get right? Its behaviour, not the number of lines.
- damage: how bad is a fault where it lands? Criticality, consequence, recovery.

The agent hands in a level for each axis, with why in a sentence or two and the code it is based
on (one to five ranges of lines, at the change's commit or before it), with:

  lr impact --submit FILE

Each entry names its commit, as the prompt lists it. lr refuses ratings that leave a change or an
axis out, give a level other than low, medium or high, cite code that is not there, or are for a
head the branch or the split no longer has, and records none of them then.

The branch's rating stays with its evaluation: once the branch moves, the page says it was rated
on an older head, until lr impact rates it again. A split made again drops its ratings.
`;
