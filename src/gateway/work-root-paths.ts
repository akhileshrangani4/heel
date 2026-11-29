import { realpathSync } from "node:fs";
import { resolve } from "node:path";

/** Which directories can be an agent's work root, and how heel compares their paths. */

/** Directories that can never be a work root themselves: the agent would see too much. */
export const EXACT_SYSTEM_DIRS = new Set([
  "/",
  "/var",
  "/home",
  "/tmp",
  "/private",
  "/private/var",
  "/private/tmp",
]);
/** Directories nothing inside of can be a work root. */
export const SYSTEM_TREES = [
  "/usr",
  "/etc",
  "/private/etc",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/libx32",
  // The sandbox's own mount points: a work root there would never run.
  "/heel",
  "/proc",
  "/sys",
  "/dev",
  "/boot",
  "/root",
  "/run",
];

export function within(path: string, dir: string): boolean {
  return path === dir || path.startsWith(`${dir}/`);
}

export function overlaps(a: string, b: string): boolean {
  return within(a, b) || within(b, a);
}

export function realOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
