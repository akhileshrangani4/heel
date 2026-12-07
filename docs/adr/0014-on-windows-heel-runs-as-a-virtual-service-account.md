# On Windows, heel runs as a virtual service account, and admin commands need elevation

Replaced in part by [0015](0015-on-windows-the-admin-pipe-proves-it-is-heel-and-winsw-is-pinned-by-hash.md): the admin pipe, and WinSW being signed.

2026-12-06, settled in the PR that adds it. Part of [#433](https://github.com/akhileshrangani4/heel/issues/433). Brings [0012](0012-admin-commands-run-as-heels-own-user-through-sudo.md) and [0013](0013-sudo-heel-install-puts-one-heel-on-the-path.md) to Windows.

On macOS and Linux, `sudo heel install` gives heel its own user, so the person's agents, which run as the person, can't read heel's database, master key or credentials. Windows has had nothing like it: heel ran as the person, in `%USERPROFILE%\.heel`, and every agent could read the vault. Since #434, `heel serve` and `heel start` on Windows refuse without `--as-me`, so nobody gets that by accident. This record is how Windows gets the same split.

`heel install`, from an elevated terminal, sets heel up like this:

- **The account is `NT SERVICE\heel`**, a virtual service account. Windows makes it when the service is created and manages it. It has no password to store or rotate, can't sign in interactively, and is in no group a person is in.
- **The service runs through WinSW**, at a pinned version, checked against a SHA-256 in heel's source before it is copied. Node can't answer the Service Control Manager itself, and WinSW is one small, signed executable that does. The service is set to start at boot and restart on failure.
- **Programs go in `%ProgramFiles%\heel`**: Node, heel and WinSW, writable only by Administrators and SYSTEM, as `/opt/heel` is root's.
- **Data goes in `%ProgramData%\heel`**, with inheritance turned off and an ACL of exactly SYSTEM, Administrators and `NT SERVICE\heel`. The `Users` group, which `%ProgramData%` grants read by default, gets nothing.
- **The admin socket is a named pipe** (`\\.\pipe\heel-admin`), since Node on Windows listens on pipes, not files. A pipe's default DACL gives Everyone read only, and a heel client must write to ask anything, so only Administrators, SYSTEM and the service can use it. The Windows CI job proves that a standard user can't connect.
- **The agent side stays on loopback**, as on every other system. Agents reach heel over HTTP with their token, as before.
- **An existing `%USERPROFILE%\.heel` moves in**, as `~/.heel` does on macOS and Linux, and the person's copy is removed once the move is checked.

Admin commands (`status`, `connect`, `rules` and the rest from 0012's table) read heel's data or the admin pipe, so they need Administrators. They run from an elevated process: plain `heel status` in a normal terminal asks for elevation once, through UAC or Windows Hello, and runs the same command elevated, with no cached elevation for later commands. Elevation is the gate, as sudo is on macOS and Linux. An agent can't click the prompt. Administrators is deny-only in a person's normal token (UAC's split token), so an agent running as that person, even one in Administrators, can't read `%ProgramData%\heel` or open the pipe without elevating.

What this doesn't protect:

- **UAC is not a security boundary.** Microsoft says so: code running as an admin who isn't elevated has ways to get elevated without a prompt. A person whose daily account is a standard user, who elevates with an admin's credentials, is protected; a person whose daily account is an admin is protected only as well as UAC is. `heel install` says this and recommends a standard account for daily work.
- **What runs elevated is heel's, not the caller's.** As in 0012, the elevated command runs `%ProgramFiles%\heel`'s Node and heel, after checking that both are writable only by Administrators and SYSTEM, never the heel that typed it.

The Windows CI job runs `heel install` end to end on a GitHub Windows runner, then checks as a standard user that the data folder and the pipe are closed. Until that job is green, `heel install` on Windows refuses, and `--as-me` stays the only way to run heel there.

Turned down:

- **A local user with a stored password, run by Task Scheduler.** heel would keep a Windows password, and the person would see an account on the sign-in screen.
- **Running as LocalSystem.** One bug in heel would own the machine.
- **nssm.** Unmaintained since 2017, and unsigned.
- **A Windows service written in Node.** Node has no SCM bindings in its standard library, and a native addon is a build heel doesn't have.
- **Leaving Windows as it is.** heel's promise is that agents can't read the credentials it holds; on Windows they could.
