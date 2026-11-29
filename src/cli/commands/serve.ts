import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createLogger } from "../../log.ts";
import { type RunningHeel, startHeel } from "../../serve.ts";
import { HEEL_VERSION } from "../../version.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  UsageError,
} from "../common.ts";

/**
 * Running heel: `heel serve` in this terminal, and `heel start`, `stop`,
 * `restart` and `logs` for heel in the background.
 */

function waitForShutdownSignal(): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    const onSignal = (signal: NodeJS.Signals): void => {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      resolve(signal);
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  });
}

export async function serveCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, watch: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const config = configFrom(io, values.config);
  const log = createLogger(config.log.level);
  const heel = await startHeel({
    config,
    env: io.env,
    log,
    version: HEEL_VERSION,
    watch: values.watch ?? false,
  });
  io.stderr.write(startupBanner(config.publicUrl, heel.planes, config.agentPublicUrl));
  const signal = await waitForShutdownSignal();
  log.info({ signal }, "shutting down");
  await heel.close();
  return EXIT.ok;
}

/** `heel start`: `heel serve` in the background (src/cli/background.ts). */
function whereRunning(background: boolean | undefined): string {
  if (background === true) return " in the background";
  return " (heel serve, in another terminal)";
}

/** `--config <file>` to pass on to another command, when one was given. */
export function configArgs(config: string | undefined): string[] {
  if (config === undefined) return [];
  return ["--config", config];
}

/** `-n`: how many lines of the log to show first; 50 unless it says. */
function lineCount(text: string | undefined): number {
  if (text === undefined) return 50;
  return Number.parseInt(text, 10);
}

export async function startCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, watch: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const config = configFrom(io, values.config);
  const { logFileOf, startInBackground } = await import("../background.ts");
  const serveArgs: string[] = [];
  if (values.watch === true) serveArgs.push("--watch");
  if (values.config !== undefined) serveArgs.push("--config", resolve(values.config));
  const outcome = await startInBackground(config, io.env, serveArgs);
  const logs = logFileOf(config);
  switch (outcome.kind) {
    case "already":
      io.stdout.write(
        `heel ${outcome.ping.version ?? ""} is already running${whereRunning(outcome.ping.background)}.\n`,
      );
      return EXIT.ok;
    case "failed":
      io.stderr.write(`heel: heel didn't start: ${outcome.reason}. See: heel logs\n  (${logs})\n`);
      return EXIT.unavailable;
    case "started":
      io.stdout.write(
        [
          `heel is running in the background (pid ${outcome.pid}).`,
          `  Approve requests:   open ${config.publicUrl.origin}`,
          `  Agents connect to:  ${agentAddress(config.agentPublicUrl, `http://${config.listen.agent.host}:${config.listen.agent.port}`)}`,
          "  Live logs:          heel logs -f",
          "  Stop:               heel stop",
          "",
        ].join("\n"),
      );
      return EXIT.ok;
  }
}

/** `heel stop`: the running heel, wherever it was started. */
export async function stopCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({ args, options: CONFIG_OPTION, allowPositionals: true, strict: true }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const config = configFrom(io, values.config);
  const { stopHeel } = await import("../background.ts");
  const outcome = await stopHeel(config);
  switch (outcome.kind) {
    case "not_running":
      io.stdout.write("heel isn't running.\n");
      return EXIT.ok;
    case "stopped":
      io.stdout.write(`heel stopped (pid ${outcome.pid}).\n`);
      return EXIT.ok;
    case "failed":
      io.stderr.write(`heel: couldn't stop heel: ${outcome.reason}\n`);
      return EXIT.failed;
  }
}

export async function restartCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, watch: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  const stopped = await stopCommand(configArgs(values.config), io);
  if (stopped !== EXIT.ok) return stopped;
  return startCommand(args, io);
}

/** `heel logs`: the background heel's log, readable; `-f` follows it. */
export async function logsCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        ...CONFIG_OPTION,
        follow: { type: "boolean", short: "f" },
        lines: { type: "string", short: "n" },
        json: { type: "boolean" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const count = lineCount(values.lines);
  if (!Number.isInteger(count) || count < 0) throw new UsageError("-n takes a number of lines");
  const config = configFrom(io, values.config);
  const { followFile, formatLogLine, lastLines, logFileOf, pingHeel } = await import(
    "../background.ts"
  );
  const file = logFileOf(config);
  const show = (line: string) => {
    if (values.json === true) io.stdout.write(`${line}\n`);
    else io.stdout.write(`${formatLogLine(line)}\n`);
  };
  if (!existsSync(file)) {
    const ping = await pingHeel(config);
    if (ping !== null) {
      io.stderr.write(
        "This heel runs in a terminal (heel serve), so its log is there. For a log here, run it with: heel start\n",
      );
      return EXIT.ok;
    }
    io.stderr.write("heel has no log yet. Start it in the background with: heel start\n");
    if (values.follow === true) return EXIT.unavailable;
    return EXIT.ok;
  }
  for (const line of lastLines(file, count)) show(line);
  if (values.follow !== true) return EXIT.ok;
  await followFile(file, statSync(file).size, show);
  return EXIT.ok;
}

/**
 * Pure: the address agents add, the way `heel init` prints it: on a server
 * that's `agent_public_url` (an agent on this machine reaches the local port
 * anyway, but one elsewhere can't), else the local agent port.
 */
export function agentAddress(agentPublicUrl: URL | null, local: string): string {
  return new URL("/mcp", agentPublicUrl ?? local).href;
}

/**
 * Pure: the plain lines `heel serve` prints once it is up, after the JSON
 * logs, so a person sees where to go without reading them.
 */
export function startupBanner(
  publicUrl: URL,
  planes: Pick<RunningHeel["planes"], "agent" | "human">,
  agentPublicUrl: URL | null = null,
): string {
  const lines = ["", "heel is running."];
  if (planes.human.state === "listening") {
    lines.push(`  Approve requests:   open ${publicUrl.origin}`);
  } else {
    lines.push(`  Approval page:      off (${planes.human.reason})`);
  }
  if (planes.agent.state === "listening") {
    lines.push(`  Agents connect to:  ${agentAddress(agentPublicUrl, planes.agent.url)}`);
  } else {
    lines.push(`  Agent port:         off (${planes.agent.reason})`);
  }
  lines.push("  Stop with Ctrl-C. To run it in the background instead: heel start", "");
  return `${lines.join("\n")}\n`;
}
