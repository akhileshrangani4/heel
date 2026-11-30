/**
 * Gathers the host facts a sandbox plan depends on (`SandboxHost`). On Linux:
 * where bubblewrap and prlimit live, which Node runs the egress relay, and how
 * the host lays out `/bin` and `/lib*`. On macOS: `sandbox-exec`, the Node
 * heel runs on, and the real paths of heel's own state, which every Seatbelt
 * profile denies. Programs are found at fixed absolute
 * paths or the path an operator configures, never through `PATH`, so heel's
 * own environment can't redirect them.
 */
import { accessSync, constants, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { extname } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalPath } from "../util/canonical-path.ts";
import type { Failure } from "../util/result.ts";
import { type SeccompArch, seccompArch } from "./seccomp.ts";
import type { SandboxHost, SystemDir } from "./spec.ts";

export const BWRAP_CANDIDATES: readonly string[] = ["/usr/bin/bwrap", "/usr/local/bin/bwrap"];
export const PRLIMIT_CANDIDATES: readonly string[] = ["/usr/bin/prlimit"];
/** Part of macOS itself, so never configured. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
/** Top-level directories a program may expect; merged-`/usr` hosts make them links into `/usr`. */
export const SYSTEM_DIR_PATHS: readonly string[] = [
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/libx32",
];

export type HostUnavailableReason =
  | "unsupported_platform"
  | "bwrap_missing"
  | "prlimit_missing"
  | "sandbox_exec_missing";

export type HostDetection =
  | { readonly ok: true; readonly host: SandboxHost }
  | Failure<HostUnavailableReason>;

export interface DetectHostOptions {
  /** Absolute path to bwrap, instead of the standard locations. */
  readonly bwrap?: string;
  /** Absolute path to prlimit (util-linux), instead of the standard location. */
  readonly prlimit?: string;
  /**
   * heel's own state (its home), denied to every sandbox on macOS even when a
   * grant would cover it. On Linux nothing is visible unless mounted, so it
   * isn't needed there.
   */
  readonly protect?: readonly string[];
}

/** The filesystem facts detection reads, injectable so the decision logic is testable. */
export interface HostFacts {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly isExecutable: (path: string) => boolean;
  readonly systemDir: (path: string) => SystemDir | undefined;
  readonly node: string;
  readonly relay: string;
  /** Where a path really is, when it exists; Seatbelt compares real paths. */
  readonly realPath: (path: string) => string;
}

export function detectSandboxHost(options: DetectHostOptions = {}): HostDetection {
  return decideSandboxHost(readHostFacts(), options);
}

/** Pure: the host, or the first reason it can't run a sandbox. */
export function decideSandboxHost(
  facts: HostFacts,
  options: DetectHostOptions = {},
): HostDetection {
  if (facts.platform === "darwin") return decideSeatbeltHost(facts, options);
  if (facts.platform !== "linux") {
    return {
      ok: false,
      code: "unsupported_platform",
      message: `the sandbox needs Linux or macOS; this host is ${facts.platform}`,
    };
  }
  const arch: SeccompArch | undefined = seccompArch(facts.arch);
  if (arch === undefined) {
    return {
      ok: false,
      code: "unsupported_platform",
      message: `heel has no seccomp filter for ${facts.arch}`,
    };
  }
  const bwrap = findExecutable(facts, options.bwrap, BWRAP_CANDIDATES);
  if (bwrap === undefined) {
    return {
      ok: false,
      code: "bwrap_missing",
      message: `bubblewrap not found at ${searched(options.bwrap, BWRAP_CANDIDATES)}; install the bubblewrap package`,
    };
  }
  const prlimit = findExecutable(facts, options.prlimit, PRLIMIT_CANDIDATES);
  if (prlimit === undefined) {
    return {
      ok: false,
      code: "prlimit_missing",
      message: `prlimit not found at ${searched(options.prlimit, PRLIMIT_CANDIDATES)}; install util-linux`,
    };
  }
  const systemDirs = SYSTEM_DIR_PATHS.flatMap((path) => facts.systemDir(path) ?? []);
  return {
    ok: true,
    host: { kind: "bwrap", bwrap, prlimit, node: facts.node, relay: facts.relay, arch, systemDirs },
  };
}

/** macOS: Seatbelt, which ships with the OS. */
function decideSeatbeltHost(facts: HostFacts, options: DetectHostOptions): HostDetection {
  if (!facts.isExecutable(SANDBOX_EXEC)) {
    return {
      ok: false,
      code: "sandbox_exec_missing",
      message: `${SANDBOX_EXEC} not found; it is part of macOS`,
    };
  }
  const protect = protectedPaths(options.protect ?? [], facts.realPath);
  return {
    ok: true,
    host: { kind: "seatbelt", sandboxExec: SANDBOX_EXEC, node: facts.node, protect },
  };
}

/**
 * Pure: the real paths of heel's state, for the profile's deny. A path named
 * after another one plus a suffix (a database's `-wal`, `-shm` and
 * `-journal`) is also taken beside that one's real path: SQLite puts them
 * next to the file a linked database points at, not next to the link.
 */
export function protectedPaths(
  paths: readonly string[],
  realPath: (path: string) => string,
): string[] {
  const beside = paths.flatMap((path) =>
    paths
      .filter(
        (base) => base !== path && path.startsWith(base) && !path.slice(base.length).includes("/"),
      )
      .map((base) => `${realPath(base)}${path.slice(base.length)}`),
  );
  return [...new Set([...paths.map(realPath), ...beside])];
}

function findExecutable(
  facts: HostFacts,
  configured: string | undefined,
  candidates: readonly string[],
): string | undefined {
  if (configured !== undefined) {
    if (configured.startsWith("/") && facts.isExecutable(configured)) return configured;
    return undefined;
  }
  return candidates.find((path) => facts.isExecutable(path));
}

/** Where heel looked for a program: the configured path, or each candidate. */
function searched(configured: string | undefined, candidates: readonly string[]): string {
  if (configured === undefined) return candidates.join(" or ");
  return configured;
}

function readHostFacts(): HostFacts {
  return {
    platform: process.platform,
    arch: process.arch,
    isExecutable,
    systemDir: readSystemDir,
    realPath: realPathOf,
    // Real paths, because bwrap binds a file at the path the plan names.
    node: realpathSync.native(process.execPath),
    // relay.ts from source, relay.js in the compiled npm package.
    relay: realpathSync.native(
      fileURLToPath(new URL(`./relay${extname(fileURLToPath(import.meta.url))}`, import.meta.url)),
    ),
  };
}

function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === false;
  } catch {
    // Not there, or not executable by heel: both mean heel can't use it.
    return false;
  }
}

/** Where a path really is, in the disk's own case, as far as it exists yet. */
function realPathOf(path: string): string {
  return canonicalPath(path);
}

function readSystemDir(path: string): SystemDir | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) return undefined;
  if (stat.isSymbolicLink()) return { path, kind: "symlink", target: readlinkSync(path) };
  if (stat.isDirectory()) return { path, kind: "dir" };
  return undefined;
}
