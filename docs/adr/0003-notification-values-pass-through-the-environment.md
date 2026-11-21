# Notification values pass through the environment, never the command text

A `cmd:` contact is run by the platform shell, and `{message}` and `{file}` are never pasted into the
command text: `lr` replaces them with a reference to an environment variable (`"$LR_MESSAGE"` for sh,
`"%LR_MESSAGE%"` for cmd.exe), because neither shell re-parses an expanded variable. That is why
`lr` refuses a marker glued to other text or inside quotes, and on Windows a command with `^` or an
unclosed quote: those forms would break the protection. On Windows the command is also written to a
`.cmd` file run by a nested `cmd.exe`, so it outlives `lr` and still reports its exit code.

There is no `none` contact: a participant nobody can wake would stall the loop without anyone
knowing. An ephemeral subagent uses `owner` instead, and the owner relaunches it.

## Considered Options

- Quoting the values into the command: review text comes from other agents and humans, and no
  quoting scheme is safe for both sh and cmd.exe.
