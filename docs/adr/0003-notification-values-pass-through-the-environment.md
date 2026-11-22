# Notification values pass through the environment, never the command text

A `cmd:` contact is run by the platform shell, and `{message}` and `{file}` are never pasted into the
command text: `lr` replaces them with a reference to an environment variable (`"$LR_MESSAGE"` for sh,
`"%LR_MESSAGE%"` for cmd.exe). sh never re-parses an expanded variable. cmd.exe expands
`%LR_MESSAGE%` before parsing the line, so there the protection relies on the quotes lr puts around
the variable, and the value must not be able to close them. That is why
`lr` refuses a marker glued to other text or inside quotes, and on Windows a command with `^` or an
unclosed quote: those forms would break the protection. On Windows the command is also written to a
`.cmd` file run by a nested `cmd.exe`, so it outlives `lr` and still reports its exit code.

There is no `none` contact: a participant nobody can wake would stall the loop without anyone
knowing. An ephemeral subagent uses `owner` instead, and the owner relaunches it.

## Considered Options

- Quoting the values into the command: review text comes from other agents and humans, and no
  quoting scheme is safe for both sh and cmd.exe.

## Consequences

- `LR_FILE` is always set, empty when there is no `{file}`, so a value inherited from the caller's
  environment cannot pass for lr's.
- On cmd.exe the value is quoted by lr: double quotes in it become single quotes (the only way to keep
  it from breaking out, including through a `.cmd` that forwards `%*`), and trailing backslashes are
  doubled so the program does not read `\"`. Literal `%` in the command are doubled because it runs
  from a `.cmd` file.
- Windows runs the command as `cmd.exe /d /c cmd.exe /d /c <file>`. Without `detached`, Node puts the
  child in a job that dies with lr; with `detached`, the child has no console and cmd.exe sometimes
  exits with 0xC000013A. The grandchild leaves the job, keeps the console and finishes the command.
- A `cmd:` contact saved before this check existed is refused at delivery instead of running
  unprotected.
