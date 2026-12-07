/**
 * `heel help <command>` for running heel, agents and people: one short
 * line each, so the screen scans (usage.ts renders it). Accounts, rules
 * and approvals are in usage-accounts.ts.
 */

/** A row: what to type, and a short why ("" for none). */
export type Row = readonly [string, string];

export interface CommandHelp {
  summary: string;
  usage: readonly Row[];
  examples: readonly Row[];
  flags: readonly Row[];
  /** Environment variables the command reads. */
  env?: readonly Row[];
}

/** The `--config` row, for the commands that read heel.yaml. */
export const CONFIG_ROW: Row = [
  "--config <file>",
  "heel.yaml to use (default $HEEL_HOME/heel.yaml)",
];

/** `--as-me`, for serve, start and restart: heel refuses a person's own account without it. */
const AS_ME_ROW: Row = ["--as-me", "Run as you, for development: your agents can read it"];

/** `--watch`, for serve, start and restart. */
const WATCH_ROW: Row = ["--watch", "Log calls rules would hold or deny, then run them"];

export const HEEL_COMMANDS: Readonly<Record<string, CommandHelp>> = {
  install: {
    summary: "Set heel up as its own user, so your agents can't read its files",
    usage: [["sudo heel install [flags]", "Rerun any time: it only adds what's missing"]],
    examples: [
      ["sudo heel install", "Approve on this computer; moves ~/.heel if there is one"],
      ["heel install", "On Windows, from a terminal opened with Run as administrator"],
      [
        "sudo heel install --approve-from cloudflare --hostname heel.example.com",
        "Approve from your phone, on your domain",
      ],
    ],
    flags: [
      ["--approve-from <where>", "this-computer (default) or cloudflare, for a new heel"],
      ["--hostname <host>", "The approval address, for cloudflare"],
      ["--agent-hostname <host>", "The agents' address, for agents on other computers"],
      ["-y, --yes", "Ask nothing, and delete the old ~/.heel once moved"],
      ["--package-file <tgz>", "Windows: install a build you made with npm pack"],
    ],
  },
  init: {
    summary: "Set heel up: its home, master key, heel.yaml and starter rules",
    usage: [["heel init [flags]", "Changes nothing that's already there"]],
    examples: [
      ["heel init", "Asks where you'll approve from"],
      ["heel init --yes --approve-from tailscale", "No questions; approve over your tailnet"],
      [
        "heel init --yes --approve-from cloudflare --hostname heel.example.com",
        "Approve from anywhere; agents connect on this computer",
      ],
    ],
    flags: [
      ["--home <dir>", "Where heel keeps its files"],
      ["-y, --yes", "Take the defaults, ask nothing"],
      ["--approve-from <where>", "this-computer, tailscale or cloudflare"],
      ["--hostname <host>", "The approval address, for cloudflare"],
      ["--agent-hostname <host>", "Let agents on other machines connect here (cloudflare)"],
      ["--no-agent-hostname", "Stop routing agents through the tunnel"],
      ["--new-address", "Move to a new address; old passkeys stop working"],
    ],
  },
  serve: {
    summary: "Run heel in this terminal",
    usage: [["heel serve [--watch] [--as-me]", "Ctrl-C stops it"]],
    examples: [
      ["heel serve --as-me", "As you, logs here; for development"],
      ["sudo heel install", "Run heel as its own user instead"],
    ],
    flags: [WATCH_ROW, AS_ME_ROW, CONFIG_ROW],
  },
  start: {
    summary: "Run heel in the background",
    usage: [["heel start [--watch] [--as-me]", "Returns once heel is up"]],
    examples: [
      ["heel start", "heel's own user: asks launchd or systemd"],
      ["heel start --as-me --watch", "As you: try new rules without blocking anything"],
    ],
    flags: [WATCH_ROW, AS_ME_ROW, CONFIG_ROW],
  },
  stop: {
    summary: "Stop heel, in the background or not",
    usage: [["heel stop", ""]],
    examples: [["heel stop", ""]],
    flags: [CONFIG_ROW],
  },
  restart: {
    summary: "Stop heel, then start it in the background",
    usage: [["heel restart [--watch] [--as-me]", ""]],
    examples: [["heel restart", "After changing heel.yaml"]],
    flags: [WATCH_ROW, AS_ME_ROW, CONFIG_ROW],
  },
  logs: {
    summary: "Read the log of heel in the background",
    usage: [["heel logs [-f] [-n <lines>] [--json]", ""]],
    examples: [
      ["heel logs -f", "Follow it live"],
      ["heel logs -n 200 --json", "The last 200 lines, raw"],
    ],
    flags: [
      ["-f, --follow", "Keep printing new lines"],
      ["-n, --lines <n>", "Lines to show first (default 50)"],
      ["--json", "The raw JSON lines"],
      CONFIG_ROW,
    ],
  },
  harden: {
    summary: "Optional: put Cloudflare Access and a rate limit in front of the approval page",
    usage: [["heel harden --email <you>", "Shows the plan and asks first; reruns change nothing"]],
    examples: [["heel harden --email you@example.com", "Paste a Cloudflare API token when asked"]],
    flags: [
      ["--email <address>", "The one address Access lets in"],
      ["--yes", "Don't ask before changing things"],
      CONFIG_ROW,
    ],
  },
  status: {
    summary: "What heel is doing: agents, accounts, pauses, what's waiting",
    usage: [["heel status", ""]],
    examples: [["heel status", ""]],
    flags: [CONFIG_ROW],
  },
  tui: {
    summary: "A live full-screen view of requests, activity, agents and accounts",
    usage: [["heel tui", "Enter opens a request in the browser"]],
    examples: [["heel tui", ""]],
    flags: [CONFIG_ROW],
  },
  update: {
    summary: "Move heel to the newest version, the way it was installed",
    usage: [["heel update [--check]", "Restarts heel in the background"]],
    examples: [
      ["heel update --check", "Only say whether there's a newer one"],
      ["heel update", ""],
    ],
    flags: [["--check", "Only check, change nothing"], CONFIG_ROW],
  },
  vault: {
    summary: "The master key that encrypts stored credentials",
    usage: [["heel vault init", "Create the master key file"]],
    examples: [["heel vault init", "heel init already does this"]],
    flags: [CONFIG_ROW],
  },
  agent: {
    summary: "Add, list, rename, rotate or revoke agents",
    usage: [
      ["heel agent add <name>", "Add an agent; prints its token once"],
      ["heel agent list", ""],
      ["heel agent rotate <name>", "A new token; the old one stops working"],
      ["heel agent rename <old> <new>", "Keeps its token, grants and history"],
      ["heel agent revoke <name>", "Its next call is refused"],
      ["heel agent workdir <name>", "Where heel run may work"],
      ["heel agent workdir <name> <dir>...", "Set those directories"],
      ["heel agent workdir <name> --clear", "Remove them; heel run is refused"],
    ],
    examples: [
      ["heel agent add claude-code --client claude-code", "Token goes into Claude Code, unseen"],
      ["heel agent add ci-bot --expires 30d", "A token that lasts 30 days"],
      ["heel agent workdir claude-code ~/code", "Let heel run work in ~/code"],
    ],
    flags: [
      ["--client <app>", "claude-code or codex: add heel to that app"],
      ["--expires <days>d|never", "Token lifetime (default 90d)"],
      ["--owner <user>", "Who the agent works for"],
      ["--clear", "With workdir: remove every directory"],
      ["--json", "With list, add, rotate or revoke: JSON for scripts"],
      ["--held-token-hash <sha256>", "With --json: says whose token that is"],
      CONFIG_ROW,
    ],
  },
  run: {
    summary: "Run a command through heel, as an agent",
    usage: [["heel run [flags] -- <cmd> [args...]", "Runs on heel's host, in this directory"]],
    examples: [
      ["heel run --account github -- gh pr list", ""],
      ['heel run --reason "release notes" -- gh release create v1', "The reason shows on approval"],
    ],
    flags: [
      ["--account <alias>", "Which account to run as"],
      ["--reason <text>", "Why, shown to whoever approves"],
      ["--json", "The result as JSON"],
    ],
    env: [
      ["HEEL_TOKEN", "The agent's token"],
      ["HEEL_URL", "heel's agent address, like http://127.0.0.1:7300"],
      ["HEEL_RUN_ID", "Names the run, for per-run counts (optional)"],
    ],
  },
  user: {
    summary: "People and their passkeys",
    usage: [
      ["heel user list", "Everyone, with passkeys and last use"],
      ["heel user add <name>", "Add a person by name"],
      ["heel user enroll <user>", "A one-time passkey link, 15 minutes"],
      ["heel user email <user> <address>", "Where their notifications go"],
      ["heel user email <user> --clear", "Stop emailing them"],
      ["heel user remove <user>", "Remove them, their passkeys and sessions"],
    ],
    examples: [
      ["heel user enroll owner", "Also adds a device or recovers a passkey"],
      ["heel user add sam && heel user enroll sam", ""],
      ["HEEL_HOME=/tmp/test heel user add sam", "The heel in /tmp/test, not yours"],
    ],
    flags: [
      ["--clear", "With email: remove the address"],
      ["--json", "With list: JSON, for scripts"],
      ["-y, --yes", "With remove: don't ask first"],
      CONFIG_ROW,
    ],
  },
};
