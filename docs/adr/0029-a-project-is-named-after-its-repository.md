# A project is named after its repository

A project took the name of the folder it was added from. Agents often work in git worktrees that
their harness creates under generated names, so a project added from one (by `lr serve` or
`lr publish` run there) showed `t3-8ff4d699-3c9d5169228c990b` in the project list and in the review
header. That name tells a human nothing: the repository was `loopreview`.

The name a human sees now comes from the repository, by a pure function (`projectName` in
`src/core/projects.ts`):

1. The repository name of the `origin` remote: the last segment of its URL, without `.git`
   (`git@github.com:Rezouce/loopreview.git`, `https://github.com/Rezouce/loopreview`, a local path).
2. Else the folder of the main checkout: the parent of the common git directory when it is `.git`,
   the common git directory without `.git` for a bare repository, the folder itself for a main
   checkout whose git directory lives elsewhere.
3. Else the folder the project was added from.

The remote comes first because it is the repository's own name: the same on every machine and in
every clone, which matters once reviews are shared with `lr sync`, while the main checkout's folder is
whatever someone named it locally (here `localreview`). The folder still names a repository with no
remote.

The name is computed each time the projects are listed (two git calls per project), not stored:
projects registered before this change get the better name without being added again, and a renamed
remote shows up on the next listing. `projects.json` keeps its entries as they were; a new project
stores the new name, which only serves when its folder is gone. The path and the project id (from
the common git directory) do not change.

A project checked out in a linked worktree also carries that worktree's folder. The UI shows a muted
"worktree" tag next to the name, with the folder in its tooltip, on the project card, the project page
and the review header (hidden on a narrow review header, like the name). The tag says why the path
is not the main checkout's.

Two projects can now share a name: separate clones of one repository (a fork, a second clone for
parallel work) both take the remote's name, where their folders used to tell them apart. The card
shows the path, so it stays clear. Where only the name is shown (the project switcher, the review
header, the browser tab title, the remove confirmation), a name that another listed project also has
is followed by the project's folder: `loopreview (app-fork)`. A name nobody else has stays alone.
