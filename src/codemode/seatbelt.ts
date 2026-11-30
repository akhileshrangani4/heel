/**
 * macOS's own sandbox (Seatbelt) around the code-mode helper. Node's
 * permission model only holds against the Python a script can write: code
 * that escaped Monty and WebAssembly into JavaScript could start a worker
 * thread with none of its limits (`--allow-worker`). Seatbelt is enforced by
 * the kernel for the whole process, threads included, so that worker gets
 * nothing more either: no reads outside what's listed here, no writes, no
 * network and no other programs.
 *
 * Checked by hand against the red team's escape probe: a worker started
 * with `execArgv: []` read `/etc/passwd` and `~/.ssh`, wrote to `/tmp` and
 * ran `/usr/bin/id` without this, and was refused all four with it.
 */

import { existsSync } from "node:fs";
import { SANDBOX_EXEC } from "../runner/host.ts";
import {
  homebrewRules,
  nodeLibraries,
  opensslConfig,
  realPath,
} from "../runner/seatbelt-libraries.ts";

export { opensslConfig, opensslDir, realPath } from "../runner/seatbelt-libraries.ts";
export { SANDBOX_EXEC };

/** A path as Seatbelt compares it: real, and quoted for its profile language. */
function quoted(path: string): string {
  return JSON.stringify(realPath(path));
}

/** Whether this host can wrap the helper in Seatbelt. */
export function seatbeltAvailable(): boolean {
  return process.platform === "darwin" && existsSync(SANDBOX_EXEC);
}

export interface SeatbeltInput {
  /** The Node binary the helper runs on. */
  node: string;
  /** heel's install directory: its listing is read when a worker starts. */
  install: string;
  /** What the helper may read of heel: the same paths as its `--allow-fs-read` flags. */
  reads: readonly string[];
  /** The OpenSSL config file Node reads at startup; `opensslConfig(node)` when left out. */
  opensslConfig?: string | null;
}

/**
 * The profile: deny everything, then allow running Node itself, reading
 * what Node, the system and heel's install need, and file metadata (stat,
 * which names exist but not what's in them). Of OpenSSL's config directory
 * only its config file is readable, not the keys or certificates beside it.
 * Of the Homebrew prefixes only programs and libraries are read, never `etc`
 * or `var`. Nothing is writable and nothing reaches the network.
 */
export function seatbeltProfile(input: SeatbeltInput): string {
  const { node, install, reads } = input;
  const read = (paths: readonly string[], kind: "subpath" | "literal") =>
    paths.map((p) => `(${kind} ${quoted(p)})`).join(" ");
  const openssl = opensslFor(input);
  const profile = [
    "(version 1)",
    "(deny default)",
    `(allow process-exec (literal ${quoted(node)}))`,
    "(allow sysctl-read)",
    "(allow file-read-metadata)",
    `(allow file-read* (literal "/") (literal ${quoted(node)}) (subpath "/usr") (subpath "/System") (subpath "/dev"))`,
    ...homebrewRules(),
  ];
  const libraries = nodeLibraries(node);
  if (libraries.length > 0) profile.push(`(allow file-read* ${read(libraries, "subpath")})`);
  if (openssl !== null) profile.push(`(allow file-read* ${read([openssl], "literal")})`);
  profile.push(`(allow file-read* (literal ${quoted(install)}) ${read(reads, "subpath")})`);
  return profile.join("\n");
}

function opensslFor(input: SeatbeltInput): string | null {
  if (input.opensslConfig !== undefined) return input.opensslConfig;
  return opensslConfig(input.node);
}
