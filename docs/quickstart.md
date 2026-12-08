# Quickstart

At the end of this page heel is running, an agent reaches your accounts through it, and you've approved its first request.

There are two ways: give your agent one line and approve what it asks for (recommended), or do each step by hand.

## Ask your agent

Tell Claude Code, Codex or any coding agent:

```text
Set up heel for me: run curl -fsSL https://useheel.dev/setup.md and follow it
```

It asks where heel should run: on a server you use (the safest place), on a server where heel already runs, or on this computer. It installs heel there (over SSH, if you let it), connects itself and finds the services you use. For each one it names the common writes (send mail, merge a PR) and asks which should run, ask you or never run, proposes those rules, then asks heel to connect each service. The agent never reads a key's value and never connects an account or writes a rule itself.

You do this:

1. **On this computer, run the lines it gives you** in your own terminal: one `sudo heel install`, which sets heel up as its own user so your agents can't read its files, then `heel user enroll owner` and `heel agent add`, which ask for your password. The agent can't run `sudo`.
2. **Make your passkey.** Open the link heel gives you and choose **Create a passkey** (Touch ID, Windows Hello or a security key).
3. **Load heel in your agent.** In Claude Code, run `/mcp` or restart. With heel on a server, pick heel in `/mcp`, choose **Authenticate** (or run `claude mcp login heel` in a terminal) and confirm with your passkey. If you restart, give it the same line again; it picks up where it left off.
4. **Approve what it asks for** on heel's approval page. A connection whose account your agent's proposed rules name shows those rules too, and one passkey can connect it and add them; then each other connection (sign in, or paste the service's key on heel's page).
5. **Remove the old keys** with it, one change at a time.

Already connected to heel? In Claude Code run `/mcp__heel__setup` (other agents: heel's `setup` prompt) to start at finding your services.

### The prompt

This is what the agent reads at useheel.dev/setup.md.

```text
Set up heel for me. heel is a permission gateway: you'll reach my accounts through it, it holds their keys, and I approve anything risky with a passkey. Go step by step and tell me what you're doing.

Some steps may be done already, for example if I restarted you partway: check each one first and skip it if it's done. If heel's tools (such as heel_accounts) are already available to you, skip straight to the part after step 6.

Rules for the whole task:
- Never read, print, copy or send the value of a key, token, password or secret. The one exception is heel's own token for you in step 5, if heel prints it: pass it straight to the command that adds heel to your app, and don't repeat it in our chat.
- Use heel's command line only for the steps below. Don't run heel connect, edit heel's rules files or approve anything yourself: connections and rules go through me.
- Don't install system software, edit shell profiles or change files outside heel without asking me first, here or on a server.

0. Ask me where heel should run:
   - on a server I use (a VPS, a Mac mini, a home server) where heel isn't set up yet. This is the safest place: agents on my computers can't reach heel's files, and every computer I use can share one heel;
   - on a server where heel already runs;
   - on this computer.
   If heel already runs on a server, skip to step 5. If it goes on a new server, ask how you reach it (for example ssh my-server) and whether you may run commands there. When you ask, tell me plainly: with that ssh access you can read heel's files on the server, including its master key, for as long as you keep it, so heel only holds you to its rules once your ssh login can't read heel's home (heel under its own user there, see https://useheel.dev/docs/running) or I take the access away. If I say yes, do steps 1 to 4 on the server, running each command in a login shell, as ssh <host> '$SHELL -lc "<command>"' (a plain ssh command misses PATH entries such as Homebrew's). In step 3, check Tailscale or cloudflared on the server, not here, and don't offer "this computer only": I'll approve from my phone. If neither is on the server, stop and tell me. If I'd rather you didn't use ssh, ask me to give this same line to an agent on the server (or to run steps 1 to 4 there myself) and to tell you heel's agent address when it's done; then continue at step 5.

1. Check Node: node -v must be 26.13 or later. If it's older or missing, ask me, then upgrade it the way that machine gets Node (brew upgrade node, mise or nvm) before step 2, or tell me to install it from nodejs.org.

2. If heel --version fails, install heel: npm install -g useheel

3. Ask me where I'll approve from: this computer only; my phone and other devices over Tailscale (Tailscale installed and signed in here); or anywhere through a Cloudflare tunnel on a domain I have on Cloudflare (on this computer, sudo heel install downloads cloudflared and signs it in; on a server, cloudflared installed and cloudflared tunnel login done there; ask me for the hostname, like heel.example.com). Don't install either yourself: if what I pick isn't there, say so and offer this computer for now. With Cloudflare, the tunnel carries only the approval page, so also ask me whether agents on my other computers will connect to heel (they will if heel runs on a server); if so, add --agent-hostname <a name beside the hostname, like heel-agents.example.com> to the line below.
   - On this computer, heel runs as a user of its own, so you and my other agents can't read its files. That needs sudo, which you can't run, and Tailscale isn't offered for it: if I picked Tailscale, offer this computer only or Cloudflare. Give me this one line to run in my own terminal, and wait until I say it's done: sudo heel install (or sudo heel install --approve-from cloudflare --hostname <hostname>). If sudo can't find heel, I run heel install without sudo, and it prints the exact line. It ends by checking heel answers; if it stops with a problem, ask me what it says. It also puts its own heel on my PATH, which only root can change, and tells me how to remove the npm one. From then on heel's admin commands ask for my password, so I run steps 4 and 5 myself. On Windows, the line is heel install, with no sudo: Windows asks me to run it as an administrator, and it sets heel up as a service with an account of its own, for this computer only (for Cloudflare, I run heel init --approve-from cloudflare --hostname <hostname> after it). From then on heel's admin commands ask Windows to run them as an administrator, in a window of their own, so I run steps 4 and 5 myself there too.
   - On a server: heel init --yes --approve-from tailscale (or --approve-from cloudflare --hostname <hostname>), then heel start --as-me. heel then runs as my login user there, so tell me to keep other agents off that user. If heel init stops with a problem, tell me what it says. Run heel status to check it's running.
   After a Cloudflare setup, tell me its next step about Cloudflare Access.

4. My passkey. On this computer, ask me to run heel user enroll owner in my own terminal; on a server, run it yourself and give me the link it prints. Ask me to open the link (on my phone, if I chose Tailscale or Cloudflare) and choose Create a passkey, then turn on the notifications switch on the welcome page that follows. Wait until I say I'm done; on a server, then run heel status and check that Passkeys is 1 or more.

5. Add yourself as an agent.
   - If heel runs on this computer: ask me to run heel agent add <a short name for you, like claude-code> --client claude-code in my own terminal. heel adds itself to Claude Code for every project, and the token goes straight into Claude Code's config, and into its settings as HEEL_TOKEN for heel run, so you never see it. If heel says it couldn't, I run the command it prints instead. For Codex, it's --client codex, and I run the commands it prints. For any other app, I leave out --client and add the MCP URL and token heel prints myself.
   - If heel runs on a server: there's no token. Use heel's agent address, the one heel init printed next to "Agents"; it ends in /mcp, so use it as it is (ask me for it if you don't have it). Add it as a remote MCP server that signs in: heel names the agent after your app, and I confirm on heel's sign-in page with Connect and my passkey (if my passkey is on my phone, the browser offers a QR code). In Claude Code: claude mcp add --transport http --scope user heel <address>. You can't sign in yourself, so ask me to pick heel in /mcp and choose Authenticate, or to run claude mcp login heel in my own terminal (with no browser there: claude mcp login heel --no-browser, open the link it prints and paste back where the browser lands). Then check that claude mcp list no longer says Needs authentication for heel. In Codex: codex mcp add heel --url <address>; it opens heel's sign-in page itself, and only if it doesn't, run codex mcp login heel.

6. This session doesn't have heel's tools yet. Ask me to reload it (in Claude Code, /mcp) or to start a new session and give it this same line. Then check that heel's tools are there, such as heel_accounts.

If you set heel up on a server over ssh, remind me when we're done that you can still read heel's files there until I move heel under its own user (sudo heel install there) or take your ssh access away, and point me to https://useheel.dev/docs/running.

Once heel's tools are loaded, carry on:

Help me put the services I use behind heel, so you reach them through heel and never hold their keys.

Rules for the whole task:
- Never read, print, copy or send the value of a key, token, password or secret, never ask me for one, and never put one in a command you run. You may look at names only: environment variable names, which config files exist, which servers an MCP config lists.
- Don't edit, move or delete any file or setting without asking me first.
- Everything you ask heel for waits for me. I approve each request on heel's approval page with my passkey.

heel run (a CLI such as gh, through heel) needs heel on Linux, macOS or in Docker, with this project at the same path on heel's machine. Otherwise, don't offer it.

1. Call heel_accounts to see what's already behind heel and what's still waiting.
   You may also ask me once, with heel_request_rename, for a name that says which machine and app you are. Keep it short, such as mbp16-claude-code: approval pages cut long names.

2. Find the services I use, by name only:
   - environment variables such as GH_TOKEN, GITHUB_TOKEN, SLACK_BOT_TOKEN, LINEAR_API_KEY, NOTION_TOKEN, STRIPE_API_KEY (names only, never values);
   - the gh CLI's login (whether ~/.config/gh/hosts.yml exists);
   - the MCP servers in your own client's config, and which of them carry a token;
   - .env files in the project I'm working in (variable names only).
   Tell me what you found as a short list: service, where its key lives now. Leave out anything already behind heel. heel takes Gmail, Google Calendar, Outlook, remote MCP servers on public https hosts, and GitHub, Slack, Linear, Notion and Stripe, which take a key I make. Anything else stays as it is: tell me so.

3. Tell me in plain words what heel's starter rules do: reads run on their own, everything else asks me first. Then, for each service heel takes, name its common writes in plain words (merge a PR, send mail) and ask which should run on their own, ask me, or never run. Their tool names:
   - GitHub: create_issue, add_comment, create_pull_request, merge_pull_request, put_file
   - Gmail, Outlook: send, create_draft, archive, trash, create_filter (Outlook: create_rule, delete, move)
   - Google Calendar, Outlook: create_event, update_event, delete_event
   - Slack: post_message, update_message, delete_message
   - Linear: create_issue, update_issue, delete_issue, add_comment
   - Notion: create_page, append_paragraphs, trash_page
   - Stripe: refund, create_payment, update_customer, set_subscription_cancellation
   - an MCP server: heel can't tell its reads from writes, so every call asks me. Ask which of its tools should run or never run.
   Send every answer that differs from the starter rules in one heel_propose_rules call, with a short why each: a new proposal replaces the one before. Name each account by the alias you'll ask for in step 4, such as {"match": {"account": "github", "tool": "merge_pull_request"}, "then": "deny"}. If nothing differs, say which starter rule decides each service: reads for its reads, everything-else-asks for its writes and every MCP call.

4. For each service heel takes, call heel_request_connection with that alias and a one-line why.
   For one that takes a key, the answer's keyHelp says where to make it (url), the least it needs (permissions) and what a broader key gives away (tradeoff). Tell me those, then that I can paste the key on heel's page (approveAt), or pipe it into keyHelp.command from my own terminal, such as pbpaste | heel connect github --as github --credential-stdin after I copy it (through ssh, as you ran heel, if heel is on a server). Either way settles the request. Never ask me for the key.
   For GitHub, lead with my gh login (keyHelp.login) if gh auth status shows I'm logged in (read names only, never --show-token): I run gh auth token | heel connect github --as github --credential-stdin, nothing to make, and heel's rules decide what you can do. Offer a fine-grained key (url, permissions) as the option if I want GitHub itself to limit which repos and permissions heel has: it limits what heel can reach at GitHub, while the gh token is simpler and still rule-gated. Logging gh out later doesn't affect heel; revoking GitHub CLI on GitHub does.

5. Tell me what's waiting for me and where to approve it. If a connection's answer has withRules, send me only its approveAt: when heel can add your rules there, one passkey connects the account and adds them. Then call heel_accounts with {"wait": true}: it answers once I've decided something. An account I approved that I still have to sign in to reads sign_in_needed and keeps waiting until I sign in: tell me to sign in at its signInAt, and if a sign-in fails, tell me its signInFailed reason. Keep calling it that way until nothing is waiting, telling me as each account connects. Don't ask me to tell you when I've approved or signed in.

6. Once an account works through heel (a read on it runs), walk me through removing the old key or login it replaces, so you can't go around heel: which variable, file, MCP config entry or gh login to change. Show me each change first; make it only if I say yes. You can't see which key I gave heel, so suggest revoking an old one with the service only after I say heel doesn't hold it. If heel holds my gh login's token, gh auth logout is fine (it doesn't revoke the token), but revoking GitHub CLI on GitHub would cut heel off.

Finish with a short summary: what's behind heel now, what's still waiting, and what still holds its own key.
```

## By hand

You need Node 26.13 or later, an administrator account for `sudo`, and a GitHub token (`gh auth token` prints yours). This runs heel on your own computer, as a user of its own; to share one heel between computers, see [Running heel](running.md).

1. Install heel and set it up as its own user (`_heel` on a Mac, `heel` on Linux), with its home in `/var/heel` (`/var/lib/heel` on Linux): a master key, a config file and starter rules that let reads run and ask for everything else. Your agents run as you, so they can't read its files. It starts heel now and at every boot, and prints where to approve (`http://localhost:7301`).

   ```sh
   npm install -g useheel && sudo heel install
   ```

   If `sudo` can't find `heel`, run `heel install` without it: it prints the exact line. It also puts heel on your PATH as `/usr/local/bin/heel`, which only root can change; remove the npm one as it says. Back up the master key off this machine (`sudo cat /var/heel/master.key`): without it heel can't read the credentials it stores.

2. From here on, heel's commands ask for your password and run as heel's user; `heel logs -f` follows its log. Create your passkey. Open the link it prints, choose **Create a passkey**, and turn on notifications on the welcome page.

   ```sh
   heel user enroll owner
   ```

   ![Create a passkey for heel](images/enroll.png)

   ![Your passkey is ready: add heel to your Home Screen and turn on notifications](images/welcome.png)

3. Connect GitHub. `github` is the alias your agent sees; it never sees the token.

   ```sh
   gh auth token | heel connect github --as github --credential-stdin
   ```

4. Add your agent. For Claude Code, heel adds itself and puts the token straight into Claude Code's config. For other agents, see [Connect your agent](agents.md).

   ```sh
   heel agent add my-agent --client claude-code
   ```

   Then remove the agent's own GitHub access (its GitHub MCP server or `gh` login), or it can go around heel.

5. Approve your first request. Ask your agent to merge a pull request: reads run straight away, writes wait for you. Open **Approvals** at http://localhost:7301, open the request, choose **Approve once** and confirm with your passkey.

   ![Two requests waiting: a pull request merge and an email](images/approvals.png)

   ![The merge request: pull request 42 on acme/web into main](images/approval-merge.png)

## Done when

The agent's waiting call runs as soon as you approve, and it shows up under **Activity**.

## Next

- **[Write rules](rules.md):** let the calls you always approve run on their own.
- **[Approve requests](approvals.md):** approve from your phone and get notifications.
- **[Connect accounts](connect.md):** Gmail, Slack, Linear, any MCP server, API or CLI.
