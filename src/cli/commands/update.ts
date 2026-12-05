import { parseArgs } from "node:util";
import { HEEL_VERSION } from "../../version.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  stderrPaint,
  UsageError,
} from "../common.ts";
import { type SystemHeel, systemHeel } from "../escalate/host.ts";
import { done, failed, nextHint, paint, warn } from "../style.ts";
import { configArgs, restartCommand } from "./serve.ts";

/** The heel `sudo heel install` set up, when this process isn't its user. */
function installedForAnother(io: CliIo): SystemHeel | null {
  if (io.host === undefined) return null;
  const system = systemHeel(io.host);
  if (system === null || system.homeUid === io.host.uid) return null;
  return system;
}

/** `heel update`: the newest heel from npm, installed the way this one was (src/cli/update.ts). */
export async function updateCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: { ...CONFIG_OPTION, check: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const p = paint(io.color === true);
  // heel's own user runs root's copy, which only `sudo heel install` moves, to npm's newest.
  const system = installedForAnother(io);
  if (system !== null && values.check !== true) {
    const { prefix, user } = system.layout;
    io.stdout.write(
      `heel runs as ${user}, from ${prefix}, which only root can change.\n${nextHint(p, ["sudo heel install"]).join("\n")}  ${p.dim("moves it to the newest heel and restarts it")}\n`,
    );
    return EXIT.ok;
  }
  const { checkMessage, latestVersion, runCommand, thisInstall, updatePlan } = await import(
    "../update.ts"
  );
  const asked = await latestVersion();
  if (!asked.ok) {
    io.stderr.write(
      `${failed(stderrPaint(io), `Couldn't ask npm for the newest version: ${asked.message}`)}\n`,
    );
    return EXIT.unavailable;
  }
  const latest = asked.version;
  if (values.check === true) {
    io.stdout.write(checkMessage(HEEL_VERSION, latest));
    return EXIT.ok;
  }
  const plan = updatePlan(thisInstall(), HEEL_VERSION, latest);
  if (plan.kind === "current") {
    io.stdout.write(`${done(p, plan.message.trimEnd())}\n`);
    return EXIT.ok;
  }
  if (plan.kind !== "run") {
    io.stdout.write(plan.message);
    return EXIT.ok;
  }
  io.stdout.write(plan.before);
  const code = await runCommand(plan.command, plan.args);
  if (code !== 0) {
    io.stderr.write(
      `${failed(stderrPaint(io), `The update didn't finish (${plan.command} ${plan.args.join(" ")} exited ${code}). heel ${HEEL_VERSION} is unchanged.`)}\n`,
    );
    return EXIT.failed;
  }
  io.stdout.write(`${done(p, plan.after.trimEnd())}\n`);
  // A heel that's running still runs the old code. One `heel start` put in
  // the background is restarted here, on the new version; one in a terminal
  // is the person's to restart.
  const config = configFrom(io, values.config);
  const { pingHeel } = await import("../background.ts");
  const running = await pingHeel(config);
  if (running === null) return EXIT.ok;
  if (running.background !== true) {
    io.stdout.write(
      `${warn(p, "heel serve is still running the old version: stop it (Ctrl-C) and start it again.")}\n`,
    );
    return EXIT.ok;
  }
  io.stdout.write("Restarting heel in the background on the new version…\n");
  // It already ran as whoever started it, so it starts again the same way.
  return restartCommand([...configArgs(values.config), "--as-me"], io);
}
