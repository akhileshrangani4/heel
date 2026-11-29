import { parseArgs } from "node:util";
import type { AdminResults } from "../../admin/protocol.ts";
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
      line: [
        `  Code mode: can't run: ${reason}${reason.includes("heel logs") ? "" : " (more in: heel logs)"}`,
      ],
    };
  }
  return {
    warning: "",
    line: [`  Code mode: ${codeMode.state === "ready" ? "ready" : "checking…"}`],
  };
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
    `heel ${ping.version ?? ""} is running${ping.vault === "unavailable" ? ", but the vault is closed (no master key)" : codeMode.warning}.`,
    `  Passkeys:  ${ping.passkeys === 0 ? "none yet: run heel user enroll owner and open its link" : (ping.passkeys ?? "?")}`,
    `  Notified:  ${
      ping.notifiedDevices === undefined
        ? "?"
        : ping.notifiedDevices === 0
          ? "no device yet: turn on notifications under Settings, Devices"
          : `${ping.notifiedDevices} device${ping.notifiedDevices === 1 ? "" : "s"}`
    }`,
    `  Agents:    ${agents.filter((a) => a.revokedAt === null).length}`,
    `  Accounts:  ${accounts.length}${
      accounts.some((a) => a.status !== "active")
        ? ` (${accounts.filter((a) => a.status !== "active").length} need sign-in)`
        : ""
    }`,
    `  Paused:    ${pauses.length === 0 ? "nothing" : pauses.map((p) => (p.scope === "global" ? "everything" : `${p.scope} ${p.targetName}`)).join(", ")}`,
    `  Waiting:   ${waiting.length === 0 ? "nothing" : `${waiting.length} request${waiting.length === 1 ? "" : "s"}`}`,
    ...waiting.slice(0, 5).map((a) => `    ${a.summary}\n      ${a.url}`),
    ...(waiting.length > 5 ? [`    and ${waiting.length - 5} more: heel tui`] : []),
    `  From agents: ${proposals.length === 0 ? "nothing" : `${proposals.length} waiting for you to decide`}`,
    ...proposals.slice(0, 5).map((p) => `    ${p.summary}\n      ${p.url}`),
    ...(proposals.length > 5 ? [`    and ${proposals.length - 5} more: heel tui`] : []),
    ...codeMode.line,
    `  Scripts:   ${scripts.length === 0 ? "none running" : `${scripts.length} in the background (stop them on the Agents page)`}`,
    ...scripts.map(
      (s) =>
        `    ${s.agentName}: ${s.status === "parked" ? "waiting for approval" : "running"}, ${s.calls} ${s.calls === 1 ? "call" : "calls"}`,
    ),
  ];
  io.stdout.write(`${lines.join("\n")}\n`);
  return EXIT.ok;
}
