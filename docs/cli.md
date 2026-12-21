# CLI

Every `heel` command you'll use day to day, what `heel status` and `heel tui` show, and exit codes.

The CLI works on the machine heel runs on, through a local admin socket (except `heel run`, which agents use). `heel help` lists every command; `heel <command> --help` shows one.

## Everyday commands

| Task | Command |
| --- | --- |
| Set heel up as its own user, so agents can't read its files (moves an existing `~/.heel`, puts heel on your PATH at `/usr/local/bin/heel`) | `sudo heel install` ([how](running.md#run-heel-as-its-own-user)) |
| Set up heel as you, to try it: its home, key, config and starter rules | `heel init`, then start it with `--as-me` |
| Set up heel and where you approve from: this computer, your phone over Tailscale, or a Cloudflare tunnel on your domain | `heel init --approve-from tailscale`, or `heel init --approve-from cloudflare --hostname heel.example.com` |
| Let agents on other machines reach a Cloudflare heel, or stop that | `heel init --approve-from cloudflare --hostname heel.example.com --agent-hostname heel-agents.example.com`, or the same with `--no-agent-hostname` instead, then `heel restart` ([how](approvals.md#approve-from-your-phone)) |
| Put Cloudflare Access and a rate limit in front of a Cloudflare approval page (optional) | `heel harden --email you@example.com` ([how](approvals.md#cloudflare-access)) |
| Start heel in the background | `heel start`, which asks launchd or systemd where heel runs as its own user. A heel of your own needs `heel start --as-me`: without it, heel won't run as your account (`--watch` to let calls through and only log) |
| Watch its log live | `heel logs -f` (`-n 200` for more history, `--json` for raw lines) |
| Stop or restart it | `heel stop`, `heel restart` |
| Run it in this terminal instead | `heel serve --as-me` (Ctrl-C stops it) |
| See what's going on | `heel status` |
| Watch it live | `heel tui` |
| Create your passkey | `heel user enroll owner` (in a terminal, it prints a QR code of the link for your phone) |
| Add a person (no sign-in provider) | `heel user add <name>`, then `heel user enroll <name>` for their passkey link (or **Settings**, **People**) |
| See everyone, their passkeys and when they last used one | `heel user list` |
| Remove a person, their passkeys and sessions | `heel user remove <name>` (asks first; `--yes` doesn't). Someone whose agents, accounts or history name them is disabled instead, and the last admin can't be removed |
| Connect an account | `heel connect <service> --as <alias>` ([all of them](connect.md)) |
| Connect a remote MCP server | `heel connect mcp --as <alias> --url <url>`: heel asks the server how it signs in ([how](connect.md#any-mcp-server)) |
| Connect one that signs in only registered apps | `heel connect mcp --as <alias> --url <url> --client-id <id>`, and `--client-secret-stdin` for the app's secret ([how](connect.md#servers-that-need-you-to-register-an-app)) |
| Add an agent | `heel agent add <name>` |
| New token for an agent | `heel agent rotate <name>` |
| Rename an agent | `heel agent rename <old> <new>` ([what changes](agents.md#rename-an-agent)) |
| Stop calls at once | `heel pause --all`, `--agent <name>` or `--account <alias>` |
| Check your rules | `heel rules check` |
| Test your rules | `heel rules test cases.yaml` ([how](rules-reference.md#testing-rules)) |
| Run a CLI through heel (agent side) | `heel run -- gh pr list -R acme/web` ([how](connect.md)) |
| Update heel | `heel update` (`--check` to only look) ([how](running.md#upgrading)). Where heel runs as its own user, it runs `sudo /usr/local/bin/heel install` for you ([how](running.md#upgrade-heel-in-optheel)) |

Resuming after a pause needs your passkey, so it happens in the web app (**Settings**, **Pause**), not in the CLI.

## Which heel a command changes

A command reaches the heel in `HEEL_HOME`, or `~/.heel` when that isn't set. To reach a heel in another folder, set `HEEL_HOME` to it. A `--config <file>` outside that folder stops the command, and it changes nothing.

Where `sudo heel install` set heel up as its own user, a command without `HEEL_HOME` reaches that heel. Admin commands ask for your password and run as heel's user; `heel start` and `heel restart` ask launchd or systemd; `heel run` stays yours ([how](running.md#use-heel-once-it-runs-as-its-own-user)). The `heel` you type is `/usr/local/bin/heel`, which runs the heel in `/opt/heel`. An npm heel earlier on your PATH says so, and how to remove it, when you run an admin command with it.

Every command that changes something says which heel it changed:

```text
✓ Added "sam"
  On  heel at /Users/you/.heel (https://heel.example.com)
  Next  heel user enroll sam
```

## heel status

```text
 heel   v0.2.19  ● running  http://localhost:7301

  Waiting for you
    ● my-agent wants to call DELETE /tickets/42 on tickets
      http://localhost:7301/approvals/apr_…
    ● my-agent asks owner to connect Gmail as gmail-work
      http://localhost:7301/requests/req_…

  Agents     1
  Accounts   2
  Waiting    1 call
  Requests   1 request
  Paused     nothing
  Passkeys   1
  Devices    1
  Code mode  ready
  heel run   ready
  Scripts    nothing
```

Anything you need to fix comes first, under **Needs you**: no passkey yet, notifications off, code mode or `heel run` unable to work, or a rule naming a tool its MCP server doesn't have (it never matches; `heel rules check` lists them all). **Passkeys** and **Devices** count only the ones that work at heel's address now; after a move, passkeys made for the old address show as retired, like `1 (1 retired)`. With a Cloudflare tunnel, heel also asks its own hostnames over the internet, the way anyone would: **Tunnel** says whether the approval page is behind [Cloudflare Access](approvals.md#cloudflare-access), and **Agent URL** says whether an agent hostname reaches heel. Without `agent_public_url`, it checks the name `heel init` would use (like `heel-agents.example.com`), and **Needs you** says so if that name still reaches heel. `heel` on its own shows a shorter version with the next commands to run.

`heel tui` lists the same under **Requests**; Enter opens the page, where you decide with your passkey.

As it starts, heel runs a one-line script to check that code mode works. If it doesn't, **Needs you** gives the reason, and every `run_code` call fails until you fix it. `heel logs` has the rest.

**heel run** says whether `heel run` and local MCP servers can work on this host. They need heel on Linux, macOS or in Docker; elsewhere it says why not, and `heel connect cli` and `heel connect --command` are refused.

## heel tui

A live full-screen view, refreshed every two seconds.

| Key | Does |
| --- | --- |
| `1`–`4` | Requests, Activity, Agents, Accounts |
| `↑` `↓` | Select |
| `Enter` | Open the selected request in your browser (approving still needs your passkey there) |
| `p` | Pause the selected agent, after you confirm with `y` |
| `q` | Quit |

Set `NO_COLOR` for no colour.

## Lists

`heel user list`, `heel agent list`, `heel account list`, `heel pause list` and `heel approvals list` print a table:

```text
NAME      OWNER  STATUS  TOKEN EXPIRES (UTC)  ADDED (UTC)
my-agent  owner  active  2027-02-17 20:45     2026-11-19 20:45
```

Add `--json` for every field, ids included, for scripts.

## Exit codes

| Exit | Means |
| --- | --- |
| 0 | Done. |
| 1 | heel refused it (for example, no account by that name), or a `heel rules test` case failed. The `heel:` line says which. |
| 64 | The command line is wrong. |
| 65 | The rules files, or a cases file, are invalid. |
| 69 | heel isn't running. |
| 78 | `heel.yaml`, or a file it names, is missing or invalid. |

`heel run` has its own: 75 needs approval, 77 denied, 69 paused, 70 heel couldn't run it. See [connect accounts](connect.md).
