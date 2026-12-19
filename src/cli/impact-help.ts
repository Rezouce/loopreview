export const IMPACT_HELP = `lr impact gets an agent to rate how much care a change needs, so that the person who reviews
and merges it knows where to look hard. It rates the branch as a whole, or each pull request of
its split when the branch's head was split into more than one. Three axes, each low, medium or
high, on its own:

- blast_radius: local, one impaired feature, or one fault preventing several independent tasks.
- complexity: direct, separate cases, or interacting rules that can fail in combination.
- damage: minor inconvenience, a blocked or incorrect operation that a fix restores, or severe
  harm such as a security breach, critical outage or loss of valuable data that is hard to recover.

For high, explain what the diff introduces that makes the failure credible. An imagined edit
such as reversing a condition or removing a working guard cannot justify high. Keep the lower
level when the code does not establish the higher one. Repeated wording problems stay low when
tasks still work. For lost data, consider what copies remain and what recovery costs.

lr includes the base's AGENTS.md and CLAUDE.md from the root and folders the change touches.
An explicitly permitted compatibility break alone does not raise a level. Failures on supported
inputs and unintended loss still count.

Each entry gives focus (one check and its expected outcome), then why and code for each axis.
Every high also needs a distinct scenario naming a trigger and its consequence. Cite one to five
ranges of lines per axis at the change's commit or before it. Open an axis to see the code.
The agent hands in the ratings with:

  lr impact --submit FILE

Each entry names its commit, as the prompt lists it. lr refuses ratings that leave a change or an
axis out, give a level other than low, medium or high, cite code that is not there, or are for a
head the branch or the split no longer has, and records none of them then.

The branch's rating stays with its evaluation: once the branch moves, the page says it was rated
on an older head, until lr impact rates it again. A split made again drops its ratings.
`;
