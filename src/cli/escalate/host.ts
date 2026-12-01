import { heelBin, type Layout, layoutFor, nodeBin, parentOf } from "../install/layout.ts";
import type { FileStat } from "../install/system.ts";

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
  /** `lstat`: a symlink is never followed. */
  stat(path: string): FileStat | null;
  realpath(path: string): string | null;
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
function upToRoot(path: string): string[] {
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

/**
 * The first path of the Node and heel that heel's user would run that isn't
 * root's alone, or null when all are: each binary, its real path (npm's
 * `bin/heel` is a link), and every folder above both, since whoever can
 * write a folder can swap what's in it.
 */
export function untrustedPath(
  host: Pick<Host, "stat" | "realpath">,
  layout: Layout,
): string | null {
  for (const path of [nodeBin(layout), heelBin(layout)]) {
    const real = host.realpath(path);
    if (real === null) return path;
    for (const each of [...upToRoot(path), ...upToRoot(real)]) {
      if (!rootOnly(host.stat(each))) return each;
    }
  }
  return null;
}
