import { createInterface } from "node:readline/promises";
import { AdminClientError } from "../admin/client.ts";
import { AdminSocketError } from "../admin/server.ts";
import { hasErrnoCode } from "../util/errno.ts";
import { checkKey, type KeyCheck } from "../vault/key-check.ts";
import { SecretFileError } from "../vault/secret-file.ts";
import { HEEL_VERSION } from "../version.ts";
import { accountCommand } from "./commands/account.ts";
import { agentCommand } from "./commands/agent.ts";
import { approvalsCommand } from "./commands/approvals.ts";
import { auditCommand } from "./commands/audit.ts";
import { connectCommand } from "./commands/connect.ts";
import { hardenCommand } from "./commands/harden.ts";
import { homeCommand } from "./commands/home.ts";
import { initCommand } from "./commands/init.ts";
import { installCommand } from "./commands/install.ts";
import { pauseCommand, resumeHint } from "./commands/pause.ts";
import { rulesCommand } from "./commands/rules.ts";
import { runCommand } from "./commands/run.ts";
import {
  logsCommand,
  restartCommand,
  serveCommand,
  startCommand,
  stopCommand,
} from "./commands/serve.ts";
import { statusCommand } from "./commands/status.ts";
import { tuiCommand } from "./commands/tui.ts";
import { updateCommand } from "./commands/update.ts";
import { userCommand } from "./commands/user.ts";
import { vaultCommand } from "./commands/vault.ts";
import { type CliIo, ConfigError, EXIT, RefusedError, stderrPaint, UsageError } from "./common.ts";
import { escalate } from "./escalate/escalate.ts";
import { asksForHelp } from "./escalate/route.ts";
import { onWindows } from "./escalate/windows.ts";
import { renderHelp } from "./help.ts";
import { askHidden, type HiddenAnswer } from "./hidden-input.ts";
import { type Paint, paint } from "./style.ts";
import { nearestCommand, usageFor, usageLines } from "./usage.ts";

/** The binary (bin/heel.js) takes the process runner and Claude Code's settings path from here, beside `main`. */
export { claudeSettingsPath } from "./claude-settings.ts";
export { runProgram } from "./clients.ts";
export { realHost } from "./escalate/real-host.ts";
export { realInstallSystem } from "./install/real-system.ts";
export { realWindowsSystem } from "./install/windows/system.ts";
export { wantsColor } from "./style.ts";

/** `CliIo.checkKey` for the `heel` binary: the service's own API, with the global fetch. */
export function checkKeyOnline(provider: string, key: string): Promise<KeyCheck> {
  return checkKey(provider, key, fetch);
}

/** `CliIo.askSecret` for the `heel` binary when stdin is a terminal: hidden input on it. */
export function askKeyInTerminal(prompt: string): Promise<HiddenAnswer> {
  return askHidden(prompt, process.stdin, process.stderr);
}

/** `CliIo.askYes` for the `heel` binary when stdin is a terminal: a question on stderr, no by default. */
export async function askYesInTerminal(question: string, color: boolean): Promise<boolean> {
  const p = paint(color);
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`  ${p.cyan("?")} ${p.bold(question)} ${p.dim("[y/N]")} `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

/** One command's usage lines, for after a usage error. */
function usageOf(command: string | undefined, p: Paint): string | null {
  if (command === undefined) return null;
  return usageLines(command, p);
}

/** `. Did you mean heel account?` for a near miss of a command; else a pointer to the list. */
function didYouMean(typed: string): string {
  const near = nearestCommand(typed);
  if (near === null) return ". Try heel help";
  return `. Did you mean heel ${near}?`;
}

/** An unexpected error, with its stack so the fault can be found. */
function faultText(error: unknown): string {
  if (error instanceof Error) return error.stack ?? error.message;
  return String(error);
}

async function dispatch(argv: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== undefined && command !== "help" && asksForHelp(rest)) {
    const usage = usageFor(command, paint(io.color === true));
    if (usage !== null) {
      io.stdout.write(usage);
      return EXIT.ok;
    }
  }
  switch (command) {
    case "serve":
      return serveCommand(rest, io);
    case "vault":
      return vaultCommand(rest, io);
    case "agent":
      return agentCommand(rest, io);
    case "connect":
      return connectCommand(rest, io);
    case "account":
      return accountCommand(rest, io);
    case "user":
      return userCommand(rest, io);
    case "pause":
      return pauseCommand(rest, io);
    case "approvals":
      return approvalsCommand(rest, io);
    case "resume":
    case "unpause":
      return resumeHint(io);
    case "rules":
      return rulesCommand(rest, io);
    case "audit":
      return auditCommand(rest, io);
    case "codemode-worker": {
      // Internal: heel starts this itself, under bubblewrap, for one script.
      // It never returns; it exits when the script ends.
      const { codemodeWorkerMain } = await import("../codemode/worker-main.ts");
      await codemodeWorkerMain();
      return new Promise<number>(() => {});
    }
    case "codemode-host": {
      // Internal: where bubblewrap isn't available, heel starts one when the first script
      // needs it, locked down with Node's permission model. It runs until heel closes it.
      const { codemodeHostMain } = await import("../codemode/host-main.ts");
      await codemodeHostMain();
      return new Promise<number>(() => {});
    }
    case "run":
      return runCommand(rest, io, { fetch, cwd: () => io.cwd?.() ?? process.cwd() });
    case "init":
      return initCommand(rest, io);
    case "install":
      return installCommand(rest, io);
    case "tui":
      return tuiCommand(rest, io);
    case "start":
      return startCommand(rest, io);
    case "stop":
      return stopCommand(rest, io);
    case "restart":
      return restartCommand(rest, io);
    case "logs":
      return logsCommand(rest, io);
    case "update":
      return updateCommand(rest, io);
    case "status":
      return statusCommand(rest, io);
    case "harden":
      return hardenCommand(rest, io);
    case "help":
      return helpCommand(rest[0], io);
    case "--help":
    case "-h":
      return helpCommand(undefined, io);
    case "--version":
      io.stdout.write(`${HEEL_VERSION}\n`);
      return EXIT.ok;
    case undefined:
      return homeCommand(io);
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}

/** `heel help`: the short list, or one command's flags. */
function helpCommand(command: string | undefined, io: CliIo): number {
  if (command === undefined) {
    io.stdout.write(renderHelp(paint(io.color === true)));
    return EXIT.ok;
  }
  const usage = usageFor(command, paint(io.color === true));
  if (usage === null) throw new UsageError(`no command "${command}"${didYouMean(command)}`);
  io.stdout.write(usage);
  return EXIT.ok;
}

/** The `heel` command. Returns the process exit code. */
export async function main(given: string[], givenIo: CliIo): Promise<number> {
  // --no-color, anywhere before a `--`, turns colour off (clig.dev).
  let end = given.indexOf("--");
  if (end === -1) end = given.length;
  const argv = given.filter((arg, i) => !(arg === "--no-color" && i < end));
  const off = argv.length !== given.length;
  const io = { ...givenIo, color: givenIo.color === true && !off };
  // Errors go to stderr; `heel:` turns red where heel's output has colour.
  const err = stderrPaint(io);
  const prefix = `${err.red("heel:")} `;
  try {
    // On Windows, where heel install set heel up, an admin command runs again elevated.
    const windows = await onWindows(argv, io, dispatch);
    if (windows !== null) return windows;
    // Where heel runs as its own user, an admin command runs again as that user.
    const elsewhere = await escalate(argv, given, io);
    if (elsewhere !== null) return elsewhere;
    return await dispatch(argv, io);
  } catch (error) {
    if (error instanceof UsageError) {
      // Only the command's own usage; the whole list buries the one line that matters.
      const command = argv[0];
      const usage = usageOf(command, err);
      if (usage !== null) {
        io.stderr.write(`${prefix}${error.message}\n${usage}`);
      } else {
        io.stderr.write(`${prefix}${error.message}${didYouMean(command ?? "")}\n`);
      }
      return EXIT.usage;
    }
    if (error instanceof AdminClientError || error instanceof AdminSocketError) {
      io.stderr.write(`${prefix}${error.message}\n`);
      return EXIT.unavailable;
    }
    // A configured secret (an OAuth client's, say) that's missing or unsafe: the fix is the file.
    if (error instanceof ConfigError || error instanceof SecretFileError) {
      io.stderr.write(`${prefix}${error.message}\n`);
      return EXIT.config;
    }
    if (error instanceof RefusedError) {
      io.stderr.write(`${prefix}${error.message}\n`);
      return EXIT.failed;
    }
    // A file heel can't create or open: the fix is a path, not a bug report.
    if (
      ["EACCES", "EPERM", "ENOENT", "EROFS"].some((code) => hasErrnoCode(error, code)) &&
      error instanceof Error &&
      "path" in error
    ) {
      let hint =
        "Set HEEL_HOME to a directory you own (for example ~/.heel), or point heel.yaml at one.";
      // heel install closes heel's folder to everyone but Administrators and heel's own account.
      if (
        (io.host?.platform ?? process.platform) === "win32" &&
        !hasErrnoCode(error, "ENOENT") &&
        !hasErrnoCode(error, "EROFS")
      ) {
        hint =
          "heel's files there are closed to your account. If heel install set it up, run this from a terminal opened with Run as administrator.";
      }
      io.stderr.write(`${prefix}${error.message}\n${hint}\n`);
      return EXIT.failed;
    }
    io.stderr.write(`${prefix}${faultText(error)}\n`);
    return EXIT.failed;
  }
}
