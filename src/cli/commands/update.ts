import { parseArgs } from "node:util";
import { HEEL_VERSION } from "../../version.ts";
import {
  type CliIo,
  CONFIG_OPTION,
  configFrom,
  EXIT,
  parseOrUsage,
  UsageError,
} from "../common.ts";
import { configArgs, restartCommand } from "./serve.ts";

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
  const { checkMessage, latestVersion, runCommand, thisInstall, updatePlan } = await import(
    "../update.ts"
  );
  let latest: string;
  try {
    latest = await latestVersion();
  } catch (error) {
    io.stderr.write(`heel: couldn't ask npm for the newest version: ${errorText(error)}\n`);
    return EXIT.unavailable;
  }
  if (values.check === true) {
    io.stdout.write(checkMessage(HEEL_VERSION, latest));
    return EXIT.ok;
  }
  const plan = updatePlan(thisInstall(), HEEL_VERSION, latest);
  if (plan.kind !== "run") {
    io.stdout.write(plan.message);
    return EXIT.ok;
  }
  io.stdout.write(plan.before);
  const code = await runCommand(plan.command, plan.args);
  if (code !== 0) {
    io.stderr.write(
      `heel: the update didn't finish (${plan.command} ${plan.args.join(" ")} exited ${code}). heel ${HEEL_VERSION} is unchanged.\n`,
    );
    return EXIT.failed;
  }
  io.stdout.write(plan.after);
  // A heel that's running still runs the old code. One `heel start` put in
  // the background is restarted here, on the new version; one in a terminal
  // is the person's to restart.
  const config = configFrom(io, values.config);
  const { pingHeel } = await import("../background.ts");
  const running = await pingHeel(config);
  if (running === null) return EXIT.ok;
  if (running.background !== true) {
    io.stdout.write(
      "heel serve is still running the old version: stop it (Ctrl-C) and start it again.\n",
    );
    return EXIT.ok;
  }
  io.stdout.write("Restarting heel in the background on the new version…\n");
  return restartCommand(configArgs(values.config), io);
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
