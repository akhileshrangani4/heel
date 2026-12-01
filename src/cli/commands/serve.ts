import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createLogger } from "../../log.ts";
import { type RunningHeel, startHeel } from "../../serve.ts";
import { HEEL_VERSION } from "../../version.ts";
import { asMeFlag, refuseAsPerson } from "../as-me.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  stderrPaint,
  UsageError,
} from "../common.ts";
import { done, failed, fields, nextHint, type Paint, paint, warn } from "../style.ts";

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

/** What serve, start and restart take: `--as-me` lets heel run as the person's own account. */
const RUN_OPTIONS = {
  ...CONFIG_OPTION,
  watch: { type: "boolean" },
  "as-me": { type: "boolean" },
} as const;

function parseRun(args: string[]) {
  return parseOrUsage(() =>
    parseArgs({ args, options: RUN_OPTIONS, allowPositionals: true, strict: true }),
  );
}

export async function serveCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseRun(args);
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  refuseAsPerson(io, "serve", values["as-me"]);
  const config = configFrom(io, values.config);
  const log = createLogger(config.log.level);
  const heel = await startHeel({
    config,
    env: io.env,
    log,
    version: HEEL_VERSION,
    watch: values.watch ?? false,
  });
  io.stderr.write(
    startupBanner(config.publicUrl, heel.planes, config.agentPublicUrl, stderrPaint(io), {
      start: `heel start${asMeFlag(io)}`,
    }),
  );
  const signal = await waitForShutdownSignal();
  log.info({ signal }, "shutting down");
  await heel.close();
  return EXIT.ok;
}

function versioned(version: string | undefined): string {
  if (version === undefined || version === "") return "heel";
  return `heel ${version}`;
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
  const { values, positionals } = parseRun(args);
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  refuseAsPerson(io, "start", values["as-me"]);
  const config = configFrom(io, values.config);
  const { logFileOf, startInBackground } = await import("../background.ts");
  const serveArgs: string[] = [];
  if (values.watch === true) serveArgs.push("--watch");
  if (values["as-me"] === true) serveArgs.push("--as-me");
  if (values.config !== undefined) serveArgs.push("--config", resolve(values.config));
  const outcome = await startInBackground(config, io.env, serveArgs);
  const logs = logFileOf(config);
  const p = paint(io.color === true);
  switch (outcome.kind) {
    case "already":
      io.stdout.write(
        `${done(p, `${versioned(outcome.ping.version)} is already running${whereRunning(outcome.ping.background)}`)}\n`,
      );
      return EXIT.ok;
    case "failed": {
      const err = stderrPaint(io);
      io.stderr.write(
        `${failed(err, `heel didn't start: ${outcome.reason}`)}\n${nextHint(err, ["heel logs"]).join("\n")}  ${err.dim(logs)}\n`,
      );
      return EXIT.unavailable;
    }
    case "started": {
      const agents = `http://${config.listen.agent.host}:${config.listen.agent.port}`;
      io.stdout.write(
        [
          done(p, `heel is running in the background ${p.dim(`(pid ${outcome.pid})`)}`),
          "",
          ...fields(p, [
            ["Approve at", p.cyan(config.publicUrl.origin)],
            ["Agent URL", agentAddress(config.agentPublicUrl, agents)],
            ["Logs", "heel logs -f"],
            ["Stop", "heel stop"],
          ]),
          "",
        ].join("\n"),
      );
      return EXIT.ok;
    }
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
  const p = paint(io.color === true);
  switch (outcome.kind) {
    case "not_running":
      io.stdout.write(`${p.dim("heel isn't running.")}\n`);
      return EXIT.ok;
    case "stopped":
      io.stdout.write(`${done(p, `heel stopped ${p.dim(`(pid ${outcome.pid})`)}`)}\n`);
      return EXIT.ok;
    case "failed":
      io.stderr.write(`${failed(stderrPaint(io), `Couldn't stop heel: ${outcome.reason}`)}\n`);
      return EXIT.failed;
  }
}

export async function restartCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseRun(args);
  // Before stopping: a heel that won't start again stays running.
  refuseAsPerson(io, "restart", values["as-me"]);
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
    const p = stderrPaint(io);
    const ping = await pingHeel(config);
    if (ping !== null) {
      io.stderr.write(
        `${warn(p, "This heel runs in a terminal (heel serve), so its log is there")}\n${nextHint(p, ["heel start"]).join("\n")}  ${p.dim("for a log here")}\n`,
      );
      return EXIT.ok;
    }
    io.stderr.write(
      `${warn(p, "heel has no log yet")}\n${nextHint(p, ["heel start"]).join("\n")}\n`,
    );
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

function offText(p: Paint, reason: string): string {
  return `${p.amber("off")} ${p.dim(`(${reason})`)}`;
}

/**
 * Pure: the plain lines `heel serve` prints once it is up, after the JSON
 * logs, so a person sees where to go without reading them.
 */
export function startupBanner(
  publicUrl: URL,
  planes: Pick<RunningHeel["planes"], "agent" | "human">,
  agentPublicUrl: URL | null = null,
  p: Paint = paint(false),
  /** What starts heel in the background, as this person types it. */
  hints: { start: string } = { start: "heel start" },
): string {
  let approve = p.cyan(publicUrl.origin);
  if (planes.human.state !== "listening") approve = offText(p, planes.human.reason);
  let agents: string;
  if (planes.agent.state === "listening") agents = agentAddress(agentPublicUrl, planes.agent.url);
  else agents = offText(p, planes.agent.reason);
  const lines = [
    "",
    done(p, "heel is running"),
    "",
    ...fields(p, [
      ["Approve at", approve],
      ["Agent URL", agents],
    ]),
    "",
    `  ${p.dim("Ctrl-C stops it. To run it in the background instead:")} ${hints.start}`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}
