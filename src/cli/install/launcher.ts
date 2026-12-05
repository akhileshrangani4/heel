import type { Failure } from "../../util/result.ts";
import { upToRoot } from "../escalate/host.ts";
import { type Action, run, type Step } from "./actions.ts";
import { heelBin, installedPackage, type Layout, nodeBin, parentOf, staging } from "./layout.ts";
import type { FileStat, InstallSystem } from "./system.ts";

/**
 * The `heel` on the PATH, which `sudo heel install` writes so there is one
 * heel to type and to upgrade: a script of root's that runs the install's
 * own Node and heel by absolute path, never a `node` found on the PATH. The
 * person types their password into whatever `heel` is, so the script and
 * every folder above it must be root's alone, or an agent could swap it for
 * one that reads the password.
 */

const MARK = "# heel's launcher, from sudo heel install";
const NPM_PACKAGE = "/lib/node_modules/useheel";

/** The npm prefix whose commands share the launcher's folder: `/usr/local`. */
function sharedPrefix(layout: Layout): string {
  return parentOf(parentOf(layout.launcher));
}

/** Pure: the launcher. heel install rewrites one of its own whose text differs. */
export function launcherText(layout: Layout): string {
  const exec = `exec ${nodeBin(layout)} ${heelBin(layout)} "$@"`;
  return `#!/bin/sh\n${MARK}: runs root's heel in ${layout.prefix}.\n${exec}\n`;
}

/** Owned by root, not a link, and writable by no one else. */
function rootOnly(stat: FileStat): boolean {
  return stat.uid === 0 && !stat.symlink && (stat.mode & 0o022) === 0;
}

/** A file of root's, not a link, that says heel install wrote it. */
function marked(stat: FileStat, text: string | null): boolean {
  if (stat.directory || stat.symlink || stat.uid !== 0) return false;
  return (text ?? "").startsWith(`#!/bin/sh\n${MARK}`);
}

/** Pure: whether a file is a launcher heel install wrote that only root can change. */
export function isLauncher(stat: FileStat | null, text: string | null): boolean {
  return stat !== null && marked(stat, text) && rootOnly(stat);
}

/** The launcher's path as heel install finds it. */
export interface LauncherState {
  /** The nearest folder above it that's there and isn't root's alone; null when there's none. */
  unsafe: string | null;
  /** Whether its folder is there; heel install makes it when it isn't. */
  folder: boolean;
  file: "missing" | "current" | "outdated" | "foreign";
}

function fileState(
  stat: FileStat | null,
  text: string | null,
  layout: Layout,
): LauncherState["file"] {
  if (stat === null) return "missing";
  if (!marked(stat, text)) return "foreign";
  if (rootOnly(stat) && stat.mode === 0o755 && text === launcherText(layout)) return "current";
  return "outdated";
}

/** Reads what's at the launcher's path and above it. */
export function probeLauncher(
  sys: Pick<InstallSystem, "stat" | "readText">,
  layout: Layout,
): LauncherState {
  const { launcher } = layout;
  const folder = parentOf(launcher);
  const unsafe = upToRoot(folder).find((path) => {
    const stat = sys.stat(path);
    return stat !== null && !(stat.directory && rootOnly(stat));
  });
  return {
    unsafe: unsafe ?? null,
    folder: sys.stat(folder) !== null,
    file: fileState(sys.stat(launcher), sys.readText(launcher), layout),
  };
}

export type LauncherCode = "launcher_folder_unsafe" | "launcher_taken";

/** Writing the launcher beside the rest, or why heel install can't, before anything changes. */
export function launcherSteps(
  state: LauncherState,
  layout: Layout,
  steps: Step[],
  found: string[],
): Failure<LauncherCode> | null {
  const { launcher, prefix, bin } = layout;
  const folder = parentOf(launcher);
  if (state.unsafe !== null) {
    return {
      ok: false,
      code: "launcher_folder_unsafe",
      message: `${state.unsafe} isn't a folder only root can change, so your agents could swap ${launcher} for a heel that reads the password you type into it. heel install changed nothing. Make it root's, with no write access for anyone else, then run this again.`,
    };
  }
  if (state.file === "foreign") {
    const local = sharedPrefix(layout);
    return {
      ok: false,
      code: "launcher_taken",
      message: `${launcher} is already there, and heel install didn't write it, so it changed nothing. Move it aside, then run this again. If it's npm's link to heel, from a Node in ${local}: sudo rm ${launcher} && sudo ${local}/bin/node ${local}${NPM_PACKAGE}/bin/heel.js install`,
    };
  }
  if (state.file === "current") {
    found.push(`${launcher}, the heel on your PATH`);
    return null;
  }
  const incoming = staging(launcher);
  const actions: Action[] = [];
  if (!state.folder) actions.push(run(bin.mkdir, ["-m", "755", "-p", folder]));
  actions.push(
    run(bin.rm, ["-f", "--", incoming]),
    { kind: "write", path: incoming, text: launcherText(layout), mode: 0o755 },
    run(bin.chown, [`root:${layout.rootGroup}`, incoming]),
    run(bin.mv, ["-f", incoming, launcher]),
  );
  let title = `Put heel on your PATH: ${launcher}, root's, runs heel in ${prefix}`;
  if (state.file === "outdated") title = `Rewrote ${launcher}, the heel on your PATH, as root's`;
  steps.push({ id: "launcher", title, actions });
  return null;
}

/**
 * Pure: how to remove the heel in `packageDir`, now the launcher is the heel
 * to type: npm's uninstall, unless npm keeps its commands in the launcher's
 * folder, where it would delete the launcher too. Null for the install's own
 * heel and for one npm didn't install (a checkout).
 */
export function removeOther(packageDir: string, layout: Layout): string | null {
  if (packageDir === installedPackage(layout) || !packageDir.endsWith(NPM_PACKAGE)) return null;
  if (packageDir === `${sharedPrefix(layout)}${NPM_PACKAGE}`) return `sudo rm -rf ${packageDir}`;
  return "npm rm -g useheel";
}

/** Pure: which heel this is and how to remove it, in one line; null when there's nothing to say. */
export function otherHeel(packageDir: string, layout: Layout): string | null {
  const remove = removeOther(packageDir, layout);
  if (remove === null) return null;
  return `This heel is the one in ${packageDir}. Remove it, so heel runs ${layout.launcher}, which only root can change: ${remove}`;
}
