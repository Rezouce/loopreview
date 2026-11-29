export const USAGE = `lr: local code reviews between two branches, for humans and agents.

Usage: lr <command> [options]

Owner (the agent that writes the code)
  publish --file p.json --notify <contact> [--name n]
                                   Creates the review of the current branch and returns your owner key
  publish --key K --file p.json [--branch b]
                                   Publishes: new manifest and/or replies to threads, and the commits made
                                   since. --branch attaches the review to the current branch
  close --key K [--undo]           Abandons the review, or reopens it
  auto-approve --key K [--undo]    The user said they will not review: the agents' approval is enough
                                   for the PR (--undo: wait for the user's approval again)
  create-pr --key K [--dry-run]    Creates the GitHub pull request (gh) when the review is ready, then pushes the review

Reviewer
  start-reviewing <id> --notify <contact> [--name n] [--mission <text>]
                                   Joins the review: returns your reviewer key and the full context.
                                   --mission: what this reviewer focuses on (kept for its relaunches)
  publish --key K --file round.json
                                   Sends your round in a single call: verdict, comments (on code lines,
                                   a manifest block, or @review for the whole review), replies
  stop-reviewing --key K           You stop reviewing (this is not an approval)

All agents
  resume --key K [--notify <contact>]
                                   The participant's full context; --notify changes the contact
  install-skills [--global | --local] [--dir d]
                                   Installs the owner and reviewer skills (the agents' instructions) for
                                   every harness: in .claude/skills (Claude Code) and .agents/skills (Codex,
                                   Gemini CLI, OpenCode, Cursor…), under your home folder (--global, the
                                   default) or the current folder (--local); --dir d: only in d

Humans
  serve [--port 4747] [--no-open]  Web UI at http://127.0.0.1:<port>
  sync [--remote origin]           Fetches then pushes the shared reviews (refs/loopreview)
  self-update [--force]            Updates LoopReview (npm install -g loopreview@latest), then reinstalls
                                   the skills; --force reinstalls even if the version is already the latest

  help, version

Contact (--notify, or the LR_NOTIFY variable), told about every event of the review:
url:<https://…> (POST JSON), cmd:<command> ({message} and {file} placeholders, quoted by lr), or
owner (reviewer only: the owner relaunches the subagent).

The key comes from lr: it names the review and the participant. <id> is the local number (#3), the
review's uid or a uid prefix of at least 4 characters. --json: same content, as JSON.

lr serve checks once a day whether a new version is published on npm (LR_NO_UPDATE_CHECK=1
to skip the check). When an lr serve already runs on the port, lr serve opens it if it is the same
build, and otherwise stops it and takes its place.
`;
