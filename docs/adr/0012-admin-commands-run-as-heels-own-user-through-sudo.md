# Admin commands run as heel's own user through sudo, and the person's process writes the person's files

Replaced in part by [0013](0013-sudo-heel-install-puts-one-heel-on-the-path.md): the heel the person types, and `heel update`.

2026-12-01, settled in the PR that adds it (#387, #388). Replaces the `heel-admin` shell function the docs had people add to `~/.zshrc`.

Where `sudo heel install` set heel up as its own user (`_heel` in `/var/heel` on macOS, `heel` in `/var/lib/heel` on Linux), there is one `heel`, and it knows which side a command is on (`src/cli/escalate/route.ts`, one table of every command):

- **Agent side** (`heel run`, help, `--version`) runs as whoever typed it, over HTTP with the agent's token.
- **Local** commands run as whoever typed them by design: `install` needs root, `update` updates the heel that typed it, `serve` is the process itself.
- **Admin** commands (`status`, `connect`, `user`, `agent`, `rules`, `logs`, `stop`, `tui`, plain `heel` and the rest) read heel's home or admin socket. Typed by anyone but heel's user, they run again as heel's user: `sudo -u _heel -- /usr/bin/env -i HEEL_HOME=… HOME=… PATH=… /opt/heel/bin/node /opt/heel/bin/heel <args>`, from `/`.
- **Service** commands (`start`, `restart`) ask launchd or systemd, as root through sudo, since that is what runs heel.

So every hint heel prints (`heel status`, `heel user enroll owner`) is right as written, and the person types one password.

What makes it safe to let the person's `heel`, which an agent running as the person can replace, start a process as heel's user:

- **sudo is the gate.** An agent has no terminal to type the password on; heel checks for one (`/dev/tty`) and refuses before running sudo, rather than hang on a prompt. heel passes `-k`, so sudo asks every time and leaves no cached login another program on the same terminal could reuse for any command. A process with the person's sudo password already owns their machine; that is outside what heel can defend.
- **What runs is root's, not the caller's.** Never `process.execPath` or `argv[1]`: always the Node and heel in `/opt/heel`. Before sudo runs, heel checks that both, their real paths (npm's `bin/heel` is a link) and every folder above them are root's and writable by no one else, then runs the real paths it checked, so no link is followed afterwards. If the check fails, it refuses and says to rerun `sudo heel install` (I-82).
- **Nothing of the caller's environment comes along.** `env -i` starts heel's user's process empty, whatever sudoers keeps, then sets heel's home and a PATH of root's folders. Only `TERM`, `NO_COLOR`, `LANG` and `LC_ALL` pass, and only with values that look like settings. sudo closes every file descriptor past stderr. The process starts in `/`, so paths a command reads (`--config`, `--openapi`, `rules test`'s file) are made absolute first, and a file heel's user couldn't open (a home folder closed to other users) is refused before the password.
- **Only a heel set up that way is reached.** A `HEEL_HOME` or `HEEL_CONFIG`, or a `--home` or `--config` flag, naming another place, heel's own user, and the container image (`HEEL_CONTAINER=1`) all run in place.

`heel agent add|rotate --client` and `heel agent revoke` touch the person's files: their app's MCP config and `HEEL_TOKEN` in Claude Code's settings. Those must never be written by heel's user (it would set up `_heel`'s app) or by root (sudo may keep the person's `HOME`, and root would follow any link an agent put there). So the command is split in two (`src/cli/agent-handoff.ts`): heel's side, as heel's user, issues the token and prints what changed as JSON (`--json`) on a pipe; the person's own process reads it and writes their app and settings. The person's settings token goes to heel's user only as its SHA-256 (`--held-token-hash`), so heel can say whose it is and clear it on rotate or revoke. `--client` refuses to run as root (I-83). The two halves are one heel talking to another, so heel checks before changing anything that `/opt/heel` holds the same version, and if an answer still can't be read, it prints it as it came, token and all, rather than lose a token that was already issued.

Turned down:

- **A `heel-admin` wrapper or alias.** Aliasing `heel` breaks agents' `heel run`; a second name makes every printed hint wrong until the person translates it.
- **A root-owned helper socket that checks the caller is an admin.** More code running as root, and a new protocol, for what sudo already does.
- **Re-running the caller's own heel as heel's user.** One `npm install -g` in a folder the person owns, and an agent's code runs as heel's user.
- **An extra file descriptor for the token.** sudo closes descriptors past stderr unless sudoers allows `closefrom_override`.
- **Writing the person's config from heel's user with `SUDO_USER`'s home.** It writes as the wrong user, through links the person's agents control.
- **Plain `heel` with no password, showing the address from an unauthenticated port.** When heel is down, an agent can answer on that port. Plain `heel` asks for the password like any admin view, and without a terminal says where heel runs, never "not set up".

How it is checked: `test/cli/escalate-route.test.ts` (the side of every listed command, the trust check), `test/cli/escalate-main.test.ts` (the exact sudo line and environment, refusals, plain `heel`, start and restart, and the real host's `/` and environment), and `test/cli/escalate-agent.test.ts`, which runs heel's user's half in-process against a real heel and shows only the person's process wrote their app and settings.
