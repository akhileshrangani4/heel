import { parseArgs } from "node:util";
import { HEEL_VERSION } from "../../version.ts";
import { agentHostnameFor, isHostname } from "../cloudflare.ts";
import { type CliIo, EXIT, parseOrUsage, RefusedError, UsageError } from "../common.ts";
import { applyPlan } from "../install/apply.ts";
import { otherHeel } from "../install/launcher.ts";
import { installedPackage, layoutFor, stopServiceLine } from "../install/layout.ts";
import { planInstall } from "../install/plan.ts";
import { probeInstall } from "../install/probe.ts";
import { checkInstall, installScreen, rerunScreen } from "../install/screen.ts";
import { pickVersion, releaseIn } from "../install/version.ts";
import { installOnWindows } from "../install/windows/command.ts";
import { errorPrefix, paint, warn } from "../style.ts";
import { REGISTRY_LATEST } from "../update.ts";

const APPROVE_FROM = ["this-computer", "cloudflare"];

function quote(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replaceAll("'", `'\\''`)}'`;
}

/** Pure: the login user behind sudo, when it names one; never root. */
export function sudoOwner(env: Readonly<Record<string, string | undefined>>): string | null {
  const name = env["SUDO_USER"];
  if (name === undefined || name === "root" || !/^[a-z_][a-z0-9_.-]{0,31}$/i.test(name))
    return null;
  return name;
}

function checkFlags(
  approveFrom: string | undefined,
  hostname: string | undefined,
  agentHostname: string | undefined,
): void {
  if (agentHostname !== undefined && (approveFrom !== "cloudflare" || !isHostname(agentHostname))) {
    throw new UsageError(
      "--agent-hostname goes with --approve-from cloudflare: a name beside the hostname, like heel-agents.example.com",
    );
  }
  if (approveFrom !== undefined && !APPROVE_FROM.includes(approveFrom)) {
    throw new UsageError(`--approve-from is one of ${APPROVE_FROM.join(", ")}`);
  }
  if (hostname !== undefined && approveFrom !== "cloudflare") {
    throw new UsageError("--hostname goes with --approve-from cloudflare");
  }
  if (approveFrom === "cloudflare") {
    if (hostname === undefined || !isHostname(hostname) || agentHostnameFor(hostname) === null) {
      throw new UsageError(
        "--approve-from cloudflare needs --hostname, a name on your Cloudflare domain like heel.example.com",
      );
    }
  }
}

/**
 * `sudo heel install`: heel as its own user, so the agents running as you
 * can't read its master key, change its rules or replace what it runs.
 */
export async function installCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseOrUsage(() =>
    parseArgs({
      args,
      options: {
        "approve-from": { type: "string" },
        hostname: { type: "string" },
        "agent-hostname": { type: "string" },
        yes: { type: "boolean", short: "y" },
        "package-file": { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    }),
  );
  if (positionals.length > 0) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const hostname = values.hostname?.toLowerCase();
  const agentHostname = values["agent-hostname"]?.toLowerCase();
  checkFlags(values["approve-from"], hostname, agentHostname);
  const packageFile = values["package-file"] ?? null;
  if (io.windowsInstall !== undefined) {
    return installOnWindows(
      io.windowsInstall,
      { approveFrom: values["approve-from"] ?? null, packageFile, yes: values.yes === true },
      io,
    );
  }
  if (packageFile !== null) {
    throw new UsageError("--package-file is for testing heel install on Windows");
  }
  const sys = io.install;
  if (sys === undefined) throw new RefusedError("heel install only runs from the heel command");
  const layout = layoutFor(sys.platform);
  if (layout === null) {
    throw new RefusedError(`heel install works on macOS, Linux and Windows, not ${sys.platform}`);
  }
  if (sys.arch !== "arm64" && sys.arch !== "x64") {
    throw new RefusedError(`heel install needs an arm64 or x64 machine, not ${sys.arch}`);
  }
  if (sys.uid !== 0) {
    const line = ["sudo", sys.execPath, sys.entry, "install", ...args].map(quote).join(" ");
    throw new RefusedError(`heel install makes a user for heel, so it needs root. Run:\n  ${line}`);
  }
  const owner = sudoOwner(io.env);
  const p = paint(io.color === true);
  const state = await probeInstall(sys, layout, owner);
  const fromInstall = sys.packageDir === installedPackage(layout);
  let latest: string | null = null;
  if (fromInstall) latest = releaseIn(await sys.fetchText(REGISTRY_LATEST));
  const picked = pickVersion(layout, {
    running: HEEL_VERSION,
    installed: state.heelVersion,
    fromInstall,
    latest,
  });
  if (!picked.ok) {
    io.stderr.write(`${errorPrefix(p)} ${picked.message}\n`);
    return EXIT.failed;
  }
  if (picked.note !== null) io.stdout.write(`${warn(p, picked.note)}\n`);
  const plan = planInstall(state, {
    layout,
    version: picked.version,
    arch: sys.arch,
    approveFrom: values["approve-from"] ?? null,
    hostname: hostname ?? null,
    agentHostname: agentHostname ?? null,
  });
  if (!plan.ok) {
    io.stderr.write(`${errorPrefix(p)} ${plan.message}\n`);
    return EXIT.failed;
  }
  // Already installed (heel update, or this run again): nothing new to agree to, so no question.
  const rerun = plan.mode === "kept" && state.heelVersion !== null;
  if (values.yes !== true && !rerun) {
    if (io.askYes === undefined) {
      throw new UsageError(
        "heel install asks before changing anything; pass --yes to run it without a terminal",
      );
    }
    const ok = await io.askYes(
      `Set heel up as its own user, ${layout.user}, with its data in ${layout.home}?`,
    );
    if (!ok) {
      io.stderr.write("Nothing was changed.\n");
      return EXIT.ok;
    }
  }
  const applied = await applyPlan(plan, sys, {
    yes: values.yes === true,
    askYes: io.askYes,
    user: layout.user,
    logFile: `${layout.home}/logs/heel.log`,
    quiet: rerun,
    out: (line) => io.stdout.write(`${line}\n`),
    p,
  });
  if (!applied.ok) {
    io.stderr.write(`${errorPrefix(p)} ${applied.message}\n`);
    if (plan.mode === "migrate" && state.ownerHeel !== null) {
      io.stderr.write(
        `Your heel in ${state.ownerHeel.dir} is untouched. To go back to it: ${stopServiceLine(layout)}, then HEEL_HOME=${state.ownerHeel.dir} heel start --as-me.\n`,
      );
    }
    return EXIT.failed;
  }
  const checks = await checkInstall(sys, layout, state.owner?.name ?? null);
  const other = otherHeel(sys.packageDir, layout);
  const changed = applied.changed;
  let screen = installScreen(p, layout, { checks, isNew: plan.mode === "new", changed, other });
  if (rerun) {
    const from = state.heelVersion;
    screen = rerunScreen(p, layout, { checks, from, version: picked.version, changed, other });
  }
  io.stdout.write(screen);
  if (checks.runsAs === false || checks.ownerLockedOut === false) return EXIT.failed;
  return EXIT.ok;
}
