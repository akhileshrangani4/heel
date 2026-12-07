# On Windows, admin commands elevate in a window of their own, and heel.cmd goes on the machine's PATH

2026-12-06, settled in the PR that adds it. Part of [#433](https://github.com/akhileshrangani4/heel/issues/433). Says how [0014](0014-on-windows-heel-runs-as-a-virtual-service-account.md)'s "admin commands need elevation" works. It brings [0012](0012-admin-commands-run-as-heels-own-user-through-sudo.md) and [0013](0013-sudo-heel-install-puts-one-heel-on-the-path.md) to Windows.

After `heel install`, heel's data and admin pipe are open only to Administrators. So, as with sudo on macOS and Linux, a person types `heel status` in an ordinary terminal and heel does the rest:

- **Typed outside an elevated terminal,** an admin or service command asks Windows to run it again elevated. Windows shows its own prompt. The command runs the install's `node.exe` and `heel.js` in `%ProgramFiles%\heel`, never the heel that was typed. It runs as `heel elevated -- <command>`, in a window of its own, which waits for Enter so the output can be read. The exit code comes back to the terminal it was typed in.
- **Before it asks,** heel reads the owner and access list of `%ProgramFiles%\heel` and of every folder down to `node.exe` and `heel.js`. Only SYSTEM, Administrators and TrustedInstaller may own or change them. Otherwise heel refuses and says to run `heel install` again. Program Files and ProgramData come from the registry, not from the caller's environment. The PowerShell heel runs gets only Windows' own folders in its environment.
- **With no terminal,** as in an agent's shell, heel raises no prompt and runs nothing, so an agent can't put a prompt in front of the person that looks like one they asked for.
- **From an elevated terminal,** heel finds the install's data without `HEEL_HOME`. `start`, `stop` and `restart` ask the service through `sc.exe`.
- **`heel install`** from an ordinary terminal elevates itself the same way.
- **`%ProgramFiles%\heel\bin\heel.cmd` goes on the machine's PATH.** It runs the install's Node and heel by absolute path. The machine's PATH comes before each person's own, so it wins over an npm `heel` in `AppData`. The PATH is kept as an expandable string, and open programs are told it changed, so new terminals see it.

Turned down:

- **Output back in the same terminal.** Windows' own `sudo` has an inline mode that does this, but Microsoft warns that in that mode unelevated processes can drive the elevated one, and an agent is an unelevated process. Doing the same with a pipe between the two processes would be heel building that risk itself.
- **Elevation that lasts across commands.** Each command asks, as each sudo does in 0012.

What this doesn't change: UAC is still not a security boundary (0014). `heel agent add --client` in the elevated window writes the client's settings as the account that elevated. Where that is a different account from the person's (a standard user elevating with an admin's password), add the agent without `--client` and paste the token. The prompt itself isn't tested in CI, since a runner has no one to click it. CI checks everything around it: the PATH, an elevated terminal, the service, and no prompt without a terminal.
