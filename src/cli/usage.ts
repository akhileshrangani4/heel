export const USAGE = `usage:
  heel init [--home <dir>] [--yes] [--approve-from this-computer|tailscale|cloudflare]
           [--hostname <host>]            set heel up: its home, master key, heel.yaml
                                          and starter rules; changes nothing that's
                                          already there. --approve-from: where you
                                          approve; cloudflare needs --hostname
  heel serve [--watch]                    start the agent, human and admin planes,
                                          in this terminal (Ctrl-C stops it)
  heel start [--watch]                    the same, in the background: returns once
                                          heel is up, and writes its log to
                                          $HEEL_HOME/logs/heel.log
  heel stop                               stop the running heel, in the background or not
  heel restart [--watch]                  stop heel, then start it in the background
  heel logs [-f] [-n <lines>] [--json]    heel's log from heel start; -f follows it live
  heel status                             what heel is doing: agents, accounts,
                                          pauses and requests waiting for you
  heel tui                                a live full-screen view of requests,
                                          activity, agents and accounts; Enter
                                          opens a request in the browser
  heel update [--check]                   move heel to the newest version on npm, the
                                          way it was installed; --check only says
                                          whether there is one
  heel vault init                         create the master key file
  heel agent add <name> [--owner <user>] [--expires <days>d|never] [--client claude-code|codex]
                                          add an agent; prints its token once. The
                                          token expires in 90 days unless --expires
                                          says otherwise. --client claude-code adds
                                          heel to Claude Code for every project (the
                                          token goes there, not to the screen) and
                                          sets heel run's HEEL_TOKEN and HEEL_URL in
                                          its settings; --client codex prints the
                                          commands to run
  heel agent workdir <name>               list the directories heel run may work in
  heel agent workdir <name> <dir>...      set them (replaces the list); each <dir> is
                                          an absolute path that exists on heel's host
  heel agent workdir <name> --clear       remove them all: heel run is then refused
  heel agent rotate <name> [--expires <days>d|never] [--client claude-code|codex]
                                          replace an agent's token (renews it; no
                                          passkey needed); --client puts the new one
                                          in that app, as for heel agent add.
                                          Without --client claude-code, the old one
                                          comes out of Claude Code's settings
  heel agent rename <old> <new>           rename an agent; it keeps its token, grants
                                          and history, and the old name stays taken
  heel agent revoke <name>                revoke an agent's token (and take it out
                                          of Claude Code's settings)
  heel agent list
  heel connect <provider> --as <alias> [--owner <user>] [--credential-stdin]
  heel connect gmail|google-calendar|outlook --as <alias> [--owner <user>]
                                          add a Gmail, Google Calendar or Outlook
                                          account; its owner signs in with Google or
                                          Microsoft from the Connections page, once
                                          heel.yaml has your OAuth client
                                          (providers.google or providers.microsoft)
  heel connect mcp --as <alias> --url <upstream> [--credential-stdin | --oauth]
                                          put a remote MCP server behind heel; a
                                          token on stdin is sent to it as a bearer,
                                          or with --oauth its owner signs in from
                                          the Connections page
  heel connect http --as <alias> --base-url <url> --openapi <file>
                   --auth bearer|basic|header:<name>|query:<name> --credential-stdin
                                          put an API behind heel's HTTP proxy at
                                          /http/<alias>/…
  heel connect mcp --as <alias> --command <path> [--arg <a>]... [--egress <host>]...
                   [--mount <path>]... [--credential-env <NAME> --credential-stdin
                   (--credential-host <host>... [--credential-auth bearer|basic|header:<Name>]
                    | --credential-delivery env)]
                                          run a local MCP server in heel's sandbox;
                                          it gets a placeholder in <NAME>, and heel
                                          adds the credential to its requests to
                                          each --credential-host. --credential-delivery
                                          env puts the credential itself in <NAME>
                                          instead, where the server can read it
  heel run [--account <alias>] [--reason <text>] [--json] -- <cmd> [args...]
                                          (agent side) ask heel to run a command;
                                          reads HEEL_TOKEN (the agent's token),
                                          HEEL_URL (heel's agent plane, such as
                                          http://127.0.0.1:7300) and HEEL_RUN_ID.
                                          heel runs it on its own host, in this
                                          directory, which must be under one of
                                          the agent's workdirs on heel's host
  heel connect cli <command> --as <alias> --bin <path> [--egress <host>]...
                   [--credential-env <NAME>] --credential-stdin
                   [--credential-host <host>... [--credential-auth bearer|basic|header:<Name>]
                    | --credential-delivery env]
                                          let agents run a CLI (gh, npm, ...) through
                                          heel with \`heel run\`. gh, and a CLI with
                                          --credential-host, get a placeholder and
                                          heel adds the credential on the wire; npm
                                          needs no --credential-env, only its
                                          registry as --egress and --credential-host
  heel account list
  heel account set <alias> --credential-stdin
                                          replace an account's API key or token
                                          (read from stdin); settings stay as they are
  heel account set <alias> (--credential-host <host>... [--credential-auth bearer|basic|header:<Name>]
                   | --credential-delivery env) [--credential-stdin]
                                          move a local MCP server's or a CLI's
                                          credential out of its sandbox, to heel's
                                          egress proxy (or, knowingly, into its
                                          environment)
  heel account set <alias> --bin <path>   point a CLI account at its binary again,
                                          after an upgrade moved it; the file
                                          itself, not a link
  heel account remove <alias>             delete an account and its stored
                                          credential; ends its pending approvals,
                                          and the standing approvals and grants
                                          that name it
  heel account share|unshare <alias> --user <name> | --group <group>
                                          let another person's agents use an account
  heel account approvers <alias> [--repo <owner/name>] [--user <name>]... [--group <group>]...
                                          who decides its asks (default: the owner);
                                          no --user or --group clears that scope
  heel account sharing <alias>
  heel user add <name>                    add a person by name (installs without a sign-in
                                          provider); then give them an enrollment link
  heel user enroll <user>                 print a one-time passkey enrollment link
                                          (valid 15 minutes; also adds a device or
                                          recovers a lost passkey)
  heel user email <user> <address>|--clear
                                          where email and Slack notifications reach
                                          this person
  heel pause --all | --agent <name> | --account <alias> | --owner <user>
                                          stop calls in that scope at once; resuming
                                          needs a passkey on the approval page
  heel pause list
  heel approvals list                     list standing approvals
  heel approvals revoke <id>              revoke a standing approval
  heel audit export [--since <time>] [--until <time>] [--format jsonl]
                                          write audit rows as JSON Lines to stdout;
                                          <time> is ISO 8601, YYYY-MM-DD (UTC), or
                                          a duration ago such as 90m, 24h, 7d
  heel rules check                        validate org-rules.yaml and rules/<user>.yaml
  heel rules draft "<words>" [--user <user>] [--cases <cases.yaml>]
                                          draft rules with the configured model; prints
                                          the draft and a diff, never saves it
  heel rules test <cases.yaml> [--user <user>]
                                          run offline cases against the rules
  heel rules schema                       print the rules JSON Schema for editors

Every command takes --config <file>; the default is $HEEL_HOME/heel.yaml.
`;

/**
 * Pure: the usage lines for one command (`heel agent ...`, `heel run ...`),
 * or null when USAGE has none. Each entry starts at a `  heel <command>`
 * line and runs through its indented description.
 */
export function usageFor(command: string): string | null {
  const blocks: string[][] = [];
  for (const line of USAGE.split("\n")) {
    if (line.startsWith("  heel ")) blocks.push([line]);
    else if (line.startsWith("   ") && blocks.length > 0) blocks.at(-1)?.push(line);
  }
  const mine = blocks.filter(([first]) => {
    const name = first?.slice("  heel ".length).split(/[\s|]/)[0];
    return name === command;
  });
  if (mine.length === 0) return null;
  return `usage:\n${mine.map((block) => block.join("\n")).join("\n")}\n\nRun \`heel help\` for every command. Every command takes --config <file>.\n`;
}

/** The commands USAGE lists: the word after each `  heel `. */
function usageCommands(): string[] {
  const names = [...USAGE.matchAll(/^ {2}heel ([a-z][a-z-]*)/gm)].map((m) => m[1] as string);
  return [...new Set(names)];
}

/** The edit table's first row and column: the distance from an empty string. */
function fromEmpty(i: number, j: number): number {
  if (i === 0) return j;
  if (j === 0) return i;
  return 0;
}

function substitution(x: string | undefined, y: string | undefined): number {
  if (x === y) return 0;
  return 1;
}

/** Pure: edit distance where swapping two neighbouring letters is one edit, for "did you mean". */
function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => fromEmpty(i, j)),
  );
  const at = (i: number, j: number): number => d[i]?.[j] ?? 0;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = substitution(a[i - 1], b[j - 1]);
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      (d[i] as number[])[j] = best;
    }
  }
  return at(a.length, b.length);
}

/** The listed command a mistyped one most likely meant (`accounts` → `account`), or null. */
export function nearestCommand(typed: string): string | null {
  let best: { name: string; d: number } | null = null;
  for (const name of usageCommands()) {
    const d = distance(typed, name);
    if (d <= 2 && (best === null || d < best.d)) best = { name, d };
  }
  return best?.name ?? null;
}
