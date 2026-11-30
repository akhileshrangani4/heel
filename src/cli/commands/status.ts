import { parseArgs } from "node:util";
import type { AdminResults } from "../../admin/protocol.ts";
import { OUTSIDE_SANDBOX } from "../../definitions/sandbox-choice.ts";
import {
  admin,
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  UsageError,
} from "../common.ts";

/** What `heel status` says about code mode: ping's `codeMode`, from heel's startup check. */
type CodeModeStatus = { state: string; reason?: string } | null | undefined;

/** Pure: the headline's warning and the `Code mode:` line; nothing from a heel that has no check. */
export function codeModeStatus(codeMode: CodeModeStatus): { warning: string; line: string[] } {
  if (codeMode === null || codeMode === undefined) return { warning: "", line: [] };
  if (codeMode.state === "broken") {
    const reason = codeMode.reason ?? "no reason given";
    return {
      warning: ", but code mode can't run, so every run_code call fails",
      line: [`  Code mode: can't run: ${reason}${logsHint(reason)}`],
    };
  }
  return {
    warning: "",
    line: [`  Code mode: ${readyWord(codeMode.state)}`],
  };
}

/** What `heel status` says about the sandbox: ping's `sandbox`, from heel's boot probe. */
type SandboxStatus = { state: string; reason?: string } | null | undefined;

/** Pure: the `heel run:` line, which also covers local MCP servers; nothing from an older heel. */
export function heelRunStatus(sandbox: SandboxStatus): string[] {
  if (sandbox === null || sandbox === undefined) return [];
  if (sandbox.state === "unavailable") {
    const reason = sandbox.reason ?? "no reason given";
    return [`  heel run:  can't work on this host: ${reason}. Run heel on Linux or in Docker`];
  }
  return [`  heel run:  ${readyWord(sandbox.state)}`];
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

function runningWarning(ping: Partial<AdminResults["ping"]>, codeModeWarning: string): string {
  if (ping.vault === "unavailable") return ", but the vault is closed (no master key)";
  return codeModeWarning;
}

function passkeysText(passkeys: number | undefined): string {
  if (passkeys === 0) return "none yet: run heel user enroll owner and open its link";
  return String(passkeys ?? "?");
}

function notifiedText(devices: number | undefined): string {
  if (devices === undefined) return "?";
  if (devices === 0) return "no device yet: turn on notifications under Settings, Devices";
  return count(devices, "device");
}

function signInNote(accounts: AdminResults["account.list"]): string {
  const signedOut = accounts.filter((a) => a.status !== "active").length;
  if (signedOut > 0) return ` (${signedOut} need sign-in)`;
  return "";
}

/** Pure: one line per account its owner chose to run outside the sandbox, so it's never hidden. */
export function outsideSandboxLines(
  accounts: readonly { alias: string; outsideSandbox?: boolean }[],
): string[] {
  return accounts
    .filter((account) => account.outsideSandbox === true)
    .map((account) => `    ${account.alias} ${OUTSIDE_SANDBOX}`);
}

function pausedText(pauses: AdminResults["pause.list"]): string {
  if (pauses.length === 0) return "nothing";
  return pauses.map(pauseName).join(", ");
}

function pauseName(pause: AdminResults["pause.list"][number]): string {
  if (pause.scope === "global") return "everything";
  return `${pause.scope} ${pause.targetName}`;
}

function waitingText(waiting: number): string {
  if (waiting === 0) return "none waiting for approval";
  return `${waiting} waiting for approval`;
}

/** Rule proposals and connection requests. */
function proposalsText(proposals: number): string {
  if (proposals === 0) return "nothing to decide";
  return `${count(proposals, "request")} to decide`;
}

/** The status lists five; the rest are in heel tui. */
function moreLine(total: number): string[] {
  if (total > 5) return [`    and ${total - 5} more: heel tui`];
  return [];
}

function scriptsText(scripts: number): string {
  if (scripts === 0) return "none running";
  return `${scripts} in the background (stop them on the Agents page)`;
}

function scriptLine(script: AdminResults["scripts.list"][number]): string {
  return `    ${script.agentName}: ${scriptState(script.status)}, ${count(script.calls, "call")}`;
}

function scriptState(status: string): string {
  if (status === "parked") return "waiting for approval";
  return "running";
}

/** `heel status`: the same picture as the TUI's header, as plain lines. */
export async function statusCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const config = configFrom(io, values.config);
  // An older heel may leave some of these out.
  const ping: Partial<AdminResults["ping"]> = await admin(config, { method: "ping" });
  const codeMode = codeModeStatus(ping.codeMode);
  const approvals = await admin(config, { method: "approvals.list" });
  const agents = await admin(config, { method: "agent.list" });
  const accounts = await admin(config, { method: "account.list" });
  const pauses = await admin(config, { method: "pause.list" });
  const proposals = await admin(config, { method: "proposals.list" });
  const scripts = await admin(config, { method: "scripts.list" });
  const waiting = approvals.filter((a) => a.status === "pending");
  const lines = [
    `heel ${ping.version ?? ""} is running${runningWarning(ping, codeMode.warning)}.`,
    `  Passkeys:  ${passkeysText(ping.passkeys)}`,
    `  Notified:  ${notifiedText(ping.notifiedDevices)}`,
    `  Agents:    ${agents.filter((a) => a.revokedAt === null).length}`,
    `  Accounts:  ${accounts.length}${signInNote(accounts)}`,
    ...outsideSandboxLines(accounts),
    `  Paused:    ${pausedText(pauses)}`,
    `  Calls:     ${waitingText(waiting.length)}`,
    ...waiting.slice(0, 5).map((a) => `    ${a.summary}\n      ${a.url}`),
    ...moreLine(waiting.length),
    `  From agents: ${proposalsText(proposals.length)}`,
    ...proposals.slice(0, 5).map((p) => `    ${p.summary}\n      ${p.url}`),
    ...moreLine(proposals.length),
    ...codeMode.line,
    ...heelRunStatus(ping.sandbox),
    `  Scripts:   ${scriptsText(scripts.length)}`,
    ...scripts.map(scriptLine),
  ];
  io.stdout.write(`${lines.join("\n")}\n`);
  return EXIT.ok;
}
