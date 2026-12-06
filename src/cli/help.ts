import { type Paint, pad } from "./style.ts";

/**
 * `heel help`: every command in one line each, grouped, with a few
 * examples first (clig.dev: lead with examples). A command's flags are in
 * `heel help <command>`, from usage.ts.
 */

const GROUPS: readonly { title: string; commands: readonly [string, string][] }[] = [
  {
    title: "Run heel",
    commands: [
      ["install", "Set heel up as its own user (sudo)"],
      ["init", "Set heel up as you, to try it"],
      ["start", "Run it in the background"],
      ["stop", "Stop it"],
      ["restart", "Stop, then start"],
      ["serve", "Run it in this terminal"],
      ["status", "What heel is doing"],
      ["harden", "Cloudflare Access and a rate limit (optional)"],
      ["tui", "Watch requests and calls live"],
      ["logs", "heel's log; -f follows it"],
      ["update", "Move to the newest version"],
    ],
  },
  {
    title: "Agents",
    commands: [
      ["agent", "Add, list, rename, rotate or revoke agents"],
      ["run", "Run a CLI as an agent, in heel's sandbox"],
    ],
  },
  {
    title: "Accounts",
    commands: [
      ["connect", "Connect an account, CLI or MCP server"],
      ["account", "List, change, share or remove accounts"],
    ],
  },
  {
    title: "Rules and approvals",
    commands: [
      ["rules", "Check, test or draft your rules"],
      ["approvals", "Standing approvals: list or revoke"],
      ["pause", "Stop every call, or one agent's"],
      ["audit", "Export the audit log"],
    ],
  },
  {
    title: "People",
    commands: [
      ["user", "People and their passkeys"],
      ["vault", "The master key"],
    ],
  },
];

const EXAMPLES: readonly [string, string][] = [
  ["heel agent add claude-code --client claude-code", "Give Claude Code a token"],
  ["gh auth token | heel connect github --as github --credential-stdin", "Connect GitHub"],
  ["heel run --account github -- gh pr list", "Run gh through heel"],
];

/** Pure: the whole help screen. */
export function renderHelp(p: Paint): string {
  const width = Math.max(...GROUPS.flatMap((g) => g.commands.map(([name]) => name.length))) + 4;
  const lines = ["", `  ${p.badge(" heel ")}  ${p.dim("access control for your ai agents")}`, ""];
  lines.push(`  ${p.bold("Examples")}`);
  for (const [run, why] of EXAMPLES) lines.push(`    ${p.dim("$")} ${run}`, `      ${p.dim(why)}`);
  for (const group of GROUPS) {
    lines.push("", `  ${p.bold(group.title)}`);
    for (const [name, why] of group.commands) lines.push(`    ${pad(p.cyan(name), width)}${why}`);
  }
  lines.push("", `  heel help <command>  ${p.dim("·")}  useheel.dev/docs`, "");
  return `${lines.join("\n")}\n`;
}
