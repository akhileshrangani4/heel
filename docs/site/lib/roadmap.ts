// The phases and items on /roadmap, and the date it was last updated.
//
// Written by hand, unlike /changelog: update an item's state (and this date)
// in the same PR as the roadmap work it describes. The site deploys on
// release, so it shows what that release ships.
export const UPDATED = 'december 20, 2026';

export type Status = 'done' | 'now' | 'next' | 'later';

/** Where one item stands. No state means not started yet. */
export type ItemState = 'shipped' | 'started';

export type Item = [title: string, detail: string, state?: ItemState];

type Phase = {
  status: Status;
  name: string;
  summary: string;
  items: Item[];
  /** What has to be true before the next phase starts. */
  gate: string;
};

export const PHASES: Phase[] = [
  {
    status: 'done',
    name: 'trust and clarity',
    summary:
      'approvals anyone can read, a redesigned web app and cli, and a security pass before more people rely on heel.',
    items: [
      [
        'approvals you can read at a glance',
        'one plain sentence per request. an email shows to, cc, subject and body; ids and metadata fold away.',
        'shipped',
      ],
      [
        'the agent says why',
        'a short reason from the agent on every request. it informs you; it never decides.',
        'shipped',
      ],
      [
        'it remembers what you look at',
        'sections you fold away stay folded the next time the same action asks.',
        'shipped',
      ],
      ['which agent, which client', 'every request names the agent and the app it came from.', 'shipped'],
      [
        'a new web app',
        'every page redesigned around one design system, with clear navigation and no jargon.',
        'shipped',
      ],
      [
        'a better cli, and a tui',
        'clearer commands and errors, a live terminal view, and heel start so it all runs in one terminal.',
        'shipped',
      ],
      [
        'security hardening',
        'heel warns when agents could reach its files, and documents how to keep them out.',
        'shipped',
      ],
      ['expiring agent tokens', 'tokens last 90 days, warn before they end and renew with one command.', 'shipped'],
      [
        'sign in with google, no setup',
        'connect gmail and calendar with one click, even when heel runs on another machine.',
        'shipped',
      ],
      [
        'three red-team rounds',
        'ai models tried to read secrets, approve themselves and rewrite rules. every finding is fixed and tested.',
        'shipped',
      ],
      [
        'plainer wording',
        'rules decide every call. the docs name the two places a model is involved.',
        'shipped',
      ],
    ],
    gate: 'someone who has never seen heel approves an email from their phone without asking what anything means.',
  },
  {
    status: 'done',
    name: 'the agent sets heel up',
    summary:
      'your agent does the configuring. nothing it proposes takes effect until you approve it with a passkey.',
    items: [
      [
        'proposals, not edits',
        'agents propose rules, hide entries and the folders their heel run works in, and ask for connections; you’re notified and approve each with a passkey. adding a new agent stays a step you run.',
        'shipped',
      ],
      [
        'a reason on every rule',
        '“read: so I can review your repos.” “merge: needs you.” every proposed rule, hidden email and folder says what it’s for, or heel turns it away.',
        'shipped',
      ],
      [
        'changes as a readable diff',
        'each proposed rule reads as a sentence heel writes from the rule itself: “claude-code may open a github issue on github without asking you.” the yaml is one click away.',
        'shipped',
      ],
      [
        'change history',
        'every change to your rules: which agent proposed it, who approved it and when, and edits made outside heel too, each with the lines it changed.',
        'shipped',
      ],
      [
        'guided setup',
        'pick how you’ll approve: this computer, your phone over tailscale, or a cloudflare tunnel on your domain. heel sets the address before your passkey exists, runs the cloudflare tunnel itself, and the passkey page turns on notifications.',
        'shipped',
      ],
      [
        'remote first',
        'run heel on a server or an always-on mac, and the agent on every computer signs in to it with your passkey: no token to copy between machines. the setup prompt can put heel on your server over ssh, and the web app manages it from anywhere.',
        'shipped',
      ],
      [
        'agents ask for connections',
        'an agent asks for gmail, calendar, outlook, github, slack, linear, notion, stripe or an mcp server. you approve with a passkey and sign in or paste the key; the agent never sees the secret.',
        'shipped',
      ],
      [
        'one setup prompt',
        'tell any agent one line. it installs heel, connects itself, asks for your connections and proposes rules, then walks you through swapping out raw keys. you make a passkey and approve each step. tested end to end with a real agent on an empty machine; it never sees its own heel token.',
        'shipped',
      ],
      [
        'everything in the web app',
        'anything the cli can do, the web app can do too: agents, accounts (with sharing and approvers), rules, people and audit export, each change behind your passkey.',
        'shipped',
      ],
      [
        'code mode on every machine',
        'your agent writes one short script instead of loading a tool for every action, so connecting more accounts doesn’t fill its context. it runs on linux, macos and windows, each agent’s scripts in a sandbox of their own, and every call in the script still goes through your rules.',
        'shipped',
      ],
      [
        'scripts that wait for you',
        'a script that hits a call needing approval waits at that call and carries on from there once you approve. reads run side by side, and a long script can run in the background while your agent does other work; you see it on the agents page and can stop it.',
        'shipped',
      ],
      [
        'the call waits for your tap',
        'a call that needs approval stays open while you approve on your phone, then your agent gets the result and carries on. no telling it to check again. a script carries on from the call that asked, and the setup prompt waits for each connection the same way.',
        'shipped',
      ],
      [
        'it learns from what you approve',
        'approve the same kind of call five times on two different days (you pick the numbers) and heel suggests a rule, kept to that agent and to what those calls had in common, so it stops asking. agents can see the pattern and propose it; you approve with a passkey. only calls through heel count.',
        'shipped',
      ],
      [
        'a web app you read at a glance',
        'every page redesigned with shadcn/ui: a home page with what needs you, a bottom tab bar on your phone, approve and deny on screen the moment a request opens, and real menus, filters and dialogs instead of walls of forms.',
        'shipped',
      ],
    ],
    gate: 'on a fresh server, one prompt to an agent puts github and gmail behind heel, and all you do is tap approve.',
  },
  {
    status: 'now',
    name: 'launch',
    summary: 'show the whole thing working, end to end.',
    items: [
      ['a walkthrough video', 'from install to an agent that sets heel up, with you approving each step.', 'started'],
      ['the email demo', 'an agent that reads and drafts your mail, but asks before anything is sent.'],
      [
        'heel as its own user',
        'sudo heel install runs heel as a user of its own, with node and heel owned by root, so your agents can’t read its master key or change its rules. it moves an existing ~/.heel too, downloads a checked cloudflared for a tunnel and signs it in, and plain heel commands ask for your password and run as that user.',
        'shipped',
      ],
      [
        'heel as its own account on windows',
        'the same split on windows: heel install runs heel as a service account of its own, its data closed to your account, puts heel on the path, and admin commands ask windows to elevate.',
        'shipped',
      ],
      [
        'heel run on a mac',
        'gh, npm and local mcp servers run in macos’s own sandbox, with the same placeholder-only credentials as on linux. no docker needed.',
        'shipped',
      ],
      ['how heel was built', 'a write-up of the research, the decisions and what we learned.', 'started'],
      [
        'a heel skill',
        'npx skills add akhileshrangani4/heel teaches any agent that supports skills how to set heel up and work through it, tested against agents without it. listed on skills.sh, and one click to copy on the home page.',
        'shipped',
      ],
      [
        'readable by agents',
        'useheel.dev serves llms.txt, every docs page as markdown, and the setup prompt at /setup.md, so an agent can find heel and set it up.',
        'shipped',
      ],
      [
        'a calmer web app',
        'every page says the same things in fewer words, on one scale of greys, hairlines, radii and type sizes that a test keeps in place.',
        'shipped',
      ],
      [
        'a new home page',
        'heel at work up front: your intent, three calls and what heel does with each, with the rules behind them.',
        'shipped',
      ],
      [
        'docs in half the words',
        'twelve pages, one per task: get started, use heel, reference, about. the quickstart starts with the one line to give your agent, and every old link still works.',
        'shipped',
      ],
    ],
    gate: 'people set heel up on their own, without help.',
  },
  {
    status: 'next',
    name: 'reach',
    summary: 'fewer setup steps, and heel where agents already run.',
    items: [
      ['claude code plugin', 'install it, and every mcp server you add goes through heel.'],
      [
        'hosted tunnel',
        'link your heel at useheel.dev for phone approvals with no tunnel setup. self-hosting stays first class.',
      ],
      ['import from 1password', 'bring your existing api keys into heel in one step.'],
      [
        'your connections on every machine',
        'heel login on any of your machines, and your connections are there, end-to-end encrypted.',
      ],
      [
        'starter rules per service',
        'sensible defaults for each built-in service: reads allowed, sends and merges ask, deletes counted.',
      ],
      ['more mcp servers', 'more third-party servers tested, and the odd ones handled.'],
      [
        'managing mcp servers',
        'each account has its own page: its server and logo, who it’s signed in as, sign in again, and your own oauth app for servers that won’t register heel.',
        'shipped',
      ],
      ['teams', 'organizations, roles and org-wide rules.'],
      [
        'mcp elicitation and events',
        'a server can ask you for input inside your agent’s app, and agents can wait on events like a new email or a ci result.',
      ],
      [
        'heel inside other apps',
        'a javascript package, so another app or agent can run its approvals on heel.',
      ],
    ],
    gate: 'install to your first phone approval in under 10 minutes, without the docs.',
  },
];

export const EXPLORING: [string, string][] = [
  ['access that needs a reason', 'some data is read only with a stated reason, logged and shown to the approver.'],
  ['approval from more than one person', 'one task that needs sign-off from two people, each owning different data.'],
  ['results without the raw data', 'an agent that can share a query’s answer, but not the data behind it.'],
  ['plain-text guidance for hints', 'describe in words what usually looks fine. rules still decide.'],
  ['your own mcp catalog', 'pick mcp servers from a list and sign in; heel keeps the tokens on your machine.'],
];
