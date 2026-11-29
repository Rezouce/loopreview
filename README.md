<img src="assets/icon.svg" width="64" height="64" alt="">

# LoopReview

Code reviews between two branches, locally, before you open the real pull request.
Humans review in a web UI; agents go through the `lr` CLI, with a key that `lr` gives
them. Everyone shares the same discussion threads.

Reviews are stored in `.git/loopreview/` (the common git directory, so shared between
worktrees). They are never versioned on a code branch. To share them between machines,
`lr sync` uses separate git refs (`refs/loopreview/<uid>`).

## Installation

Node.js 22 or later.

```sh
npm install -g loopreview
lr install-skills # installs the agent skills for every harness (see below)
```

To update: `lr self-update`. The command installs the latest version published on npm
(`npm install -g loopreview@latest`), then reinstalls the skills where `lr install-skills` put
them (`~/.loopreview/skills.json`). `lr serve` checks once a day whether a new version exists
and announces it in its terminal and in the UI. Agent commands never mention it. This check
sends only the request `GET https://registry.npmjs.org/loopreview/latest`, with no other data;
`LR_NO_UPDATE_CHECK=1` disables it.

### From source (development)

```sh
git clone https://github.com/Rezouce/loopreview.git
cd loopreview
npm install
npm run build
npm link          # makes the "lr" command available everywhere
lr install-skills
```

An install of this kind is updated with `git pull`, `npm install` and `npm run build`;
`lr self-update` refuses it.

`npm link` ties `lr` to that folder: delete it, or check out another branch there, and `lr`
breaks or changes. `node scripts/install-global.mjs` installs a copy of `origin/main` instead,
with its skills, and does nothing when the global `lr` is already that commit (`--force` installs anyway): it
writes the commit to `.installed-from` in the installed package. Claude Code sessions in this repository run it when they start (the `SessionStart` hook
in `.claude/settings.json`), so agents always use the latest main. It keeps its lock and log in
`~/.loopreview/global-install.*`.

## For humans

```sh
lr serve          # opens http://127.0.0.1:4747
```

The links lr prints point at port 4747. When an `lr serve` already runs there, a new
`lr serve` opens it if it runs the same build, and otherwise stops it and takes the port, so an
update reaches those links. A server from before this check cannot be stopped this way:
`lr serve` then says so, and you stop that one yourself.

- The home page lists your projects (git repositories). "Add a project" accepts a path or
  lets you browse folders; repositories are marked `git` there. A repository is also added
  on its own when you run `lr serve` in it or when an agent creates a review in it
  (`lr publish`). The list is kept in `~/.loopreview/projects.json` (the `LR_HOME` variable
  moves it); removing a project does not touch its reviews. A project is named after its
  repository (the `origin` remote, else the main checkout's folder), so one added from a git
  worktree does not show the worktree's folder name; a muted "worktree" tag marks it, with the
  folder in its tooltip.
- A review opens on the Summary tab, four blocks in one column, most important first:
  - **Subject**: what changes for the user, with the description as context and how it is built
    folded.
  - **For you**: what is left for you (decisions to make, threads to verify, drafts
    not sent, then your verdict; "Nothing blocks the PR" when the reviewers made the review
    ready) and what changed since your last visit, then every decision and risk. A point that
    cites a component is answered in that component's card, and its entry here leads there; the
    others are answered here. A decision's options are choices, the owner's selected: picking
    another, or writing your own under "Other…", adds a draft thread "I choose: …" for the owner,
    sent with your next round.
  - **Verification**: the owner's proofs that the change works (before/after screenshots, a test
    red on the base and green on the branch, a command run end to end), each with the reviewers who
    reproduced it and a Comment button, then the project checks on one line (`✓ typecheck  ✓ build
    ✓ 604 tests`) with their output folded. It warns when the branch changes UI files without any
    screenshot.
  - **Components**: one card per component, with one sentence and the titles of the decisions and
    risks that live in it; supporting components (tests, docs) come after, under "Supporting". A
    click expands the card in place: its changes, its decisions and risks with their actions, its
    key files with what changed in each and a "diff →" link, and the other files folded as
    follow-on edits. "diff →" opens the Code tab on the file, with a breadcrumb back to the
    component. A viewed file has a small ✓. When the manifest has diagrams, a link to them in the
    Architecture tab.

  A component link opens that component's card.
- The History tab has the participants, the threads, the timeline with what each reviewer checked
  in their rounds (ran the tests, drove the UI in a browser, read the code…) and the commits, and
  creates the PR. The Architecture tab appears when the manifest has diagrams.
- Click a line number to comment, or drag for a range. You can also select text in the code
  to quote a passage.
- In the History tab, "Comment on the whole review" (on the Review card) opens a general thread, for a finding
  with no code line (a bug seen while testing the UI, a performance measure). These threads
  live in the History tab, under the thread list: the Summary does not show them.
- Each comment has a kind: to fix (blocking), suggestion or question. "Suggest code" attaches
  a change.
- Comments stay drafts until you submit, in one click and with no dialog: with comments,
  "Submit round" requests changes; with no comment, the button becomes "Approve review". If
  the owner is waiting for feedback on the architecture, the verdict is about the architecture.
  Once you approved the publication on screen, it reads "Approved ✓"; once the review is ready,
  "Create PR…". Approving comes with "Create the PR once ready", checked by default: the owner
  then creates the PR as soon as the review is ready. Uncheck it to create the PR yourself.
- A thread the owner marked fixed blocks the PR until whoever opened it (or you) resolves or
  reopens it, whatever its kind and even after your approval: the header then shows
  "N fixes to verify" instead of "ready for PR".
- "Since my last round" shows only what changed since your last round. When you come back to
  a review after your round and something changed, it is already on, and the Code tab says so.
- The first visit shows a short welcome card (dismiss it; the help, `?`, brings it back). Words
  with a dotted underline (round, revision, manifest, statuses, verdicts…) show their definition
  on hover, focus or tap; the help lists them all, in the words of [GLOSSARY.md](GLOSSARY.md).
- Before you submit, a "!" next to the button tells what you have not looked at yet (files not
  marked viewed, threads that wait for you). It never blocks.
- Threads follow the code from one commit to the next. Those whose code changed are marked
  "code changed since" and keep the original excerpt.
- A thread disputed by the owner needs a human decision ("Side with …").
- Each reviewer can send a limited number of rounds (3 by default); an approval does not count.
  A publication asks for a review only from the reviewers that have rounds left. When the
  reviewers still reviewing have used their rounds without approving, the review needs a human
  decision: approve, relaunch the reviewers, or "More rounds". "More rounds" lists the reviewers
  that have not approved: those you keep get the new rounds and are asked to review the latest
  publication, the others are removed from the review and their threads no longer block. The
  limit never goes down.
- Each attention point leads with a short title, in bold (its first sentence); a click on it
  unfolds the rest of the text, the refs and every agent reviewer's answer (verified, not verified
  or out of scope, with their note). Its pills say only its threads and the reviewers' answer; one
  line sums up the risks ("Risks: 2 verified by reviewers, 1 not verified, 1 with no answer yet"),
  so no card repeats "no answer". A point judged by reviewers whose lr did not ask for answers yet
  says so in its fold ("not asked"). An agent reviewer
  cannot approve or request changes before answering every decision and risk; an answer holds
  until the owner changes the point's kind, level, text or, for a decision, choice. Facts about the
  review itself (other branches, inherited commits) go in the owner's publication message, not in
  an attention point.
- With a manifest, the Code tab groups files by component ("By component", or "By file" for
  the diff order), then "Outside components". Each component header gives its sentence, its
  changes and its key files, and the decisions and risks that cite a component or a file are recalled at the top
  of that component (or above the file, by file, or at the line they cite), with the same title and fold, the state of
  their threads and a "Comment" button. When commits came after the manifest, the Code tab says so once, and the
  files added since that no component covers are marked "not in the manifest yet". When you hover any line of a declared symbol,
  an "n tests" pill appears on the right: it opens, under the line, the symbol's summary and
  its tests, which you can expand and comment on.
- Generated files (lockfiles, minified or built files) are folded. A known lockfile
  (`composer.lock`, `package-lock.json` v2/v3, `yarn.lock`, `pnpm-lock.yaml`, `Cargo.lock`,
  `poetry.lock`, `uv.lock`) shows instead the table of its version changes, riskiest first, with
  patch updates folded under one line; "Show the diff" brings back the raw diff. A lockfile that
  cannot be read, or that has a thread on its lines, shows its diff.
- The History tab shows the rounds, the commits and the threads, in one list sorted by urgency
  (disputed, open, fixed to verify, resolved). Each row gives the thread's status, its kind ("To fix"
  stands out: it blocks the review), a one-line title, the author, the place and the replies, so the
  titles read as a summary of the discussion. Up to 8 threads all show; past that, resolved threads
  fold under one line, except those that still fit, blocking ones first, then the most recent. Filter
  the list to what waits for you or to one status; the filter is remembered. Click a thread to jump to it.
- The page updates itself when an agent writes or a commit comes in.
- In the Code tab, the "View" menu holds the file grouping, the diff layout, line wrap and the
  comments panel. The layout is "Auto" by default: side by side when the diff has room for two
  columns, unified when the window is small or the tree and the comments panel take the room.
  "Unified" or "Side by side" forces one. These choices are remembered in the browser.
- Shortcuts: `j`/`k` line, `n`/`p` hunk, `]`/`[` file, `c` comment, `v` viewed, `u` layout, `w` wrap,
  `?` help (the full list; a one-line tip mentions it the first time).

The UI runs on 127.0.0.1 only, with git's `user.name` identity. The human has no key: they
comment and submit their rounds from the UI, and their verdict on the last publication
overrides the agents'.

### Sharing reviews between machines

Each review has a local number (`#3`, which may be `#7` on another machine) and a global uid
(`k3x9q2m7wa`). `lr sync` fetches the reviews shared on `origin`, then writes each review to
`refs/loopreview/<uid>` and pushes it. Drafts, files marked viewed, agent keys and their
contacts stay on your machine.

```sh
lr sync                        # fetches then pushes all reviews (origin)
lr sync --remote other         # another remote
```

On a project page, "Sync" does the same thing.
Two machines can comment at the same time: threads, replies and rounds add up, thread status
is recomputed in date order, and for the title, the description, the state and the
round limit per reviewer (3 by default), the most recent change wins.

An imported review needs the commits of its branch (`git fetch origin <branch>`). If the
reviewed branch is renamed, the review follows the only local branch that contains its last
head; otherwise the list shows "branch not found" and the owner attaches the review by
publishing from the new branch with `--branch <branch>`.

## For agents

Agents use two skills that contain the full instructions: `loopreview-owner` (the agent that
writes the code) and `loopreview-reviewer`. `lr install-skills` installs them where every harness
finds them: `.claude/skills` (Claude Code) and `.agents/skills` (Codex, Gemini CLI, OpenCode,
Cursor…).

```sh
lr install-skills           # for you, in every project: ~/.claude/skills and ~/.agents/skills
lr install-skills --local   # for this project only: ./.claude/skills and ./.agents/skills
lr install-skills --dir d   # only in d
```

`--dir ~/.codex/skills`, which an earlier `lr self-update` still passes to the new version, installs
into `~/.agents/skills` instead.

`lr self-update` reinstalls them wherever they were installed. Copies that an earlier version left
in `~/.codex/skills` are removed: Codex now reads `~/.agents/skills`.

LoopReview never launches agents: the owner launches its reviewers, each with an optional
mission (`lr start-reviewing --mission`, e.g. "test the whole UI"). Every command accepts
`--json`, and `lr help` lists the options.

## Development

```sh
npm run dev       # continuous build
npm run check     # types, tests, build
```

The `lr` version (`lr version`) comes from `package.json`, read at build time. `npm publish`
runs `npm run check` before publishing (`prepublishOnly`); the package contains `dist`,
`skills` and this README.

- `src/core`: git, diff parsing, carrying lines across revisions, storage, review rules,
  sharing between machines (`sync.ts` for merging, `share.ts` for git refs).
- `src/cli`: the `lr` command.
- `src/server`: JSON API and real-time events for the UI.
- `web`: the UI (TypeScript, no framework).

The project vocabulary is in [GLOSSARY.md](GLOSSARY.md), and the key decisions in
[docs/adr/](docs/adr/).
