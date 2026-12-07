import { HEEL_VERSION } from "../../../version.ts";
import { type CliIo, EXIT, RefusedError, UsageError } from "../../common.ts";
import { done, errorPrefix, paint, warn } from "../../style.ts";
import { applyWindowsPlan } from "./apply.ts";
import { windowsLayout } from "./layout.ts";
import { installedHeel, planWindowsInstall } from "./plan.ts";
import { probeWindows, windowsRoots } from "./probe.ts";
import type { WindowsSystem } from "./system.ts";

export interface WindowsFlags {
  approveFrom: string | null;
  packageFile: string | null;
  yes: boolean;
}

/**
 * `heel install` on Windows (ADR 0014, 0015): heel as a service with an
 * account of its own, so the agents running as you can't read its master key.
 */
export async function installOnWindows(
  sys: WindowsSystem,
  flags: WindowsFlags,
  io: CliIo,
): Promise<number> {
  if (flags.approveFrom === "cloudflare") {
    throw new RefusedError(
      "heel install on Windows sets heel up for this computer only, for now. Install it, then run heel init --approve-from cloudflare from an elevated terminal.",
    );
  }
  if (sys.arch !== "x64" && sys.arch !== "arm64") {
    throw new RefusedError(`heel install needs an arm64 or x64 machine, not ${sys.arch}`);
  }
  const arch = sys.arch;
  const roots = await windowsRoots(sys);
  if (!roots.ok) throw new RefusedError(roots.message);
  const layout = windowsLayout(roots);
  const p = paint(io.color === true);
  if (!flags.yes) {
    if (io.askYes === undefined) {
      throw new UsageError(
        "heel install asks before changing anything; pass --yes to run it without a terminal",
      );
    }
    const ok = await io.askYes(
      `Set heel up as a Windows service with an account of its own, ${layout.account}, with its data in ${layout.data}?`,
    );
    if (!ok) {
      io.stderr.write("Nothing was changed.\n");
      return EXIT.ok;
    }
  }
  const state = await probeWindows(sys, roots);
  if (flags.packageFile !== null) {
    io.stdout.write(
      `${warn(p, `Installing heel from ${flags.packageFile}, not from npm. Only do this for a build you made.`)}\n`,
    );
  }
  const plan = planWindowsInstall(state, {
    layout,
    version: HEEL_VERSION,
    packageFile: flags.packageFile,
    arch,
  });
  if (!plan.ok) {
    io.stderr.write(`${errorPrefix(p)} ${plan.message}\n`);
    return EXIT.failed;
  }
  const applied = await applyWindowsPlan(plan, sys, {
    layout,
    yes: flags.yes,
    askYes: io.askYes,
    out: (line) => io.stdout.write(`${line}\n`),
    p,
  });
  if (!applied.ok) {
    io.stderr.write(`${errorPrefix(p)} ${applied.message}\n`);
    return EXIT.failed;
  }
  const heel = installedHeel(layout);
  io.stdout.write(
    [
      "",
      done(p, `heel runs as ${layout.account}, with its data in ${layout.data}.`),
      "  Your agents can't open that folder or heel's admin pipe without an elevated terminal.",
      "",
      "  From an elevated terminal (Run as administrator):",
      `    set HEEL_HOME=${layout.data}`,
      `    ${heel} status`,
      "",
      warn(
        p,
        "Windows asks before elevating, but that prompt isn't a security boundary: an agent running as an admin may find a way past it. Use a standard account for daily work, and an admin account only to elevate.",
      ),
      "",
    ].join("\n"),
  );
  return EXIT.ok;
}
