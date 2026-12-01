import { resolve } from "node:path";
import { ENV, heelBin, type Layout, nodeBin, SUDO } from "../install/layout.ts";

/** A program and its arguments, run without a shell. */
export interface Command {
  command: string;
  args: string[];
}

/** What sudo asks with: whose password, and that heel is asking. */
const PROMPT = "[heel] password for %p: ";

/** The caller's terminal settings heel's user keeps; everything else of its environment stays behind. */
const KEPT = ["TERM", "NO_COLOR", "LANG", "LC_ALL"] as const;

/** A value with no room for anything but a terminal setting. */
const SETTING = /^[\w.:@+-]{0,64}$/;

/** Pure: the caller's terminal settings, as `env` takes them, when they look like settings. */
export function keptEnv(env: Readonly<Record<string, string | undefined>>): string[] {
  const kept: string[] = [];
  for (const name of KEPT) {
    const value = env[name];
    if (value !== undefined && SETTING.test(value)) kept.push(`${name}=${value}`);
  }
  return kept;
}

/**
 * Pure: `sudo -u <heel's user> -- env -i … node heel <argv>`. The root-owned
 * Node and heel in the install, never the caller's, as heel's user, with
 * heel's home and nothing else of the caller's environment (`-i`, whatever
 * sudoers keeps). The caller runs it from `/`, and sudo closes every file
 * descriptor past stderr.
 */
export function asHeelUser(
  layout: Layout,
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Command {
  return {
    command: SUDO,
    args: [
      "-p",
      PROMPT,
      "-u",
      layout.user,
      "--",
      ENV,
      "-i",
      `HEEL_HOME=${layout.home}`,
      `HOME=${layout.home}`,
      `PATH=${layout.prefix}/bin:/usr/bin:/bin`,
      ...keptEnv(env),
      nodeBin(layout),
      heelBin(layout),
      ...argv,
    ],
  };
}

/** Pure: launchd or systemd starting heel (or restarting it), as root through sudo. */
export function serviceAction(layout: Layout, action: "start" | "restart"): Command {
  const { name } = layout.service;
  let manager = ["/bin/systemctl", action, name];
  if (layout.os === "macos") {
    manager = ["/bin/launchctl", "kickstart", `system/${name}`];
    if (action === "restart") manager.splice(2, 0, "-k");
  }
  return { command: SUDO, args: ["-p", PROMPT, "--", ...manager] };
}

/** Flags whose value is a path a command reads. */
const PATH_FLAGS = new Set(["--config", "--home", "--openapi", "--cases"]);

/**
 * Pure: the arguments with each path a command reads made absolute against
 * `cwd`, since heel's user runs from `/`: the path flags, and `heel rules
 * test`'s cases file. Anything after `--` is left as it is.
 */
export function absolutePaths(argv: readonly string[], cwd: string): string[] {
  const out: string[] = [];
  const words = argv.filter((arg) => !arg.startsWith("-"));
  // `heel rules test <file>`: the third word.
  const casesFile = words[0] === "rules" && words[1] === "test";
  let seen = 0;
  let next: "path" | "value" | null = null;
  for (const [i, arg] of argv.entries()) {
    if (next !== null) {
      if (next === "path") out.push(resolve(cwd, arg));
      else out.push(arg);
      next = null;
      continue;
    }
    if (arg === "--") {
      out.push(...argv.slice(i));
      break;
    }
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 0 && PATH_FLAGS.has(arg.slice(0, eq))) {
      out.push(`${arg.slice(0, eq)}=${resolve(cwd, arg.slice(eq + 1))}`);
    } else if (PATH_FLAGS.has(arg)) {
      out.push(arg);
      next = "path";
    } else if (arg === "--user") {
      out.push(arg);
      next = "value";
    } else if (arg.startsWith("-")) {
      out.push(arg);
    } else {
      seen += 1;
      if (casesFile && seen === 3) out.push(resolve(cwd, arg));
      else out.push(arg);
    }
  }
  return out;
}
