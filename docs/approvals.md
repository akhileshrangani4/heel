# Approve requests

When a rule says `ask`, the call waits until you decide with your passkey. This page covers the approval page, approving from your phone and stopping everything.

## What you see

Waiting requests are on **Approvals**, newest first. Each row says what the agent wants to do. You also get a notification if you turned them on.

![Two requests waiting: a pull request merge and an email](images/approvals.png)

Open a request to see what will run, in this order:

- **Who asks and what:** the agent's name, then one sentence such as "Send an email to 41 people from gmail-work".
- **The agent's note,** marked as its own words, if it gave one. It's shown whole.
- **The risk line,** when there is one, built only from the call: "Goes to 41 people outside your domain", "Merges into main".
- **The content itself:** for an email every recipient, the subject, the body and the attachments. **Raw arguments** shows the exact call.
- **Deny** and **Approve once.** On a phone they're pinned to the bottom of the screen.
- **Details:** the account, what the call does, the rule that asked and when it expires. **Technical** inside it has the ids, tool name, counts and exact times.

![An email waiting for approval: To bob@vendor.com, subject Q3 invoice](images/approval-email.png)

When the call is one step of a longer task (the agent's code mode), the page says which step it is and lists the steps already done. **The agent's code** shows it.

## Decide

Every decision asks for your passkey.

- **Approve once:** heel rechecks the same call now if the agent is still waiting, or when the agent sends it again. The approval applies once before expiry if the same rule still asks.
- **Approve for longer:** the arrow beside Approve once. Pick this exact call or, marked Broad, any call the rule covers, for an hour up to 30 days. The button then names your choice, such as "Allow all for 30 days". Editing the rule ends it.
- **Deny:** the agent gets "denied". In a longer task, the step doesn't run; a task running in the background ends.

By default, unanswered requests expire after 24 hours and unused approvals after one hour.

![The merge request after approval](images/approval-approved.png)

Approvals for longer are listed under **Agents**, **Standing approvals**, where you can revoke them. **Grants** (**Agents**, **Grants**) work the same way ahead of time: a narrow allow for one agent and one task, signed with your passkey, never past a `deny`.

## Approve from your phone

Your phone needs heel's approval page at an HTTPS address, set before you create your passkey: a passkey only works on the address it was made on.

**With Tailscale** (private to your devices), on heel's machine with Tailscale signed in and HTTPS certificates on:

1. Set it up:
   ```sh
   heel init --approve-from tailscale
   ```
   The approval page goes on port 443 and the agent plane on 8443. If Tailscale already serves something else on one of them, heel leaves it alone, uses a free port from 7443 up, and says which.
2. Start heel and make your passkey link. `sudo heel install` doesn't set Tailscale up yet, so this heel runs as you (`--as-me`); keep it on a machine where no agent runs as you, such as a server:
   ```sh
   heel start --as-me
   heel user enroll owner
   ```
3. Open the link on your phone, create the passkey, and turn on notifications on the welcome page.

**With a Cloudflare tunnel on your domain** (public, so heel warns at start), with `cloudflared` installed and `cloudflared tunnel login` done once:

```sh
heel init --approve-from cloudflare --hostname heel.example.com
```

heel creates a named tunnel and runs it with `heel start`. To run heel as its own user instead, `sudo heel install --approve-from cloudflare --hostname heel.example.com` does the same and starts it (it takes `--agent-hostname` too). It needs no `cloudflared` of yours: it downloads its own and signs it in. Use a name one level under your domain. The tunnel carries only the approval page: agents on heel's machine connect over `127.0.0.1`. If agents on other machines will connect too, add `--agent-hostname heel-agents.example.com`, a name beside the first (in a terminal, `heel init` asks). Then [put Cloudflare Access in front](#cloudflare-access) of the approval page.

To change this later, run the same command with `--agent-hostname <name>` to add the agents' address or `--no-agent-hostname` to remove it, then `heel restart`. The approval address stays the same, so your passkey keeps working. `cloudflared` can't delete DNS records, so after a removal `heel init` names the CNAME record to delete in Cloudflare (your domain, **DNS**, **Records**). Until you delete it, that name reaches the tunnel, which answers 404.

**By hand:** give port 7301 an HTTPS address (`tailscale serve --bg 7301`, a Cloudflare tunnel, or a reverse proxy with TLS), set it in `heel.yaml` and restart heel:

```yaml
public_url: https://heel.example.com
```

Then run `heel user enroll owner` and open the link on your phone, or scan the QR code it prints under the link with your phone's camera.

**Notifications:** add the page to your Home Screen (an iPhone only notifies for pages added this way), then turn on the switch under **Settings**, **Devices**. Email and Slack can notify too: see `notify` in [configuration](configuration.md). Each waiting request says under its buttons whether a notification reached you, and **Devices** lists each device with its last one, so you can remove one that stopped working. A browser that turns notifications on again replaces its old entry. If you change `public_url` later, create your passkey again: devices turned on at the old address are dropped, and passkeys made there are listed under **Devices** as from an old address, where you can remove them.

### Cloudflare Access

Anyone can reach a Cloudflare tunnel's hostname. Every decision still needs your passkey, but Cloudflare Access can stop everyone else from loading the page at all.

It's optional, and `heel harden` sets it up for you:

```sh
heel harden --email you@example.com
```

It asks for a Cloudflare API token, uses it for this run only and never keeps it. Make a custom token at [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) with Access: Apps and Policies (Edit), Access: Organizations, Identity Providers, and Groups (Edit), Zone (Read), Zone WAF (Edit) and DNS (Edit). heel then shows what it will change and asks first:

- an Access application for your approval hostname that lets in only your email, signing in with a code Cloudflare emails you (or a login you already set up);
- when you have an agent hostname, a Bypass application for the paths agents call on the approval hostname;
- a rate limit on the approval hostname: 60 requests per address every 10 seconds, then a block;
- removing DNS names that still point at heel's tunnel but that heel no longer serves.

It leaves an Access application or a rate-limit rule you already have on that hostname alone, keeps your other rate-limit rules, and touches no other DNS records. Run it again any time: it changes only what's missing. Your Cloudflare account needs a Zero Trust team first: open **Zero Trust** in the dashboard once and pick a team name and the Free plan.

To do the same by hand:

1. In the Cloudflare dashboard, open **Zero Trust**, **Access controls**, **Applications**, and add a self-hosted application for your approval hostname, like `heel.example.com` ([Cloudflare's steps](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)).
2. Give it an Allow policy with your own email.
3. If you have an agent hostname, agents call some paths on the approval hostname directly and can't sign in to Access: everything under `/.well-known/`, plus `/oauth/register` and `/oauth/token`. Add a second application for those paths with a Bypass policy. Leave the agent hostname itself out of Access.
4. Optionally, add a rate-limiting rule for the approval hostname under your domain's **Security**, **WAF**.

`heel status` checks it: its **Tunnel** line says `approval page behind Cloudflare Access`. Its **Agent URL** line says whether an agent hostname reaches heel. It checks with a real request, so a wildcard DNS record can't hide one.

## Stop everything

Open **Settings**, **Pause**: each agent and account has a switch. Pausing is instant and needs no passkey; resuming asks for your passkey. Or from the command line:

```sh
heel pause --agent my-agent
```

(`--account` or `--all` work too.) Every call in scope stops at once, even one you already approved, and nothing is replayed after you resume.

![The Pause page](images/pause.png)

## Rule changes

Rules your agent proposes, and rules heel suggests from what you decide, wait under **Rule changes** and **Suggested rules** on **Approvals**. Nothing changes until you add them with your passkey. A proposal that names an account your agent asked to connect can be added from that connection's page, with the same passkey. See [write rules](rules.md#your-agent-can-propose-rules).

## Hints

Hints are optional advice under a waiting request, such as "asks someone for money" or "unlike this agent's recent calls". They're off by default and never decide anything.

heel's built-in hint source is **Jev**, [TypeSafe](https://typesafe.ai)'s decision model. For each waiting request it checks for passwords or keys, card or ID numbers, requests for money or access, and calls unlike the agent's recent work. It shows a hint only when it's sure (above 0.7), says "hints unavailable" when it fails, and never shows a guess.

To turn hints on:

1. Create an API key in the [TypeSafe console](https://console.typesafe.ai). Each waiting request costs one TypeSafe request.
2. Save it where only you can read it (paste the key, Enter, then Ctrl-D):
   ```sh
   (umask 077 && cat > "$HEEL_HOME/typesafe-api-key")
   ```
   Or set `HEEL_TYPESAFE_API_KEY`, which takes precedence.
3. Turn the adapter on in `heel.yaml`, then run `heel restart`:
   ```yaml
   adapters:
     approval:
       - jev: { model: jev-latest }
   ```

**What leaves heel,** only for a call waiting for you: the agent's name, the call's account, tool and action, its arguments (the first 24,000 characters), and the account, tool, action and outcome of the agent's last 15 calls. Credentials are never sent. Remove the `adapters` block to turn hints off.
