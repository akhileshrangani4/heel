# Security

What heel protects (your credentials, and every call an agent makes), what it assumes, and how its sandbox and service definitions work.

```
            MCP ─┐                 ┌─▶ any MCP server
agent ──── HTTP ─┼──▶ heel ───────┼─▶ any HTTP API
            CLI ─┘     │           └─▶ any CLI (gh, gcloud, stripe, kubectl, ...)
                       ├─ allow
                       ├─ deny
                       └─ ask: a person approves with a passkey
```

heel is one process with two planes: the agent plane (port 7300), where agents call MCP, the HTTP proxy and `heel run`, and the human plane (port 7301), where people sign in and approve. Operators use the `heel` CLI over a local admin socket.

## Trust boundary

| heel assumes | Because |
| --- | --- |
| **heel holds every credential** | Each agent gets only its own heel token. That's how heel tells agents apart, pauses one and logs what each did. |
| **The agent can't reach heel's host** | Run heel as a separate server, container or user. An agent that can read heel's files can go around it. |
| **No other path to the same account** | A token you also gave the agent directly, or a client's own Gmail connector left connected, goes around heel. |
| **Down means denied** | If heel is down, every call fails until it's back. |

What the agent never gets: a credential, the reason a rule matched, or a way to approve anything. Only a person's passkey decides an approval, a rule change or a new connection.

## Credentials stay outside the sandbox

`heel run` and local MCP servers run in heel's sandbox (bubblewrap on Linux, Seatbelt on macOS) and reach the network only through heel's egress proxy. For `gh`, and for any CLI or local MCP server connected with `--credential-host`, heel keeps the credential on its side of that proxy:

- The program gets a random placeholder where it expects the credential (`GH_TOKEN`, the account's `--credential-env` variable, or npm's `_authToken`).
- For the credential hosts, the proxy opens TLS itself, with a certificate authority made for that one sandbox and host, and puts the real credential in the header only where the program sent the placeholder.
- So a gh extension, an npm script or the server itself can't read the credential and send it elsewhere. It can still use it against those hosts while the sandbox runs.

Name the hosts a program authenticates to with `--credential-host` (each also an `--egress` host) and how it sends the credential with `--credential-auth` (`bearer`, `basic` or `header:<Name>`):

```sh
printf %s "$ACME_TOKEN" | heel connect cli acme --as acme --bin /usr/local/bin/acme \
  --egress api.acme.example --credential-env ACME_TOKEN \
  --credential-host api.acme.example --credential-stdin
```

- **npm:** heel writes an npm config with the placeholder and its CA. On Linux, npm and Node must live under `/usr` (a distribution package or NodeSource, not nvm, volta or Homebrew). On macOS, Homebrew's npm and Node work.
- **A program that must hold the credential** (a key in a URL, say) can have it with `--credential-delivery env` instead of `--credential-host`. Anything that program runs can read it; heel warns at every start, and `heel account list` shows `env`. Not on macOS, where heel refuses it ([why](#the-sandbox-on-macos)).
- **Accounts from older versions** that put the credential in the environment are refused until you add `--credential-host` (better) or `--credential-delivery env` with `heel account set`. `heel account list` shows them as `refused`.

## How code mode runs

The agent's script runs in [Monty](https://github.com/pydantic/monty), a Python interpreter built for code a model wrote. It has no files, network, environment or clock, and can only call the functions heel gives it. Each call leaves the script, goes through your rules like any other call, and only an allowed result goes back in. The script never holds a credential.

- **On Linux with bubblewrap, and on macOS,** each script runs in its own `heel codemode-worker` in the sandbox, with no network and only heel's install readable.
- **Everywhere else** (Windows, a container without the options below, or a Mac whose sandbox fails its startup check), scripts run on a `heel codemode-host` helper, one per agent, a few at a time (one per 2 GB of memory, 2 to 8). It runs Monty compiled to WebAssembly under Node's permission model: no files beyond heel's install, no network, no programs. On macOS it also runs inside Seatbelt. Every script gets a fresh worker, with capped values, output and time.

**Requirements for the Linux sandbox:** install `bubblewrap` and `util-linux`. macOS needs nothing extra. In Docker, start heel with `--security-opt seccomp=unconfined --security-opt systempaths=unconfined` on a kernel that allows unprivileged user namespaces. Those loosen the container's own isolation, not the sandbox's. Without them, `heel run` and local MCP servers are unavailable, and code mode uses the helper.

## The sandbox on macOS

On a Mac, heel uses Seatbelt, the sandbox built into macOS (`/usr/bin/sandbox-exec`), instead of bubblewrap.

**Run heel as its own macOS user, not as you.** Seatbelt can't stop a sandboxed program from reading the command line and environment of every other program running as the same user. If heel runs as the person logged in at the Mac, that's your terminals and apps, with any API keys or tokens in their environment. heel warns about this at startup and in `heel status` when it runs as the logged-in user. `sudo heel install` sets that up ([run heel as its own user](running.md#run-heel-as-its-own-user)). The rest of this section holds either way.

A sandboxed program:

- reads only the system, its own binary and libraries, the paths you mount, and the agent's workdir. Of Homebrew (`/opt/homebrew`, or `/usr/local` on an Intel Mac) it reads only programs and libraries, not `etc` or `var`, where services keep their configs and data. Anything else, including your home folder, looks like it doesn't exist.
- can't read heel's own files: its home, and the database, master key (`vault.key_file`) and every secret file `heel.yaml` names, wherever they are. They are blocked even if a mount would cover them, and however the path's letters are cased (a Mac's disk ignores case, and so does heel's check). A database that is a symlink has its `-wal` and `-shm` files blocked beside the file it points to.
- writes only to the agent's workdir and a private home and temp folder of its own.
- reaches the network only through heel's egress proxy, on the one port on `127.0.0.1` its sandbox may connect to. A program that ignores the proxy has no route out.
- can't use the keychain, start other apps or background jobs, or ask macOS's certificate service (`trustd`) to check a certificate, which would fetch any URL the certificate names from outside the sandbox. Programs check TLS against a CA bundle heel writes for them instead. A program that can only check certificates through macOS itself (a Swift tool using URLSession) may fail its TLS checks.
- never gets a credential in its environment. Connect CLIs and local MCP servers with `--credential-host` so heel adds the credential at its proxy (gh does this by default). `--credential-delivery env` is refused on macOS when you connect or set an account, and an older account set to it is refused before any call is approved.

heel checks this at startup. It runs real sandboxes that must fail to read a file beside the workdir, to connect to a port heel opens (on `127.0.0.1` and `[::1]`), and to make `trustd` fetch from that port. If any of them succeeds, or a trial didn't get as far as trying, the sandbox stays off.

What's weaker than on Linux:

- **No memory or process limits.** macOS doesn't enforce them for one program, so only the time and output limits apply.
- **Stray processes.** heel kills the program's whole process group when it ends or passes a limit, but a program can leave that group (with `setsid`) and keep running.
- **Other programs are visible.** A sandboxed program can read the command line and environment of any other program running as heel's user, heel's own included (macOS hides only its own apps). Run as you, that's every program you run (above). Removing a variable after start doesn't help: macOS returns the environment a program started with. That's why credentials never go in a sandboxed program's environment, and why heel turns its sandbox off while its own environment holds one of its secrets: `HEEL_MASTER_KEY`, `HEEL_DRAFTING_API_KEY`, `HEEL_TYPESAFE_API_KEY`, `HEEL_OIDC_CLIENT_SECRET`, `HEEL_GOOGLE_CLIENT_SECRET`, `HEEL_MICROSOFT_CLIENT_SECRET`, `HEEL_SMTP_PASSWORD`, `HEEL_SLACK_TOKEN` or `HEEL_SIEM_TOKEN`. The startup log and `heel status` name the variable and the file setting to use instead (`vault.key_file` for the master key).
- **The proxy port is on your Mac's loopback.** Each sandbox may connect only to its own proxy's port, but a program outside any sandbox can connect to any of them. Most get nothing they couldn't do anyway: tunnels only to the allowlisted hosts. A program that also knows a sandbox's placeholder gets heel to add the real credential to its requests to that account's credential hosts, for as long as that sandbox runs, which for a local MCP server is as long as heel runs it. The placeholder sits in the sandboxed program's environment, which any program running as heel's user can read (above). So **run heel as its own macOS user**: then only heel and its sandboxes run as that user, and a sandbox can't reach another sandbox's port.
- **Apple has deprecated `sandbox-exec`'s command line,** though macOS still uses Seatbelt itself. If a macOS update breaks it, heel's startup check fails and `heel run` and local MCP servers turn off rather than run without a sandbox.

## Definitions

heel ships definitions for Gmail, Outlook, Google Calendar, GitHub, Slack, Linear, Notion and Stripe: code that says, for each tool, what a call means. That's what lets rules say what you mean.

| Part | What it does | What it gives your rules |
| --- | --- | --- |
| `args` | A strict schema; anything else is refused before rules run. | Rules match what will actually be sent. |
| `readOnly` | Whether the tool can change anything. | `kind: read` or `kind: write`. |
| `prepare` | Runs before any rule; can read from the service and names the call. | An `action` shared across services (`email.send`) and fields like `recipients` or `repo`. A failed read denies the call. |
| `persistence` | Marks calls that outlive heel (forwarding rules, webhooks, deploy keys). | Only a rule that names the call can allow it. |
| `run` | Sends the call with the credential heel holds. | The agent never sees the credential. |
| `show` | Shapes what comes back. | Hidden mail never reaches the agent. |

A raw MCP server behind heel still gets approvals, pause, audit and counts, but rules can only match its `tool` and `args` as the agent sent them: no `kind: read`, no checks against the service, no hiding, and the approver reads JSON instead of a sentence. For your own HTTP API, `x-heel-action` and `x-heel-kind` in an OpenAPI file get you most of a definition without code ([Connect accounts](connect.md)).

A built-in is a folder under [`src/definitions/`](../src/definitions/) with a `definition.ts`, a small API client and tests. Notion's is about 400 lines and a good one to copy. [CONTRIBUTING](../CONTRIBUTING.md) has how to build and test heel.

## For teams

- **Admins set the ceiling.** Organization rules are checked first and can only deny or ask, so no personal rule or approval loosens them.
- **Owners approve.** Each account names its approver, so requests go to the person who owns it.
- **Everything is logged:** agent, run, arguments, the deciding rule or approval, and who approved. Admins can export it.
- **Your identity provider** handles sign-in and groups.
