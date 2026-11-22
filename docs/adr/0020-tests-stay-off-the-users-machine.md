# Tests stay off the user's machine

Tests never touch `~/.loopreview`, the network, GitHub or a real npm. The CLI and the server take
their dependencies as injectable options (CLI: home folder, server, npm exec, install folder, clock,
delivery delays; server: gh, delivery delays, the storage watch). `LR_HOME` points to a
temporary config, `LR_REGISTRY_URL` to a fake registry on 127.0.0.1, and gh and npm are replaced. A
global setup points `TMPDIR`/`TMP`/`TEMP` at one folder per run, deleted at the end, so the temporary
folders lr creates itself (`lr-notify-*`, `lr-pr-*`) do not pile up either.
