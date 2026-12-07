import { parseArgs } from "node:util";
import { adminAddress } from "../../admin/client.ts";
import type { AdminResults } from "../../admin/protocol.ts";
import { sandboxOffText } from "../../admin/sandbox-state.ts";
import { loadRuleFiles, rulesPaths } from "../../config/rules.ts";
import { accountNeeds, accountNeedsText } from "../../core/account-needs.ts";
import { toolNameWarnings } from "../../core/rules/tool-names.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  UsageError,
} from "../common.ts";
import { listedTools } from "../rules-report.ts";
import { type Paint, pad, paint, wrapText } from "../style.ts";
import { checkTunnel, type TunnelStatus } from "../tunnel-check.ts";
import { binaryMissing } from "./account.ts";

/** What `heel status` says about code mode: ping's `codeMode`, from heel's startup check. */
type CodeModeStatus = { state: string; reason?: string } | null | undefined;

/** Pure: code mode's value, and the problem to show under Needs you; null from a heel with no check. */
export function codeModeStatus(
  codeMode: CodeModeStatus,
): { value: string; problem: string | null } | null {
  if (codeMode === null || codeMode === undefined) return null;
  if (codeMode.state === "broken") {
    const reason = codeMode.reason ?? "no reason given";
    return {
      value: "can't run",
      problem: `Code mode can't run, so every run_code call fails: ${reason}${logsHint(reason)}`,
    };
  }
  return { value: readyWord(codeMode.state), problem: null };
}

/** What `heel status` says about the sandbox: ping's `sandbox`, from heel's boot probe. */
type SandboxStatus =
  | { state: string; reason?: string; code?: string; warning?: string }
  | null
  | undefined;

/** Pure: heel run's value (it covers local MCP servers too) and any problem; null from an older heel. */
export function heelRunStatus(
  sandbox: SandboxStatus,
): { value: string; problem: string | null } | null {
  if (sandbox === null || sandbox === undefined) return null;
  if (sandbox.state === "unavailable") {
    const reason = sandboxOffText(sandbox.reason ?? "no reason given", sandbox.code);
    return { value: "can't work here", problem: `heel run can't work on this host: ${reason}` };
  }
  return { value: readyWord(sandbox.state), problem: sandbox.warning ?? null };
}

function logsHint(reason: string): string {
  if (reason.includes("heel logs")) return "";
  return " (more in: heel logs)";
}

function readyWord(state: string): string {
  if (state === "ready") return "ready";
  return "checking…";
}

function count(n: number, one: string, many = `${one}s`): string {
  if (n === 1) return `${n} ${one}`;
  return `${n} ${many}`;
}

function pauseName(pause: AdminResults["pause.list"][number]): string {
  if (pause.scope === "global") return "everything";
  return `${pause.scope} ${pause.targetName}`;
}

function nothingOr(n: number, text: string): string {
  if (n === 0) return "nothing";
  return text;
}

function scriptState(status: string): string {
  if (status === "parked") return "waiting for approval";
  return "running";
}

/** Everything `heel status` shows, as the admin socket answers it. */
export interface StatusInput {
  url: string;
  ping: Partial<AdminResults["ping"]>;
  approvals: AdminResults["approvals.list"];
  agents: AdminResults["agent.list"];
  accounts: AdminResults["account.list"];
  pauses: AdminResults["pause.list"];
  proposals: AdminResults["proposals.list"];
  scripts: AdminResults["scripts.list"];
  /** Rules naming a tool their MCP account doesn't have, as `file:line: problem` (#395). */
  toolWarnings?: readonly string[];
  /** What the Cloudflare tunnel exposes, when heel runs one (#384). */
  tunnel?: TunnelStatus;
}

/** Pure: the things you need to do something about, most urgent first. */
function needsYou(input: StatusInput): string[] {
  const { ping, url } = input;
  const needs: string[] = [];
  if (ping.vault === "unavailable") needs.push("The vault is closed: heel has no master key.");
  if (ping.passkeys === 0 && (ping.retiredPasskeys ?? 0) > 0) {
    needs.push(
      "Every passkey was made for an old address, so nobody can approve: heel user enroll owner",
    );
  } else if (ping.passkeys === 0) {
    needs.push("No passkey yet, so nobody can approve: heel user enroll owner");
  }
  if (ping.notifiedDevices === 0 && ping.passkeys !== 0) {
    needs.push(`Turn on notifications to approve from your phone: ${url}/settings`);
  }
  needs.push(...(input.tunnel?.problems ?? []));
  needs.push(...binaryMissing(input.accounts));
  needs.push(...toolNeeds(input.toolWarnings ?? []));
  for (const status of [codeModeStatus(ping.codeMode), heelRunStatus(ping.sandbox)]) {
    if (status?.problem) needs.push(status.problem);
  }
  return needs;
}

function toolNeeds(warnings: readonly string[]): string[] {
  const shown = warnings.slice(0, 3);
  if (warnings.length > 3) shown.push(`And ${warnings.length - 3} more: heel rules check`);
  return shown;
}

/** Pure: calls and requests waiting for you, five of each; the rest are in heel tui. */
function waitingItems(items: readonly { summary: string; url: string }[], p: Paint): string[] {
  const shown = items
    .slice(0, 5)
    .flatMap((i) => [`    ${p.amber("●")} ${i.summary}`, `      ${p.dim(i.url)}`]);
  if (items.length > 5) shown.push(`    ${p.dim(`and ${items.length - 5} more: heel tui`)}`);
  return shown;
}

/** A "Needs you" item's first line gets the mark; the rest line up under its text. */
function bullet(line: number, p: Paint): string {
  if (line === 0) return p.amber("!");
  return " ";
}

/** Pure: the passkeys that work here, and how many an address move retired: "1 (1 retired)". */
export function passkeyWords(ping: Partial<AdminResults["ping"]>): string {
  const usable = String(ping.passkeys ?? "?");
  const retired = ping.retiredPasskeys ?? 0;
  if (retired === 0) return usable;
  return `${usable} (${retired} retired)`;
}

/** Pure: the whole `heel status` screen. */
export function renderStatus(input: StatusInput, p: Paint): string {
  const { ping } = input;
  const waiting = input.approvals.filter((a) => a.status === "pending");
  const accountsNeed = accountNeedsText(accountNeeds(input.accounts));
  let signIn = "";
  if (accountsNeed !== "") signIn = p.amber(`  ${accountsNeed}`);
  const rows: [string, string][] = [
    ["Agents", String(input.agents.filter((a) => a.revokedAt === null).length)],
    ["Accounts", `${input.accounts.length}${signIn}`],
    ["Waiting", nothingOr(waiting.length, p.amber(count(waiting.length, "call")))],
    [
      "Requests",
      nothingOr(input.proposals.length, p.amber(count(input.proposals.length, "request"))),
    ],
    ["Paused", nothingOr(input.pauses.length, p.amber(input.pauses.map(pauseName).join(", ")))],
    ["Passkeys", passkeyWords(ping)],
    ["Devices", String(ping.notifiedDevices ?? "?")],
    ...(input.tunnel?.rows ?? []),
  ];
  const code = codeModeStatus(ping.codeMode);
  if (code !== null) rows.push(["Code mode", code.value]);
  const run = heelRunStatus(ping.sandbox);
  if (run !== null) rows.push(["heel run", run.value]);
  rows.push([
    "Scripts",
    nothingOr(
      input.scripts.length,
      `${input.scripts.length} running (stop them on the Agents page)`,
    ),
  ]);
  const needs = needsYou(input);
  const lines = [
    "",
    `  ${p.badge(" heel ")}  ${p.dim(`v${ping.version ?? ""}`)}  ${p.green("●")} running  ${p.cyan(input.url)}`,
  ];
  if (needs.length > 0) {
    lines.push(
      "",
      `  ${p.bold("Needs you")}`,
      ...needs.flatMap((n) => wrapText(n, 72).map((l, i) => `    ${bullet(i, p)} ${l}`)),
    );
  }
  if (waiting.length + input.proposals.length > 0) {
    lines.push(
      "",
      `  ${p.bold("Waiting for you")}`,
      ...waitingItems(waiting, p),
      ...waitingItems(input.proposals, p),
    );
  }
  lines.push("", ...rows.map(([label, value]) => `  ${p.dim(pad(label, 11))}${value}`));
  for (const s of input.scripts) {
    lines.push(`    ${s.agentName}: ${scriptState(s.status)}, ${count(s.calls, "call")}`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

/** `heel status`: the same picture as the TUI's header. */
export async function statusCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const config = configFrom(io, values.config);
  const input: StatusInput = {
    url: config.publicUrl.origin,
    // An older heel may leave some of these out.
    ping: await admin(config, { method: "ping" }),
    approvals: await admin(config, { method: "approvals.list" }),
    agents: await admin(config, { method: "agent.list" }),
    accounts: await admin(config, { method: "account.list" }),
    pauses: await admin(config, { method: "pause.list" }),
    proposals: await admin(config, { method: "proposals.list" }),
    scripts: await admin(config, { method: "scripts.list" }),
    toolWarnings: toolNameWarnings(
      loadRuleFiles(rulesPaths(config.home)).set,
      await listedTools(adminAddress(config)),
    ),
    ...(config.tunnel.cloudflare !== null && {
      tunnel: await checkTunnel(config, io.fetch ?? fetch),
    }),
  };
  io.stdout.write(renderStatus(input, paint(io.color === true)));
  return EXIT.ok;
}
