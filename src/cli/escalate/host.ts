import type { Failure } from "../../util/result.ts";
import {
  heelBin,
  installedPackage,
  type Layout,
  layoutFor,
  nodeBin,
  parentOf,
} from "../install/layout.ts";
import type { FileStat } from "../install/system.ts";
import type { WindowsHost } from "./windows-host.ts";

/**
 * This machine as the person's `heel` sees it, without sudo: who runs it,
 * and whether a heel set up by `sudo heel install` is here to reach. Only
 * the heel binary passes one (`CliIo.host`); without it heel never runs
 * sudo, so no test can.
 */
export interface Host {
  platform: string;
  /** Who runs this heel. */
  uid: number;
  /** On Windows, the SID of the account running heel; null where it couldn't be read or elsewhere. */
  windowsSid?: () => string | null;
  /** On Windows, how this heel reaches the heel `heel install` set up there. */
  windows?: WindowsHost;
  /** This heel's package folder, at its real path. */
  packageDir: string;
  /** `lstat`: a symlink is never followed. */
  stat(path: string): FileStat | null;
  realpath(path: string): string | null;
  readText(path: string): string | null;
  /** Whether this process has a terminal sudo can ask a password on. */
  terminal(): boolean;
  /**
   * Runs a program by absolute path from `/`, with this terminal for stdin
   * and stderr, and stdout too unless `capture`. Code 127: not there.
   */
  run(
    command: string,
    args: readonly string[],
    options: { capture: boolean },
  ): Promise<{ code: number; stdout: string }>;
}

/** A heel `sudo heel install` set up, as anyone can see it: its home or its service file is there. */
export interface SystemHeel {
  layout: Layout;
  /** Who owns heel's home, which is heel's user; null when only the service file is there. */
  homeUid: number | null;
}

export function systemHeel(host: Pick<Host, "platform" | "stat">): SystemHeel | null {
  const layout = layoutFor(host.platform);
  if (layout === null) return null;
  const home = host.stat(layout.home);
  if (home?.directory === true) return { layout, homeUid: home.uid };
  if (host.stat(layout.service.path) !== null) return { layout, homeUid: null };
  return null;
}

/** `path` and every folder above it, up to `/`. */
export function upToRoot(path: string): string[] {
  const chain = [path];
  let at = path;
  while (at !== "/" && at !== "") {
    at = parentOf(at);
    if (at === "") at = "/";
    chain.push(at);
  }
  return chain;
}

/** Root's alone: owned by root and, unless it's a link, writable by no one else. */
function rootOnly(stat: FileStat | null): boolean {
  if (stat === null || stat.uid !== 0) return false;
  return stat.symlink || (stat.mode & 0o022) === 0;
}

/** The Node and heel heel's user runs, at their real paths. */
export interface Binaries {
  ok: true;
  node: string;
  heel: string;
}

/**
 * The real paths of the Node and heel in the install, once each binary, its
 * real path (npm's `bin/heel` is a link) and every folder above both are
 * root's alone, since whoever can write a folder can swap what's in it.
 * sudo then runs the real paths, so no link is followed after the check.
 */
export function trustedBinaries(
  host: Pick<Host, "stat" | "realpath">,
  layout: Layout,
): Binaries | Failure<"missing" | "untrusted"> {
  const real: string[] = [];
  for (const path of [nodeBin(layout), heelBin(layout)]) {
    const resolved = host.realpath(path);
    if (resolved === null) return { ok: false, code: "missing", message: `${path} isn't there` };
    for (const each of [...upToRoot(path), ...upToRoot(resolved)]) {
      if (!rootOnly(host.stat(each))) {
        return { ok: false, code: "untrusted", message: `${each} isn't root's alone` };
      }
    }
    real.push(resolved);
  }
  const [node = "", heel = ""] = real;
  return { ok: true, node, heel };
}

/**
 * Where heel's user is stopped from reading `path`, which another user must
 * reach through folders open to others: the file without read for others,
 * or the first folder above it without search for others. Null when nothing
 * stops it, or there's nothing there (heel's user then says so itself).
 */
export function closedToOthers(host: Pick<Host, "stat" | "realpath">, path: string): string | null {
  const real = host.realpath(path);
  if (real === null) return null;
  const [file, ...folders] = upToRoot(real);
  if (((host.stat(file ?? "")?.mode ?? 0) & 0o004) === 0) return real;
  return folders.find((folder) => ((host.stat(folder)?.mode ?? 0) & 0o001) === 0) ?? null;
}

/** The version of heel in the install, from its package.json; null when it can't be read. */
export function installedVersion(host: Pick<Host, "readText">, layout: Layout): string | null {
  const text = host.readText(`${installedPackage(layout)}/package.json`);
  const version = /"version"\s*:\s*"([^"]+)"/.exec(text ?? "")?.[1];
  return version ?? null;
}
