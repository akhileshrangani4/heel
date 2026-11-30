# The sandbox on macOS is Seatbelt

2026-11-30, settled in the PR that adds it. Replaces turning `heel run` off on a Mac and pointing to Docker (#336, #349), and the `--no-sandbox` opt-in (#356), which was closed for this.

On macOS, heel's sandbox runner (`heel run`, local MCP servers and code mode's worker) runs each program under Apple's Seatbelt through `/usr/bin/sandbox-exec`, with a profile heel writes for that one run. Nothing ever runs unsandboxed: if the boot probe can't prove Seatbelt works, those features turn off, as they do on a Linux host without bubblewrap.

What the profile does (`src/runner/seatbelt-profile.ts`, planned by `planSeatbelt` next to bwrap's `planSandbox`):

- **Deny by default.** Reads are allowed for the system (`/usr`, `/bin`, `/sbin`, `/System`, TLS roots, time zones), the developer tools Apple's `/usr/bin/git` shim runs from, the binary at its path and real path, Homebrew's `bin`, `opt`, `Cellar` and `lib` (and `/opt/homebrew/bin` leads `PATH`, so `#!/usr/bin/env node` scripts such as npm find their Node), a Node build's prefix and OpenSSL config, the spec's read-only paths, and the run's own files. Writes only to the work root and a private HOME and TMPDIR. Anything else reads as missing (`ENOENT`, through Seatbelt's `with errno`), the way an unmounted path looks under bwrap, so a program probing up the tree for a config file carries on instead of failing.
- **heel's home is denied last,** including stat, so no grant can cover it; `probeSandbox({ protect: [home] })` passes it in. The plan refuses a work root, read-only path or library root that contains it. A local MCP server's work root sits inside the home, so it is granted after that deny, with only the directories leading to it.
- **Network:** one outbound TCP target, heel's egress proxy on a fresh `127.0.0.1` port. No other connections, no listening, no Unix sockets, no DNS. The allowlist and the refusal of private addresses stay in the proxy.
- **Services:** only user lookup and certificate trust (`trustd`, which Go's TLS needs). No keychain, launchd, pasteboard or AppleEvents, so nothing can start outside the sandbox.
- The environment, the CA variables, output scrubbing and the wall-time and output limits are the same code as on Linux.
- **No credential variables.** A spec with `secretEnv` is refused, and `heel run` answers an `env`-delivery account with "reconnect this CLI with --credential-host". See below for why. A placeholder with the credential added at the proxy (the default for gh, and any account with `--credential-host`) works as on Linux.
- **Code mode** follows the probe as on Linux: a Mac whose probe passes runs each script in its own `heel codemode-worker` under this profile, instead of the WebAssembly helper. Its memory ceiling isn't enforced on macOS (below); Monty's own limits on the script still are.

The probe runs the Linux trials (a bare run and one with egress) and one that must fail: reading a canary file beside the work root. A `sandbox-exec` that runs programs but stops enforcing its profile fails the probe (I-77).

Allow-by-default with denies of the home folder and heel's state was turned down: it leaves the mach services open, and through launchd or AppleEvents a program can start something outside the sandbox.

What's weaker than bwrap, and is documented in `docs/security.md`:

- **No PID namespace.** The program runs in a process group of its own, and heel kills the group when the program ends or passes a limit. A program that calls `setsid` leaves the group and survives it.
- **No memory or process limits.** heel applies none on macOS: `RLIMIT_NPROC` counts every process of the user there, so a per-sandbox cap would break `fork` on a normal desktop. Only wall time and output are limited.
- **Other processes' command lines and environments are readable.** Any process can read another of the same user through `sysctl` `KERN_PROCARGS2`, and Seatbelt doesn't mediate it: a trial under a bare `(deny default)` profile still read a sibling Node process's environment. Only Apple's own binaries are hidden. This is why credential variables are refused: another agent's sandbox could read one while it runs. It also means heel's own environment is readable from a sandbox, so on a Mac the master key belongs in `master_key_file`, never `HEEL_MASTER_KEY`, and heel should run as its own user, which also keeps sandboxes away from the user's other programs.
- **The proxy port is on the shared loopback.** bwrap reaches the proxy through a socket in a 0700 directory; on macOS any local process can connect to the port. It gains nothing it couldn't do itself: tunnels only to the allowlist, and a credential only for a request carrying the sandbox's random placeholder (intercept.ts refuses or forwards without one). A proxy password was turned down because not every client sends one.
- **sandbox-exec's own failures are exit codes.** There is no status fd as with bwrap: a profile error exits 65 and a binary that can't run exits 71, reported as the program's exit, not `sandbox_error`. The probe catches a broken setup at boot.
- **No `/heel/run`.** Without a mount namespace, the run's files live in its own 0700 directory under the temp folder, and `/heel/run/` in a spec's plain variables and text files is rewritten to it, so definitions such as npm's write one spec for both backends.

The risk: Apple has marked `sandbox-exec` deprecated for years, though macOS itself, Chromium and other developer tools still rely on Seatbelt profiles. If an update removes or breaks it, the probe fails closed and the features turn off; the way back would be a signed helper using the sandbox API, recorded as a new decision.

How it is checked: `test/runner/seatbelt-plan.test.ts` tables the profile and plan on every host; `e2e/runner/seatbelt.test.ts` runs on macOS only and proves heel's home is unreadable, direct network fails, the proxy path works, and curl and gh get the injected credential. The bwrap suites skip on macOS; `credential-proxy.test.ts` and `mcp-stdio.test.ts` run on both. CI runs on Linux, so the macOS suite runs on a developer's Mac.
