# A CLI runs outside the sandbox only when its owner chooses

2026-11-29, Avi.

`heel run` and local MCP servers (`heel connect --command`) run in a bubblewrap sandbox, which needs Linux. On a Mac, connecting them is refused (#336, #349). People run heel on a Mac mini and want `gh` through it. So heel can run a CLI account or a local MCP server outside the sandbox, but only when its owner says so for that account: `heel connect cli gh … --no-sandbox`, or `heel connect mcp … --command … --no-sandbox`.

Outside the sandbox the program runs as heel's own user. It can read heel's files, including the vault database and the master key, so a command that misbehaves, or one an agent shapes, could read every credential heel holds. That is the cost, and heel says it every time:

- **When connecting**, heel prints `<alias> runs outside the sandbox. It can read heel's files, including the vault, and it gets its credential itself.` before it confirms. Where the sandbox can't run, the refusal for an account without the flag names `--no-sandbox` and the same cost.
- **Wherever the account is listed**: `heel account list` (a `sandbox` column, `env` in its `credential` column, and `outsideSandbox` in `--json`), `heel status` (a line per account), `heel tui` and the Connections page (a note under the account). heel also logs a warning for it at every start.

What stays the same: rules decide every call, with the same arguments, approvals, counts, hard denies and audit rows. heel runs the binary the owner named, never one from PATH, without a shell, in the directory the agent's work roots allow, with an environment heel builds (nothing of heel's own), a private `HOME` and `TMPDIR`, the wall-time and output limits, and every credential value scrubbed from the output.

What changes for such an account:

- **No filesystem confinement.** The program can read anything heel's user can, and write outside its work root.
- **No egress allowlist.** Nothing forces the program through heel's egress proxy, so `--egress` is stored but not enforced.
- **The program holds the credential.** heel's proxy can't add it on the wire: the program can skip the proxy, and some TLS stacks ignore the CA heel would point them at (Go's on macOS ignores `SSL_CERT_FILE`, checked by hand, so `gh` would fail). So the placeholder becomes the credential itself, read once as the program starts. I-75 still holds for every sandboxed account; this account isn't one.
- **A pause stops the next command, not one already running.** In the sandbox, heel's proxy asks before each request; outside, the program already has the credential.
- **No memory or process-count limits** (prlimit is Linux only), and no network or PID namespace. If heel itself crashes, a program it started outside the sandbox keeps running until it ends.
- **npm with `--credential-host` is refused**: heel gives npm its token in a config file that only the sandbox has.

Invariant I-77 holds this: an account runs outside the sandbox only when its owner connected it with `--no-sandbox`, and it is marked wherever it is listed. The choice is made only at `heel connect` on heel's admin socket. Agents can't make it: `heel_request_connection` and the web app never connect a CLI or a local server, and `heel account set` keeps the setting as it is.

Turned down:

- Falling back to running outside the sandbox when it can't run. The owner would never have chosen the risk, and a host change (a Docker option dropped, a kernel update) would silently remove the boundary.
- A heel-wide switch. The cost is per program; an owner who trusts `gh` hasn't said anything about a local MCP server they try next week.
- Keeping the proxy and placeholder outside the sandbox through a loopback port. It doesn't work for `gh` on a Mac, and on a shared machine any local user could reach that port.
- macOS's Seatbelt around the CLI. It wraps code mode's helper, which runs no programs; making it work for arbitrary CLIs (their libraries, keychain, config) is a separate project.
