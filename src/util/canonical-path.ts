/**
 * Paths as the disk and the kernel see them. A Mac's disk usually ignores
 * case, and Seatbelt matches its rules the same way, so `/Users/X/.HEEL` is
 * heel's home `/Users/x/.heel`. heel's checks compare paths as strings, so
 * they compare canonical paths, and on macOS compare them folded too.
 */
import { realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * Where a path really is, spelled as the disk stores it: links resolved, and
 * in the case the disk has (`realpathSync.native`; the JavaScript
 * `realpathSync` keeps the case it was given). For a path that doesn't exist
 * yet, its deepest existing directory is resolved and the rest is kept as
 * given, so a database's `-wal` file beside a linked directory resolves too.
 */
export function canonicalPath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync.native(absolute);
  } catch {
    // Not there (or not readable by heel): resolve what is, and keep the rest.
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    return join(canonicalPath(parent), basename(absolute));
  }
}

/**
 * Pure: a path as `platform`'s usual disk compares it. On macOS that is
 * without case or Unicode normalization (APFS's default), so two spellings
 * of one directory compare equal; elsewhere the path itself.
 */
export function pathKey(path: string, platform: NodeJS.Platform): string {
  if (platform !== "darwin") return path;
  return path.normalize("NFD").toLowerCase();
}
