# Skills are installed where every harness looks

`lr install-skills` copies the skills into two folders, under the home folder (`--global`, the default)
or the current folder (`--local`): `.claude/skills` for Claude Code (OpenCode and Cursor read it too),
and `.agents/skills`, the shared location of Codex, Gemini CLI, OpenCode, Cursor and others. The
targets are remembered so `lr self-update` reinstalls them; a target whose parent folder is gone is
skipped and forgotten rather than recreated. This replaced the earlier `--for <harness>` option, which now says what to use instead.
