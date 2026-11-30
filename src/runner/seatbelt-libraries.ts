/**
 * What a program needs to read on macOS beyond the system, for the Seatbelt
 * profiles heel writes: where a Node build keeps its libraries, and the
 * OpenSSL config it reads at startup. Shared by the runner's profile
 * (seatbelt-plan.ts) and the code-mode helper's (codemode/seatbelt.ts).
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

/** Where a path really is, when it exists: the kernel checks that, not the link to it. */
export function realPath(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  return path;
}

/**
 * Where a Node build keeps the libraries it loads: its own prefix, and
 * Homebrew's, since a Homebrew Node links ICU and OpenSSL from there. Only
 * read, and only shared libraries and the like live there.
 */
export function nodeLibraries(node: string): string[] {
  const prefix = dirname(dirname(realpathSync(node)));
  return [
    prefix,
    "/opt/homebrew/opt",
    "/opt/homebrew/Cellar",
    "/opt/homebrew/lib",
    "/usr/local/opt",
    "/usr/local/Cellar",
    "/usr/local/lib",
  ].filter((p) => existsSync(p));
}

/** What an OpenSSL library says its config directory is, as `openssl version -d` prints it. */
const OPENSSLDIR = Buffer.from('OPENSSLDIR: "');
/** Longer than any real path: a "directory" past it is not one. */
const MAX_DIR = 1024;

/**
 * Pure: the config directory an OpenSSL library was built with. OpenSSL
 * keeps it as the text `OPENSSLDIR: "<dir>"`, which it returns for
 * `OpenSSL_version(OPENSSL_DIR)`; null when the library has none.
 */
export function opensslDir(library: Uint8Array): string | null {
  const bytes = Buffer.from(library.buffer, library.byteOffset, library.byteLength);
  const at = bytes.indexOf(OPENSSLDIR);
  if (at < 0) return null;
  const start = at + OPENSSLDIR.length;
  const end = bytes.indexOf('"', start);
  if (end < 0 || end - start > MAX_DIR) return null;
  const dir = bytes.subarray(start, end).toString("utf8");
  if (isAbsolute(dir)) return dir;
  return null;
}

/** The config file of the OpenSSL this process loaded, found once. */
let loadedConfig: string | null | undefined;

/**
 * The OpenSSL config this process's Node reads as it starts: `openssl.cnf`
 * in the config directory of the libcrypto it loaded. Node stops at startup
 * if it may not read it, and a Homebrew Node keeps it outside the rest of
 * the profile (`/opt/homebrew/etc/openssl@4`). macOS's own libcrypto, which
 * Node never uses, is skipped: it lives in the system's shared cache, not
 * on disk. Null when Node has OpenSSL built in (Node's own builds look under
 * `/System/Library/OpenSSL`, which the profile already allows).
 */
function ownOpensslConfig(): string | null {
  // Only the report's list of loaded libraries is read; the rest is dropped here.
  const report = process.report?.getReport() as { sharedObjects?: unknown } | undefined;
  if (!Array.isArray(report?.sharedObjects)) return null;
  for (const library of report.sharedObjects) {
    if (typeof library !== "string" || !/^libcrypto[.-]/.test(basename(library))) continue;
    if (library.startsWith("/usr/lib/") || library.startsWith("/System/")) continue;
    try {
      const dir = opensslDir(readFileSync(library));
      if (dir !== null) return join(dir, "openssl.cnf");
    } catch {
      // A library heel can't read: the helper finds out, and the startup check says so.
    }
  }
  return null;
}

/**
 * The OpenSSL config file `node` reads at startup, when that's the Node
 * heel runs on: the libraries this process loaded say which OpenSSL that
 * is. Null for another Node, whose libraries heel hasn't seen.
 */
export function opensslConfig(node: string): string | null {
  if (realPath(node) !== realPath(process.execPath)) return null;
  if (loadedConfig === undefined) loadedConfig = ownOpensslConfig();
  return loadedConfig;
}
