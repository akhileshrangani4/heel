# Connect accounts

Put an account behind heel once, so your agents can use it without ever holding its credential.

heel keeps each credential encrypted on its own machine. Your agent only ever sees the account's alias, such as `github` or `gmail-work`. Run the commands on the machine heel runs on, with heel running.

![The Connections page: gmail-work and github, both ready](images/wide-connections.png)

## Built-in services

heel knows these services' tools, so rules can name what a call does (`action: github.merge`, `recipients: ...`) and the approval page shows it in plain words.

| Service | Connect it with | Credential |
| --- | --- | --- |
| **GitHub** | `gh auth token \| heel connect github --as github --credential-stdin` | Your gh login's token (`gh auth token`). For finer control at GitHub, a [fine-grained token](#github-your-gh-login-or-a-fine-grained-token) |
| **Slack** | `heel connect slack --as slack --credential-stdin` | A bot token (`xoxb-…`) |
| **Linear** | `heel connect linear --as linear --credential-stdin` | A personal API key (`lin_api_…`) |
| **Notion** | `heel connect notion --as notion --credential-stdin` | An internal connection's API token |
| **Stripe** | `heel connect stripe --as stripe --credential-stdin` | A restricted key (`rk_…`) with only what the agent needs |
| **Gmail** | `heel connect gmail --as gmail-work` | Sign in with Google, no setup ([below](#google-sign-in)) |
| **Google Calendar** | `heel connect google-calendar --as calendar` | Sign in with Google, no setup |
| **Outlook** (mail and calendar) | `heel connect outlook --as outlook` | Sign in through your own Microsoft app (`providers.microsoft` in [Configuration](configuration.md)) |

1. Run the command. `--credential-stdin` reads the key from standard input, so it never lands in your shell history: pipe it in, or run the command in a terminal and paste the key when heel asks (it won't show as you paste), then press Enter.
2. For a service that signs in, open **Connections** and select **Sign in** next to the account. Until you do, it reads **Needs sign-in** (`sign in needed` in `heel account list`), and an agent waiting on it keeps waiting. One whose sign-in expired or was revoked reads **Sign-in expired** (`reconnect required`).

heel checks a pasted key with one read before storing it. A key the service turns down isn't connected, and heel says so. If heel can't settle it (no network, an outage, a restricted key that can't make that read), it connects the key and tells you it couldn't check.

### GitHub: your gh login or a fine-grained token

If you're logged in to `gh`, give heel its token. There's nothing to make, and heel's rules decide what agents can do:

```sh
gh auth token | heel connect github --as github --credential-stdin
```

Logging `gh` out later doesn't affect heel. Revoking **GitHub CLI** in your GitHub settings does, because that revokes the token heel holds.

Want GitHub itself to limit which repositories and permissions heel has? [Make a fine-grained token](https://github.com/settings/personal-access-tokens/new) with only the repositories it needs: Contents, Issues and Pull requests read and write, Checks and Commit statuses read. It limits what heel can reach at GitHub; your gh login's token is simpler and still goes through your rules. If a call you approved comes back 403, heel says what the token likely misses, such as a repository or Issues: write.

## Google sign-in

Gmail and Google Calendar sign in with heel's own Google client, so there's nothing to set up.

1. Connect the account: `heel connect gmail --as gmail-work`.
2. On **Connections**, select **Sign in**, then **Continue to Google**.
3. Sign in and allow everything heel asks for. If Google says it hasn't verified heel yet, select **Advanced**, then **Go to heel**. Your data still goes only to your own heel.
4. **On the computer heel runs on,** you land back on Connections, signed in.
   **With heel on a server, another device or in Docker,** Google's last page won't load, because its address starts with `http://127.0.0.1`. That's expected. Copy that address, go back to heel's tab and select **Paste and finish**. If the browser won't let heel read the clipboard, paste it into the box and select **Finish signing in**.

Each sign-in works once, for the person who started it, within 10 minutes. heel's Google client comes with the npm package and the Docker image; a heel built from a git checkout doesn't have it, so use your own client. Until Google verifies heel, at most 100 people can sign in with heel's client.

**What heel asks Google for:**

- Gmail: `gmail.modify` (read, search, label, send, move to trash) and `gmail.settings.basic` (filters, which your rules decide on).
- Calendar: `calendar.events` (read and edit events) and `calendar.calendarlist.readonly` (find your primary calendar).
- Never full mail access, so a delete is always a move to the trash. What an agent may actually do is up to your [rules](rules.md).

### Use your own Google client

For a team past Google's limit, a Workspace that only allows approved apps, or a git checkout. It takes about 10 minutes, once, and wins over heel's client when it's set.

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Gmail API** (and the **Google Calendar API**).
2. Under **Google Auth platform**, set up the consent screen. Choose **External** for personal Gmail and add every account you'll connect as a test user, or **Internal** if every account is in your Workspace.
3. Create a client of type **Web application** with this redirect URI, and copy the client ID and secret (Google shows the secret once):
   ```
   <public_url>/oauth/google/callback
   ```
   With no `public_url` set, that's `http://localhost:7301/oauth/google/callback`. It must match exactly: scheme, host and port.
4. Save the secret where only heel's user can read it:
   ```sh
   (umask 077; read -rs secret; printf '%s\n' "$secret" > "${HEEL_HOME:?set HEEL_HOME first}/google-client-secret")
   ```
   Paste the secret and press Enter. Run it as heel's user, not with `sudo`. Or set `HEEL_GOOGLE_CLIENT_SECRET` instead.
5. Add the client ID to `$HEEL_HOME/heel.yaml`, then `heel restart`:
   ```yaml
   providers:
     google:
       client_id: 1234567890-abcdefg.apps.googleusercontent.com
   ```
6. Sign in from **Connections** as above.

An External app in **Testing** signs you out after 7 days. Sign in again each week, publish the app on its **Audience** page, or use Internal.

### Troubleshooting Google sign-in

- **`redirect_uri_mismatch`:** the client's redirect URI doesn't match `<public_url>/oauth/google/callback` character for character (`http` or `https`, `localhost` or `127.0.0.1`, the port). A new URI can take a few minutes to apply.
- **`access_denied` or "access blocked":** the app is in Testing and that Google account isn't a test user.
- **"heel couldn't read the mailbox's address":** the Gmail or Calendar API isn't enabled in your project.
- **"Google sent no refresh token":** remove heel's access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions) and sign in again.
- **"That isn't the address Google sent you to":** paste the address of Google's last page for this sign-in (it starts with `http://127.0.0.1:` and has `state=` and `code=`), within 10 minutes.

## Any MCP server

**A remote server:**

```sh
heel connect mcp --as notes --url https://mcp.example.com/mcp
```

heel asks the server how it signs in and says what it found. One that signs in with OAuth is connected for you to sign in from **Connections**; one that needs no sign-in works at once. A server that takes a token is refused with the command to use instead: pipe the token in with `--credential-stdin`. If heel can't reach the server, it connects nothing. `--oauth` or `--credential-stdin` says how it signs in, and heel doesn't ask.

In the web app, **Add connection**, then **MCP server**, asks the server the same way before your passkey. A server that takes a token is connected from the command line, as above. After that, its page on **Connections** replaces the token with your passkey; heel never shows it.

### Servers that need you to register an app

Some servers sign in only apps registered with them ahead of time, so heel can't register itself: GitHub's (`https://api.githubcopilot.com/mcp/`), Slack's, Asana's, HubSpot's, Box's, Azure DevOps and Microsoft 365. heel says so on **Connections**. Register an OAuth app with the service yourself, with this redirect URI:

```text
<public_url>/oauth/upstream/callback
```

Then connect the server with the app's client id. If the app has a client secret, pipe it in:

```sh
printf %s "$CLIENT_SECRET" | heel connect mcp --as github \
  --url https://api.githubcopilot.com/mcp/ --client-id <client id> --client-secret-stdin
```

`--client-id` means the server signs in with OAuth, so heel doesn't ask it. heel prints the redirect URI to register, and you sign in from **Connections** as usual. The client id is shown on the account's own page (select it on Connections) as **Your OAuth app**. The secret is sealed in heel's vault, sent only to the server's token endpoint, and deleted with the account. You can also set, change or clear the app on that page, under **OAuth app**: enter the client id and, for an app with one, the secret, and confirm with your passkey. A new app needs signing in again, since the account's tokens came from the old one; **Use heel's registration** goes back to heel registering with the server. If the server refuses the app, heel keeps it and says to check its client id, secret and redirect URI at the service.

Without an app, connect the server with an API key and `--credential-stdin`, if the service has one.

When a server supports OpenID Connect, its consent screen also asks for your email: heel asks for it so the account's page can say "Signed in as" which account you used. Agents never see it. For a server you connected before heel asked, **Sign in again** from **Manage** picks it up: heel registers with the server once more, and keeps its old registration if you don't finish signing in.

On **Connections**, a remote server shows its own logo: the one the server lists once you've signed in, or else its website's icon. heel keeps a copy and serves it to you itself, so your browser never loads it from another site, and looks again once a week. Until it finds one, the row shows a letter.

**A local server** (a command heel starts) runs in heel's sandbox, on Linux or macOS; elsewhere `heel connect` refuses it. Name the hosts it talks to, and it gets a placeholder instead of the credential:

```sh
heel connect mcp --as notes --command /usr/bin/node --arg /opt/notes/server.js \
  --egress api.notes.example --credential-env NOTES_TOKEN \
  --credential-host api.notes.example --credential-stdin
```

For a server heel doesn't know, rules match on its own tool and argument names. [Security](security.md) has how the credential stays outside the sandbox.

## Any HTTP API

```sh
heel connect http --as tickets --base-url https://api.tickets.example \
  --openapi ./tickets-openapi.yaml --auth bearer --credential-stdin
```

Your agent calls it at `http://127.0.0.1:7300/http/tickets/<path>` with its heel token. `--auth` is `bearer`, `basic`, `header:<Name>` or `query:<name>`.

To give your rules the same `action` and `kind` built-ins have, add these keys to each operation in the OpenAPI file:

| Key | Value | Rules can then say |
| --- | --- | --- |
| `x-heel-action` | A name like `tickets.close` | `action: tickets.close` |
| `x-heel-kind` | `read` or `write` | `kind: read` (only an explicit `read` counts) |
| `x-heel-hide` | Where email-shaped items sit in a response | Your `hide` entries apply here too; without it they can't, and `heel rules check` warns |

Paths the file doesn't describe still go through heel, matched on `method` and `path`. The [rules reference](rules-reference.md) has every key an HTTP account can match.

## Any CLI with heel run

`heel run` lets an agent use a CLI such as `gh` or `npm` without holding its credential. heel checks the command against your rules and runs it itself, in a sandbox on heel's machine, then sends back the output and exit code.

You need heel on **Linux with bubblewrap**, on **macOS**, or in Docker with the options below, and the `heel` command where the agent runs. On macOS heel uses the sandbox built into the system ([what differs from Linux](security.md#the-sandbox-on-macos)).

1. **Connect the CLI.** `--bin` is its path on heel's machine, a real file outside every workdir:
   ```sh
   gh auth token | heel connect cli gh --as gh --bin /usr/bin/gh --credential-stdin
   ```
   On a Mac with Homebrew, `/opt/homebrew/bin/gh` is a link, and heel refuses a link (an agent could repoint it). Give the file it points to, `--bin "$(realpath /opt/homebrew/bin/gh)"`. That path names gh's version, so after `brew upgrade gh` heel refuses its commands (`binary_missing`) until you point the account at the new file. `heel status` and `heel account list` show the exact command, such as `heel account set gh --bin /opt/homebrew/Cellar/gh/2.103.0/bin/gh`.
2. **Allow it in your rules.** A command no rule matches is denied. gh commands on a repo need `-R <owner>/<repo>`:
   ```yaml
   rules:
     - match: { command: gh, kind: read }
       then: allow
     - match: { command: gh }
       then: ask
   ```
3. **Give the agent a workdir,** a directory its commands may run in. Setting replaces the list, so name every one. The agent can also propose one with `heel_propose_rules`, which you add with your passkey.
   ```sh
   heel agent workdir my-agent /home/me/code
   ```
4. **Point the agent at heel.** For Claude Code on heel's machine, `heel agent add my-agent --client claude-code` (or `heel agent rotate my-agent --client claude-code` for an agent you already have) does it: it puts `HEEL_TOKEN` and `HEEL_URL` in the `env` of Claude Code's settings (`~/.claude/settings.json`), beside heel's MCP entry, and every command Claude Code runs gets them. For any other agent, set them where it runs:
   ```sh
   export HEEL_TOKEN=heel_…              # the agent's token
   export HEEL_URL=http://127.0.0.1:7300 # heel's agent plane, no /mcp
   ```
   Rotating or revoking the agent without `--client claude-code` takes its old token back out of Claude Code's settings. An agent that signed in with a passkey has no token to put there, so `heel run` needs one from `heel agent add`.
5. **Check it** from inside the workdir:
   ```sh
   cd /home/me/code/web && heel run -- gh pr list -R acme/web
   ```

The agent can add `--reason "…"`, which shows on the approval page as its own words.

**The directory has to be the same on both sides.** The command runs on heel's machine, in heel's copy of the directory, at the path the agent sent. heel and the agent on one machine works. heel in Docker works when the project is mounted at the identical path (`-v /home/me/code:/home/me/code`). Mounted at a different path, or not at all, the agent gets `workdir_missing`.

**heel in Docker** needs two options so bubblewrap can create its sandbox, plus a Linux build of the CLI:

```sh
docker run -d --name heel \
  --security-opt seccomp=unconfined --security-opt systempaths=unconfined \
  -p 127.0.0.1:7300:7300 -p 127.0.0.1:7301:7301 \
  -v heel-data:/var/lib/heel -v "$HOME/code:$HOME/code" \
  -v "$HOME/heel-bin/gh:/usr/local/bin/gh:ro" \
  ghcr.io/akhileshrangani4/heel
```

Then run the setup through `docker exec -i heel heel …`, with `--bin /usr/local/bin/gh`.

**When it doesn't run,** `heel run` prints a `heel:` line and exits with 75 (needs approval, or busy), 77 (denied), 69 (paused), 70 (couldn't run) or 64 (usage error):

- `workdir_not_allowed`: the directory isn't inside a workdir.
- `workdir_missing`: the directory doesn't exist on heel's machine.
- `workdir_unreadable`: heel's user can't open the directory, as when heel runs as its own user and the project is in `~/Documents`, or in a home folder closed to other users ([let heel run work in a project](running.md#let-heel-run-work-in-a-project)). Give heel's user access, or move the project.
- `unknown_endpoint`: no CLI account for that command, or `HEEL_URL` ends in a path such as `/mcp`.
- `unknown_host`: `HEEL_URL` uses a name heel doesn't serve. Use `127.0.0.1`, or set `listen.agent` to that name in heel.yaml.
- `unsupported`: heel can't check the command. For gh, add `-R <owner>/<repo>`.
- `already_merged`, `not_open`: `gh pr merge` names a pull request that is already merged, or closed. No rule was checked.
- `head_moved`: `--match-head-commit` isn't the pull request's head. No rule was checked.
- `binary_missing`: the CLI's binary is gone from heel's machine, as after an upgrade, or is now a link. The message has the `heel account set <alias> --bin <path>` that fixes it.
- `sandbox_unavailable`: heel's machine can't run the sandbox (Linux without bubblewrap, Windows, or Docker without the options above). `heel status` says why, and `heel connect cli` refuses there.

## From the web app

On **Connections**, **Add connection** opens a grid of services. Pick one, give it a name (and a key, for services that use one), and confirm with your passkey. Select an account to open its own page: who it's signed in as, the server it connects to, a new key or a new sign-in, who can use it, and removing it.

## Your agent can ask

When your agent needs an account you haven't connected, it asks with `heel_request_connection` instead of asking you to run `heel connect`. You're notified, and the request waits on the Approvals page until you connect it with your passkey (signing in, or pasting the key on heel's page). If the agent also proposed rules that name the account, the request's page shows them, and one passkey connects the account and adds the rules. The rules stay if you then cancel the sign-in or remove the account. The agent never handles a password or key, and learns nothing about which accounts you already have.

For a service that takes a key, the agent's answer says where to make the key, the least permissions to give it, and the `heel connect` command for it. Paste the key on heel's page, or run that command on heel's machine: either one closes the request. The agent never sees the key.

## Change or remove an account

- **New key:** after rotating it with the provider, give heel the new one. Every setting stays.
  ```sh
  printf %s "$NEW_TOKEN" | heel account set github --credential-stdin
  ```
  Accounts that sign in sign in again from **Connections**.
- **Remove:** `heel account remove github` deletes the account and its credential, and revokes approvals and grants that name it. Revoke the credential with the provider too.
- **List:** `heel account list`.

Remove the agent's own access to each account you connect (its GitHub MCP server, its `gh` login, its API keys), or it can go around heel.
