import { CONFIG_ROW, type CommandHelp } from "./usage-heel.ts";

/** `heel help <command>` for accounts, rules and approvals (usage.ts renders it). */

const CREDENTIAL_ROWS = [
  ["--credential-stdin", "Read the key or token from stdin"],
  ["--credential-env <NAME>", "The variable its credential goes in"],
  ["--credential-host <host>", "heel adds the credential on requests to it; repeat"],
  ["--credential-auth <how>", "bearer, basic or header:<Name>"],
  ["--credential-delivery <how>", "env puts the real credential in <NAME>; or proxy"],
] as const;

export const ACCOUNT_COMMANDS: Readonly<Record<string, CommandHelp>> = {
  connect: {
    summary: "Connect an account, a CLI or an MCP server",
    usage: [
      ["heel connect <provider> --as <alias>", "A service with a key, like github"],
      ["heel connect gmail --as <alias>", "Or google-calendar, outlook; sign in from heel"],
      ["heel connect mcp --as <alias> --url <url>", "A remote MCP server"],
      ["heel connect mcp --as <alias> --command <path>", "A local MCP server, in heel's sandbox"],
      [
        "heel connect http --as <alias> --base-url <url> --openapi <file> --auth <how>",
        "An API behind /http/<alias>/",
      ],
      ["heel connect cli <command> --as <alias> --bin <path>", "A CLI agents use with heel run"],
    ],
    examples: [
      ["gh auth token | heel connect github --as github --credential-stdin", "Connect GitHub"],
      ["heel connect gmail --as gmail-work", "Sign in with Google from heel"],
      [
        "heel connect mcp --as notes --url https://mcp.example.com/mcp",
        "heel asks how it signs in",
      ],
      [
        "heel connect mcp --as github --url https://api.githubcopilot.com/mcp/ --client-id <id> --client-secret-stdin",
        "With an OAuth app you registered",
      ],
      ["gh auth token | heel connect cli gh --as gh --bin /usr/bin/gh --credential-stdin", ""],
    ],
    flags: [
      ["--as <alias>", "Always: the account's name in rules and calls"],
      ["--owner <user>", "Whose account it is"],
      ["--url <url>", "The remote MCP server"],
      ["--oauth", "It signs in with OAuth; skips asking the server"],
      ["--client-id <id>", "Sign in with an OAuth app you registered; implies --oauth"],
      ["--client-secret-stdin", "Read that app's client secret from stdin"],
      ["--base-url <url>", "The API's address"],
      ["--openapi <file>", "The API's OpenAPI file"],
      ["--auth <how>", "bearer, basic, header:<name> or query:<name>"],
      ["--command <path>", "The local MCP server to start"],
      ["--arg <a>", "An argument for it; repeat"],
      ["--bin <path>", "The CLI's binary: the file, not a link"],
      ["--egress <host>", "A host it may reach; repeat"],
      ["--mount <path>", "A path it may use in the sandbox; repeat"],
      ...CREDENTIAL_ROWS,
      CONFIG_ROW,
    ],
  },
  account: {
    summary: "List, change, share or remove accounts",
    usage: [
      ["heel account list", ""],
      ["heel account set <alias> --credential-stdin", "Replace its key or token"],
      ["heel account set <alias> --credential-host <host>", "Move its credential to heel's proxy"],
      ["heel account set <alias> --bin <path>", "Point a CLI at its binary again"],
      ["heel account remove <alias>", "Delete it, its credential and its grants"],
      ["heel account share <alias> --user <name>", "Let their agents use it; or unshare"],
      ["heel account approvers <alias> --user <name>", "Who decides its asks"],
      ["heel account sharing <alias>", "Who it's shared with"],
    ],
    examples: [
      ['printf %s "$TOKEN" | heel account set github --credential-stdin', "A new token"],
      ["heel account share github --group eng", ""],
      ["heel account approvers github --repo acme/api --user sam", "Sam decides for one repo"],
    ],
    flags: [
      ["--user <name>", "A person; repeat"],
      ["--group <group>", "A group; repeat"],
      ["--repo <owner/name>", "With approvers: only this repo"],
      ["--bin <path>", "The CLI's binary: the file, not a link"],
      ...CREDENTIAL_ROWS.filter(([flag]) => flag !== "--credential-env <NAME>"),
      ["--json", "With list: JSON for scripts"],
      CONFIG_ROW,
    ],
  },
  rules: {
    summary: "Check, test or draft your rules",
    usage: [
      ["heel rules check", "Validate org-rules.yaml and rules/<user>.yaml"],
      ['heel rules draft "<words>"', "Draft rules with your model; never saves"],
      ["heel rules test <cases.yaml>", "Run offline cases against the rules"],
      ["heel rules schema", "The rules JSON Schema, for editors"],
    ],
    examples: [
      ["heel rules check", ""],
      ['heel rules draft "ask me before any email leaves"', ""],
      ["heel rules test cases.yaml --user sam", ""],
    ],
    flags: [
      ["--user <user>", "Whose rules (default: the only one)"],
      ["--cases <cases.yaml>", "With draft: cases the draft must pass"],
      CONFIG_ROW,
    ],
  },
  pause: {
    summary: "Stop calls at once; resuming needs your passkey",
    usage: [
      ["heel pause --all", "Every call"],
      ["heel pause --agent <name>", "One agent's calls"],
      ["heel pause --account <alias>", "Calls to one account"],
      ["heel pause --owner <user>", "One person's agents"],
      ["heel pause list", ""],
    ],
    examples: [["heel pause --all", "Resume from the approval page"]],
    flags: [
      ["--all", "Everything"],
      ["--agent <name>", "One agent"],
      ["--account <alias>", "One account"],
      ["--owner <user>", "One person's agents"],
      ["--json", "With list: JSON for scripts"],
      CONFIG_ROW,
    ],
  },
  approvals: {
    summary: "Standing approvals: list or revoke",
    usage: [
      ["heel approvals list", ""],
      ["heel approvals revoke <id>", ""],
    ],
    examples: [["heel approvals list", ""]],
    flags: [["--json", "With list: JSON for scripts"], CONFIG_ROW],
  },
  audit: {
    summary: "Export the audit log",
    usage: [["heel audit export [flags]", "JSON Lines to stdout"]],
    examples: [
      ["heel audit export --since 7d > week.jsonl", ""],
      ["heel audit export --since 2026-01-01 --until 2026-02-01", ""],
    ],
    flags: [
      ["--since <time>", "ISO 8601, YYYY-MM-DD (UTC), or ago: 90m, 24h, 7d"],
      ["--until <time>", "The same forms"],
      ["--format jsonl", "The only format, for now"],
      CONFIG_ROW,
    ],
  },
};
