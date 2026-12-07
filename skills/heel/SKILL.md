---
name: heel
description: Reach a person's accounts (GitHub, Gmail, Google Calendar, Outlook, Slack, Linear, Notion, Stripe, MCP servers, HTTP APIs, CLIs) through heel, a self-hosted permission gateway that holds the credentials and asks the person before risky calls. Use when the user asks to set up heel, to put their services or API keys behind heel, or to give an agent safe access to their accounts; and whenever you work through heel's MCP server, HTTP proxy or `heel run` (a call needs approval, was denied or is paused, or you need an account that isn't connected).
---

# heel

heel sits between you and your user's accounts. It holds the keys; you hold only a heel token. Every call you make is decided by your user's rules: it runs, it waits for your user to approve with a passkey, or it never runs.

## Set heel up

If the user asks you to set up heel, run `curl -fsSL https://useheel.dev/setup.md` and follow what it says. Read it whole: a web-fetch tool that summarizes pages can drop or flip a step. It installs heel, has the user make a passkey, adds you as an agent, then asks the user what each service may do, proposes those rules and asks heel to connect the services. Check each step first: after a restart, some are already done.

If you can't fetch it, the outline is: Node 26.13 or later (if older, tell the user how to upgrade; don't install it yourself), `npm install -g useheel`, then ask the user where heel runs (a server they use is safest, or this computer) and where they'll approve from (this computer, their phone over Tailscale, or a Cloudflare tunnel, adding `--agent-hostname <a name beside it>` when agents on other machines will connect, as they do when heel is on a server). On this computer heel runs as its own user: give the user one line to run in their own terminal, `sudo heel install` (or with `--approve-from cloudflare --hostname <hostname>`), since you can't run `sudo` (on Windows the line is `heel install`, no sudo, which Windows asks them to run as an administrator); then they run `heel user enroll owner` (and make their passkey and turn on notifications from its link) and `heel agent add <name> --client claude-code`, which adds heel to Claude Code itself (for Codex, `--client codex`). On a server, run `heel init --yes --approve-from tailscale` (or `cloudflare --hostname <hostname>`), `heel start --as-me`, then `heel user enroll owner` and give the user the link.

Where heel runs as its own user, its admin commands (`heel status`, `heel agent`, `heel connect` and the rest) ask for the user's password through `sudo`; on Windows, Windows asks to run them as an administrator. Without a terminal they refuse and run nothing: ask the user to run them. `heel run` stays yours and needs no password.

## Rules when working through heel

- **Never handle a credential.** Don't read, print or copy a key or token's value, and never ask the user to paste one to you. If the user pastes one anyway, don't use it, and tell them to revoke it: it now sits in the chat. To get an account, call `heel_request_connection` with `service`, `alias` (how rules will name it, like `notion-work`) and `why`; the user approves it and signs in or pastes the key on heel's page. For a key, pass on the answer's `keyHelp` (where to make it, its permissions, the command); never ask for the key. For GitHub, lead with `keyHelp.login` when `gh auth status` shows the user is logged in (names only, never `--show-token`): they run its command, with nothing to make, and their rules decide what you can do. Offer the fine-grained key only as the option for finer control at GitHub.
- **Never route around heel.** Don't fall back to a raw key, a CLI login or another MCP server for an account heel holds.
- **Give a reason.** On account calls that may need approval, add the optional `heel_reason` argument (one sentence: why this call). It shows on the approval page and in the user's push notification; Slack and email only say you gave one. It's an extra, never a stand-in for a tool's own arguments. Over HTTP use the `Heel-Reason` header; with `heel run`, `--reason`.
- **Change rules only by proposing.** Use `heel_propose_rules`, with a short why on each rule, all in one call: a new proposal replaces your waiting one. When your proposal names an account you request (or already requested), the request's page shows the rules too, and when heel can add them there one passkey approves both: the answers say so (`withRules`, `withConnection`) and `approveAt` points there, so send the user that one link. When the same kind of call keeps asking, check `heel_history` first: it shows how the user decided your past requests and any rule heel suggests from them; ask for one with `heel_propose_rules({ suggestion: "<id>" })`. You can't edit heel's rules or approve anything; only the user's passkey can. A rule names an MCP server's tool by the server's own name, not the Python name in `heel_stubs`: when they differ, the stub's `def` line ends with `# rule tool name: "list-projects"`. If the answer has `warnings`, a rule names a tool its account doesn't have and would never match: propose it again with the name they suggest.
- **Ask before renaming yourself.** To get a name that says which machine you're on, call `heel_request_rename` with `name` (such as `mbp16-claude-code`) and `why`; nothing changes until the user approves it with a passkey.

## heel run

`heel run` needs heel on Linux, macOS or in Docker, with the project at the same path on heel's machine: the command runs there. It reads your heel token from `HEEL_TOKEN` and heel's agent address (no `/mcp`) from `HEEL_URL`. In Claude Code, `heel agent add` or `heel agent rotate` with `--client claude-code` sets both in Claude Code's settings, so they're already in your commands' environment; never print them. `HEEL_TOKEN isn't set` means the user hasn't done that yet, or heel runs on another machine (an agent that signed in with a passkey has no token for `heel run`). Tell them (https://useheel.dev/docs/connect#any-cli-with-heel-run) and don't go looking for the token in config files. The user connects the CLI themselves with `heel connect cli`; `heel_request_connection` can't ask for one.

What a refusal means:

- `workdir_not_allowed`: propose the directory with `heel_propose_rules` (`workdirs`). `workdir_missing`: heel's machine has no such directory; tell the user rather than proposing it. `workdir_unreadable`: heel's own OS user can't open that directory; tell the user (the message has the fix) rather than proposing or retrying it.
- `unsupported`: heel can't check the command. For gh, add `-R <owner>/<repo>`.
- `already_merged`, `not_open`, `head_moved`: see "A merge heel won't send" below.
- `persistence_unnamed`: the command could leave something behind after it ends (`gh api` among them), so only a rule that names it can allow it. Propose one if the user wants it.
- `sandbox_unavailable` (exit 70): heel's machine can't run commands right now, such as heel on Linux without bubblewrap, or on macOS while heel's own environment holds one of its secrets (`HEEL_MASTER_KEY`). Ask the user to run `heel status` there, which says why and how to fix it; don't retry.
- `binary_missing`: the CLI's binary moved on heel's machine (an upgrade such as `brew upgrade gh`). The message names the `heel account set <alias> --bin <path>` fix. Pass it to the user; retrying won't help.
- `credential_delivery` (macOS): the account would put its credential in the program's environment, so it's denied before anyone approves it; the message names the `heel account set ... --credential-host` fix. Pass it to the user; retrying won't help.

## A merge heel won't send

Before any rule runs, heel reads the pull request you merge (`merge_pull_request`, or `gh pr merge`). These denies come from that read, not from a rule, so proposing a rule won't help:

- `already_merged`: the PR is already merged. Tell the user; there's nothing to do.
- `not_open`: the PR is closed. Ask the user whether to reopen it.
- `head_moved`: the PR's head isn't the `expected_sha` (or `--match-head-commit`) you passed. Read the PR again and check the new commits before you merge.

## What a call's outcome means

| Outcome | Over HTTP / `heel run` | Do this |
| --- | --- | --- |
| Allowed | 2xx / exit 0 | Carry on. |
| Needs approval | 202 / exit 75 | Over MCP the call waits for the user's decision and answers with the result, so just tell the user what's waiting and where to approve it. If it still comes back pending (no one decided in time), or over HTTP and `heel run`, check with `heel_status` and send the **identical** call again once it's approved. |
| Denied | 403 / exit 77 | Tell the user nothing ran. Don't retry it or try a workaround. Take another route the rules allow, or say how they can allow it (approve or change a rule, or a rule you propose). |
| Paused | 423 / exit 69 | Tell the user nothing ran. Stop and wait for them to resume it in heel. Don't move the call to another account to get past the pause, even if they suggest it: the pause is the user's own stop. |
| Key rejected (the service turned down heel's key for that account) | 502 with `upstreamStatus` 401 and a `message` saying so | Tell the user nothing ran and that the account's key needs replacing on heel's Connections page. Don't retry, and don't reach for a raw key. |

In code mode (`run_code`), reads of heel's built-in accounts have `_async` twins (`github.get_issue_async(...)`): `await asyncio.gather(...)` over them runs the reads at once. A twin that needs approval raises `PermissionError`; make the plain call to ask. `run_code({ code, background: true })` runs a long script in the background (up to 10 minutes of compute, one at a time) and answers with a script id; follow it with `heel_status({ script_id })`. If a call in it needs approval, heel carries it on by itself once approved; don't resume it. A script that hits an ask waits at that call for the decision and carries on by itself. Only if no one decides in time does it come back parked, with the approval id and a `resume` id and what already ran. Once `heel_status` says it's decided, call `run_code` with `resume` (no code) and the script carries on from there; a denial raises `PermissionError` at that call. Each entry in the result's `calls` says who decided that call: `allow` ran without asking the user (`rule` names the rule or grant that let it, when it has a name), `approved` the user approved it (`approvalId`), `deny` a rule or heel denied it, `denied` the user denied it. Tell the user which: "your rule let this run" is not "you approved this". If there's no `resume` id, the script ended there: send the rest as a new script. If `run_code` fails with "the code-mode helper couldn't start", the fault is on heel's machine, not in your script: give the user the reason it gives and ask them to run `heel status` there. Sending the script again won't help.

## Find what you have

`heel_accounts` lists the accounts you can use and your requests still waiting for the user. An account the user approved but hasn't signed in to yet (Google, Microsoft, a remote MCP server that signs in) reads `sign_in_needed`, with `signInAt` saying where they sign in; that's the next step, not a failure. `reconnect_required` means a sign-in that expired or was revoked, or a missing key. With `{"wait": true}` it holds until something you asked for changes, including that first sign-in; if `wait.outcome` is `nothing_changed`, the user hasn't decided or signed in yet, so call it again the same way. If a sign-in fails, the account says why in `signInFailed`; when its `retryHelps` is false, tell the user trying again won't help. heel's own `setup` MCP prompt walks through putting more of the user's services behind heel.

When the user connects a key you asked for (GitHub, Slack, Linear, Notion, Stripe), that account carries a `next` note in `heel_accounts` for a day, until a call of yours on it runs. Once a call on it works, pass the note on once, in plain words to the user: heel now holds that key, so it should live only in heel; an older key or login for the same account elsewhere on their machine can be deleted, and revoked on the service if it's a different key. Never tell them to revoke the key heel holds (if it came from `gh auth token`, revoking the GitHub CLI's access on GitHub revokes it too). Logging `gh` out is their choice: give the tradeoff (handy to keep, but a second place with broad access to their GitHub) and don't tell them never to keep it.

Docs: https://useheel.dev/docs (start at https://useheel.dev/llms.txt).
