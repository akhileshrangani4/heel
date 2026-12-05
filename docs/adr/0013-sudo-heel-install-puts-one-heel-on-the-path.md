# sudo heel install puts one heel on the PATH, and that heel upgrades the install

2026-12-04, settled in the PR that adds it. Replaces two parts of [0012](0012-admin-commands-run-as-heels-own-user-through-sudo.md): `heel update` updating the heel that typed it, and the person's npm heel as the heel they type.

After 0012, a machine had two heels: root's in `/opt/heel`, which heel's user runs, and the person's npm heel, which they typed. Both had to move together, since the token handoff needs one version, so every upgrade meant `npm install -g` and then `sudo heel install`. And the heel the person typed their password into was one their agents could replace.

`sudo heel install` now writes `/usr/local/bin/heel` (`src/cli/install/launcher.ts`), on the default PATH of macOS and Linux, and in the `secure_path` Debian and Ubuntu give sudo:

```sh
#!/bin/sh
# heel's launcher, from sudo heel install: runs root's heel in /opt/heel.
exec /opt/heel/bin/node /opt/heel/bin/heel "$@"
```

- **A script, not a link.** `/opt/heel/bin/heel` starts with `#!/usr/bin/env node`, so a link would run whatever Node is first on the PATH: too old, or one an agent put there. The script runs root's Node by absolute path.
- **Root's alone, or nothing.** The script is root's, `755`. It is written beside itself (`heel.incoming`), made root's and renamed into place. Its folder and every folder above it must be root's with no write access for anyone else, and only a file of root's that starts with the launcher's mark counts as heel's own. Otherwise heel install refuses before changing anything (`launcher_folder_unsafe`, `launcher_taken`). A launcher of its own with other text, or others able to write it, is rewritten.
- **The heel on the PATH upgrades the install.** Run from `/opt/heel`, `sudo heel install` asks npm's registry for useheel's latest and installs it when it's newer. Only a plain `1.2.3` is used, since root's npm installs `useheel@<it>`. When npm can't say, the install keeps its version and heel says so. Any other heel installs its own version, which is how heel is set up from npm, but refuses to move `/opt/heel` back to an older one (`install_newer`) and names the heel to run.
- **The npm heel says which heel it is.** Run where the launcher is there, an admin or service command from an npm heel prints one line on stderr: which heel this is and how to remove it. heel install's closing screen says the same. Agent-side commands (`heel run`, help, `--version`) never do, so an agent's output stays clean. heel keeps no record of having said it: that would mean writing in the person's home.
- **Removing the npm heel** is `npm rm -g useheel`, except where npm's prefix is `/usr/local`. npm's uninstall deletes the package's bin paths without checking what they are, so it would delete the launcher. There it is `sudo rm -rf /usr/local/lib/node_modules/useheel`.
- **`heel update`** where heel runs as its own user points at `sudo heel install` and runs no npm. As the person, npm can't write `/opt/heel`; as root, it would read the caller's `.npmrc`. Typed from an npm heel, it names `/usr/local/bin/heel`, since `sudo heel` runs the first heel on the PATH, and says which heel this is.
- **The version check stays** as the safety net for the token handoff. A newer heel is told `sudo heel install`; an older one is told to use `/usr/local/bin/heel`.

Turned down:

- **A link from `/usr/local/bin/heel` to `/opt/heel/bin/heel`.** It runs the first Node on the PATH (above).
- **`/opt/heel/bin` on the PATH** (`/etc/paths.d` on macOS). It puts heel's Node, npm and cloudflared on everyone's PATH, ahead of nothing the person chose.
- **Skipping the launcher, with a warning, where `/usr/local/bin` isn't root's alone** (Homebrew on an Intel Mac). heel install would report success while the person still types their password into a heel their agents can replace. It refuses and says why, as it does for `/opt`.
- **Replacing npm's own link at `/usr/local/bin/heel`.** The next `npm rm -g useheel` would delete the launcher. heel install refuses and prints the two lines that remove the link and run the same heel by its real path.
- **A `--latest` flag, or always asking npm.** From the npm heel, the version to install is the one the person just installed, and the installer running is that version. A flag would be one more thing to remember on the only way to upgrade.

Known: an upgrade from the launcher runs the old heel's install plan against the new package. Install steps are idempotent, so the next `sudo heel install` brings anything new in.

How it is checked: `test/cli/install-launcher.test.ts` (I-85: the launcher's text, owner and mode, the refusals that change nothing, a rerun that changes nothing, a launcher put back without restarting heel), `test/cli/install-upgrade.test.ts` (npm's newest from the launcher, nothing but a plain release, no downgrade, the closing line and how to remove the npm heel), `test/cli/escalate-launcher.test.ts` (the line on stderr for admin commands only, and `heel update`), and `test/cli/escalate-agent.test.ts` (the version check's two fixes).
