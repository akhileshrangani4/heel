import { resolve } from "node:path";
import { ENV, type Layout, SUDO } from "../install/layout.ts";
import type { Binaries } from "./host.ts";

/** A program and its arguments, run without a shell. */
export interface Command {
  command: string;
  args: string[];
}

/**
 * How sudo is asked: `-k` asks for the password every time and leaves no
 * cached login behind, which anything else on this terminal could reuse.
 */
const ASK = ["-k", "-p", "[heel] password for %p: "];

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
 * Node and heel in the install at the real paths heel checked, never the
 * caller's, as heel's user, with heel's home and nothing else of the
 * caller's environment (`-i`, whatever sudoers keeps). The caller runs it
 * from `/`, and sudo closes every file descriptor past stderr.
 */
export function asHeelUser(
  layout: Layout,
  binaries: Binaries,
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Command {
  return {
    command: SUDO,
    args: [
      ...ASK,
      "-u",
      layout.user,
      "--",
      ENV,
      "-i",
      `HEEL_HOME=${layout.home}`,
      `HOME=${layout.home}`,
      `PATH=${layout.prefix}/bin:/usr/bin:/bin`,
      ...keptEnv(env),
      binaries.node,
      binaries.heel,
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
  return { command: SUDO, args: [...ASK, "--", ...manager] };
}

/** Flags whose value is a path a command reads. */
const PATH_FLAGS = new Set(["--config", "--home", "--openapi", "--cases"]);

/** Flags that take a value that isn't a path, which would otherwise read as a word. */
const VALUE_FLAGS = new Set(["--user", "--as", "--owner", "--expires"]);

/**
 * Pure: the arguments with each path a command reads made absolute against
 * `cwd`, since heel's user runs from `/` (the path flags, and `heel rules
 * test`'s cases file), and the paths it made. Anything after `--` is left as
 * it is.
 */
export function absolutePaths(
  argv: readonly string[],
  cwd: string,
): { args: string[]; paths: string[] } {
  const args: string[] = [];
  const paths: string[] = [];
  const words: string[] = [];
  const path = (value: string) => {
    const absolute = resolve(cwd, value);
    paths.push(absolute);
    return absolute;
  };
  let next: "path" | "value" | null = null;
  for (const [i, arg] of argv.entries()) {
    const eq = arg.indexOf("=");
    if (next === "path") args.push(path(arg));
    else if (next === "value") args.push(arg);
    else if (arg === "--") {
      args.push(...argv.slice(i));
      break;
    } else if (arg.startsWith("--") && eq > 0 && PATH_FLAGS.has(arg.slice(0, eq))) {
      args.push(`${arg.slice(0, eq)}=${path(arg.slice(eq + 1))}`);
    } else if (arg.startsWith("-")) {
      args.push(arg);
    } else if (words.join(" ") === "rules test") {
      words.push(arg);
      args.push(path(arg));
    } else {
      words.push(arg);
      args.push(arg);
    }
    next = null;
    if (PATH_FLAGS.has(arg)) next = "path";
    else if (VALUE_FLAGS.has(arg)) next = "value";
  }
  return { args, paths };
}
