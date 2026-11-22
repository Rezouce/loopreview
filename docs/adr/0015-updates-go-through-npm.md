# Update checks are quiet, and self-update goes through npm

Only `lr serve` checks for a new version, at most once every 24 h (cached in `~/.loopreview/update.json`),
with a generic User-Agent and nothing but the request. A failure shows nothing and waits another 24 h.
Agent commands never mention updates, since their output is read by agents. `LR_NO_UPDATE_CHECK`
turns the check off.

`lr self-update` asks npm itself for the latest version (`npm view`) so it uses the same registry,
proxy and authentication as the install that follows. It updates only a global install; a clone or a
project's `node_modules` is left alone. After the install it runs the new binary (the code in memory
is the old version) to reinstall the skills, and does not report success unless that binary reports
the new version. On Windows `npm.cmd` only runs through the shell, which Node does not quote, so every
argument must match a closed list of characters.
