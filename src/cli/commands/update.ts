import { parseArgs } from "node:util";
import { parseJson } from "../../definitions/decode.ts";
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
import { type Host, systemHeel } from "../escalate/host.ts";
import { isLauncher, otherHeel } from "../install/launcher.ts";
import { installedPackage, type Layout, SUDO } from "../install/layout.ts";
import { done, failed, nextHint, paint, warn } from "../style.ts";
import { configArgs, restartCommand } from "./serve.ts";

/** The heel `sudo heel install` set up, when this process isn't its user. */
function installedForAnother(io: CliIo): { host: Host; layout: Layout } | null {
  const host = io.host;
  if (host === undefined) return null;
  const system = systemHeel(host);
  if (system === null || system.homeUid === host.uid) return null;
  return { host, layout: system.layout };
}

const NEWEST = "moves it to the newest heel and restarts it";

interface Upgrade {
  command: string;
  does: string;
  /** Which heel this is and how to remove it, where the launcher can take its place. */
  other: string | null;
}

/**
 * The line that moves heel in /opt/heel, typed from this heel. `sudo heel`
 * runs the first heel on the PATH, and only the install's own heel asks npm
 * for the newest.
 */
function upgradeHint(host: Host, layout: Layout): Upgrade {
  if (host.packageDir === installedPackage(layout)) {
    return { command: "sudo heel install", does: NEWEST, other: null };
  }
  if (isLauncher(host.stat(layout.launcher), host.readText(layout.launcher))) {
    const other = otherHeel(host.packageDir, layout);
    return { command: `sudo ${layout.launcher} install`, does: NEWEST, other };
  }
  const does = `moves it to ${HEEL_VERSION}, this heel's version, and puts heel on your PATH`;
  return { command: "sudo heel install", does, other: null };
}

/** heel's version in /opt/heel, from its package.json; null when it can't be read. */
function installedVersion(host: Host, layout: Layout): string | null {
  const text = host.readText(`${installedPackage(layout)}/package.json`);
  const json = parseJson(text ?? "");
  if (!json.ok) return null;
  const version = (json.parsed as { version?: unknown } | null)?.version;
  if (typeof version !== "string") return null;
  return version;
}

/**
 * `heel update` where heel runs as its own user: when npm has a newer heel,
 * runs the install's own launcher, `sudo /usr/local/bin/heel install`, which
 * moves /opt/heel to it and restarts heel. Never the heel first on the PATH,
 * which may be npm's, in a folder the person's agents can change. Without
 * the launcher or a terminal for sudo's password, it says the line to type.
 */
async function updateSystem(host: Host, layout: Layout, io: CliIo): Promise<number> {
  const p = paint(io.color === true);
  const { command, does, other } = upgradeHint(host, layout);
  if (other !== null) io.stderr.write(`${warn(stderrPaint(io), other)}\n`);
  const where = `heel runs as ${layout.user}, from ${layout.prefix}, which only root can change.`;
  const hint = () => {
    io.stdout.write(`${where}\n${nextHint(p, [command]).join("\n")}  ${p.dim(does)}\n`);
    return EXIT.ok;
  };
  const launcher = isLauncher(host.stat(layout.launcher), host.readText(layout.launcher));
  if (!launcher || !host.terminal()) return hint();
  const { latestVersion, newer } = await import("../update.ts");
  const asked = await latestVersion(io.fetch ?? fetch);
  if (!asked.ok) {
    io.stderr.write(
      `${failed(stderrPaint(io), `Couldn't ask npm for the newest version: ${asked.message}`)}\n`,
    );
    return EXIT.unavailable;
  }
  const current = installedVersion(host, layout);
  if (current !== null && !newer(asked.version, current)) {
    io.stdout.write(`${done(p, `heel ${current} is the latest version.`)}\n`);
    return EXIT.ok;
  }
  let from = "";
  if (current !== null) from = ` from ${current}`;
  io.stdout.write(`Updating heel${from} to ${asked.version}. sudo asks for your password.\n`);
  const ran = await host.run(SUDO, [layout.launcher, "install"], { capture: false });
  if (ran.code !== 0) {
    io.stderr.write(
      `${failed(stderrPaint(io), `The update didn't finish (sudo ${layout.launcher} install exited ${ran.code}).`)}\n`,
    );
    return EXIT.failed;
  }
  return EXIT.ok;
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
  const system = installedForAnother(io);
  if (system !== null && values.check !== true) return updateSystem(system.host, system.layout, io);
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
