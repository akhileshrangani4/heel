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
import { initCommand } from "./commands/init.ts";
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
import { type CliIo, ConfigError, EXIT, RefusedError, UsageError } from "./common.ts";
import { nearestCommand, USAGE, usageFor } from "./usage.ts";

export { agentMcpUrl } from "../gateway/mcp-url.ts";
export { addToClient, runProgram } from "./clients.ts";
export { type CliIo, EXIT } from "./common.ts";

/** `CliIo.checkKey` for the `heel` binary: the service's own API, with the global fetch. */
export function checkKeyOnline(provider: string, key: string): Promise<KeyCheck> {
  return checkKey(provider, key, fetch);
}

/** `--help` or `-h` among a command's own arguments; for `heel run`, only before `--`. */
function asksForHelp(rest: readonly string[]): boolean {
  const own = rest.includes("--") ? rest.slice(0, rest.indexOf("--")) : rest;
  return own.includes("--help") || own.includes("-h");
}

async function dispatch(argv: string[], io: CliIo): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== undefined && command !== "help" && asksForHelp(rest)) {
    const usage = usageFor(command);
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
    case "help": {
      const usage = rest[0] === undefined ? null : usageFor(rest[0]);
      io.stdout.write(usage ?? USAGE);
      return EXIT.ok;
    }
    case "--help":
    case "-h":
      io.stdout.write(USAGE);
      return EXIT.ok;
    case "--version":
      io.stdout.write(`${HEEL_VERSION}\n`);
      return EXIT.ok;
    default:
      throw new UsageError(
        command === undefined ? "missing command" : `unknown command "${command}"`,
      );
  }
}

/** The `heel` command. Returns the process exit code. */
export async function main(argv: string[], io: CliIo): Promise<number> {
  try {
    return await dispatch(argv, io);
  } catch (error) {
    if (error instanceof UsageError) {
      // Only the command's own usage; the whole list buries the one line that matters.
      const command = argv[0];
      const usage = command === undefined ? null : usageFor(command);
      if (usage !== null || command === undefined || command.startsWith("-")) {
        io.stderr.write(`heel: ${error.message}\n\n${usage ?? USAGE}`);
      } else {
        const near = nearestCommand(command);
        io.stderr.write(
          `heel: ${error.message}${near === null ? "" : `. Did you mean heel ${near}?`}\n` +
            "Every command: heel help\n",
        );
      }
      return EXIT.usage;
    }
    if (error instanceof AdminClientError || error instanceof AdminSocketError) {
      io.stderr.write(`heel: ${error.message}\n`);
      return EXIT.unavailable;
    }
    // A configured secret (an OAuth client's, say) that's missing or unsafe: the fix is the file.
    if (error instanceof ConfigError || error instanceof SecretFileError) {
      io.stderr.write(`heel: ${error.message}\n`);
      return EXIT.config;
    }
    if (error instanceof RefusedError) {
      io.stderr.write(`heel: ${error.message}\n`);
      return EXIT.failed;
    }
    // A file heel can't create or open: the fix is a path, not a bug report.
    if (
      ["EACCES", "EPERM", "ENOENT", "EROFS"].some((code) => hasErrnoCode(error, code)) &&
      error instanceof Error &&
      "path" in error
    ) {
      io.stderr.write(
        `heel: ${error.message}\nSet HEEL_HOME to a directory you own (for example ~/.heel), or point heel.yaml at one.\n`,
      );
      return EXIT.failed;
    }
    // Unexpected: show the stack so the fault can be found.
    io.stderr.write(
      `heel: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    return EXIT.failed;
  }
}
