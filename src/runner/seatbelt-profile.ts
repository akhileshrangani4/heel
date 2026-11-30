/**
 * The Seatbelt profile for one sandboxed process on macOS, as text, built by
 * a pure function so every rule is table-testable without `sandbox-exec`.
 *
 * It denies everything, then allows:
 * - reading the system (`/usr`, `/bin`, `/sbin`, `/System`, the TLS roots
 *   and time zones), the program's binary at its path and its real path,
 *   shared-library roots, and the extra read-only paths the spec names. Of
 *   the Homebrew prefixes (`/usr/local`, `/opt/homebrew`) only programs and
 *   libraries are read, never `etc` or `var`;
 * - reading and writing the work root and the run's own HOME and TMPDIR,
 *   and reading the run's files (credential files, the CA bundle);
 * - stat on the directories leading to each grant, so a program can resolve
 *   its own paths;
 * - running programs and signalling or inspecting only its own processes;
 * - with egress, one TCP connection target: heel's proxy on its port on
 *   127.0.0.1 (IPv4 only, so not `[::1]` on that port). Nothing else on the
 *   network, no listening, no Unix sockets;
 * - one system service: user lookup. No certificate trust (trustd fetches a
 *   certificate's issuer URL for whoever asks, from outside the sandbox), no
 *   keychain, no launchd jobs, no AppleEvents, so nothing can start or fetch
 *   outside the sandbox. Programs verify TLS from the CA bundle heel writes.
 *
 * Any other path reads as missing (ENOENT), as it would under bwrap where it
 * isn't mounted, rather than as forbidden: programs probing for a config file
 * up the tree (Node's `package.json` lookup) carry on instead of failing.
 *
 * heel's own state (`protect`) is denied outright, including stat, whatever
 * an earlier rule granted; Seatbelt applies the last matching rule. A local
 * MCP server's work root sits inside heel's home, so a protected directory
 * that holds the work root is denied just before the work root is granted;
 * every other protected path is denied after it, as the profile's last rule,
 * so no grant can cover it even if the plan's check (which refuses a work
 * root holding protected state) were to miss one. Seatbelt matches paths
 * without case, and so do these checks (`folded`).
 */

import { pathKey } from "../util/canonical-path.ts";
import { HOMEBREW_READ_TREES, homebrewRules } from "./seatbelt-libraries.ts";
import { SandboxSpecError } from "./spec.ts";
import { isUnder } from "./validate-spec.ts";

export interface SeatbeltProfileInput {
  /** Directory trees the program may read. Real paths. */
  readonly readTrees: readonly string[];
  /** Single files the program may read (its binary, a config file). Real paths. */
  readonly readFiles: readonly string[];
  /** Directory trees the program may read and write: the run's HOME and TMPDIR. Real paths. */
  readonly writeTrees: readonly string[];
  /** The agent's work root, read-write, granted after `protect`. Real path. */
  readonly workRoot: string;
  /** Denied to read, write and stat, after every other grant but the work root. Real paths. */
  readonly protect: readonly string[];
  /** The egress proxy's loopback port, when the program may use the network. */
  readonly proxyPort?: number;
}

/** ENOENT: what a denied read reports, so a path outside the grants looks absent. */
const MISSING = "(with errno 2)";

/** What every program needs to start and find its libraries, time zone and TLS roots. */
export const SYSTEM_READ_TREES: readonly string[] = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library/Apple",
  // Apple's git, make and the like are shims into the developer tools.
  "/Library/Developer/CommandLineTools",
  "/private/etc/ssl",
  "/private/var/db/timezone",
];
export const SYSTEM_READ_FILES: readonly string[] = [
  "/",
  // The top-level links into /private, which resolving a path lstats.
  "/var",
  "/tmp",
  "/etc",
  "/private/etc/localtime",
  "/private/var/db/xcode_select_link",
  "/dev/null",
  "/dev/zero",
  "/dev/random",
  "/dev/urandom",
];
/**
 * Mach services a program may look up: user lookup (getpwuid), nothing else.
 * Never `com.apple.trustd` or `com.apple.trustd.agent`: a certificate check
 * through them downloads the issuer named in the certificate, from outside
 * the sandbox, to any URL, even with no network.
 */
export const MACH_SERVICES: readonly string[] = ["com.apple.system.opendirectoryd.libinfo"];

export function seatbeltProfile(input: SeatbeltProfileInput): string {
  const readTrees = [...SYSTEM_READ_TREES, ...HOMEBREW_READ_TREES, ...input.readTrees];
  const readFiles = [...SYSTEM_READ_FILES, ...input.readFiles];
  const granted = [...readTrees, ...readFiles, ...input.writeTrees];
  const lines = [
    "(version 1)",
    "(deny default)",
    `(deny file-read* ${MISSING})`,
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read)",
    `(allow mach-lookup ${MACH_SERVICES.map((name) => `(global-name ${sbplString(name)})`).join(" ")})`,
    '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))',
    `(allow file-read* ${filters(SYSTEM_READ_TREES, SYSTEM_READ_FILES)})`,
    // `/usr` covers `/usr/local`: hide Homebrew's etc and var, keep its programs and libraries.
    ...homebrewRules(),
    ...allow("file-read*", filters(input.readTrees, input.readFiles)),
    `(allow file-read-metadata ${filters([], granted.flatMap(ancestors))})`,
    `(allow file-read* file-write* ${filters(input.writeTrees, [])})`,
    // Pipes heel gave the program, reached by name.
    '(allow file-write* (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/fd/[0-9]+$"))',
    '(allow file-read* (literal "/dev/stdin") (regex #"^/dev/fd/[0-9]+$"))',
  ];
  if (input.proxyPort !== undefined) {
    const port = input.proxyPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new SandboxSpecError(`bad egress proxy port: ${port}`);
    }
    // `tcp4`: IPv4 only. `localhost` in `ip` also matches `[::1]`, where the proxy doesn't listen.
    lines.push(`(allow network-outbound (remote tcp4 "localhost:${port}"))`);
  }
  // A local MCP server's work root sits inside heel's home: the home is denied before the work
  // root is granted, with the way to it. Every other protected path is denied after, last.
  const { around, rest } = splitProtect(input.protect, input.workRoot);
  lines.push(...deny(around));
  lines.push(`(allow file-read-metadata ${filters([], ancestors(input.workRoot))})`);
  lines.push(`(allow file-read* file-write* ${filters([input.workRoot], [])})`);
  lines.push(...deny(rest));
  return `${lines.join("\n")}\n`;
}

/**
 * Pure: the protected paths that hold the work root (heel's home, for a
 * local MCP server's), and the rest. Compared without case, as Seatbelt
 * matches: a path that only differs in case is the same directory.
 */
export function splitProtect(
  protect: readonly string[],
  workRoot: string,
): { around: string[]; rest: string[] } {
  const holds = (path: string) =>
    isUnder(folded(workRoot), folded(path)) && folded(path) !== folded(workRoot);
  return { around: protect.filter(holds), rest: protect.filter((path) => !holds(path)) };
}

/**
 * Pure: a path as Seatbelt compares it on a Mac's usual disk, without case.
 * Folding refuses more, never less, on a disk that keeps case.
 */
export function folded(path: string): string {
  return pathKey(path, "darwin");
}

function deny(paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  return [`(deny file-read* file-write* ${filters(paths, [])} ${MISSING})`];
}

/** An allow rule, or none when it has no filters: Seatbelt reads `(allow op)` as everything. */
function allow(operations: string, filtered: string): string[] {
  if (filtered === "") return [];
  return [`(allow ${operations} ${filtered})`];
}

function filters(trees: readonly string[], files: readonly string[]): string {
  return [
    ...[...new Set(trees)].map((path) => `(subpath ${sbplPath(path)})`),
    ...[...new Set(files)].map((path) => `(literal ${sbplPath(path)})`),
  ].join(" ");
}

/** Pure: every directory above `path`, from its parent up to `/`. */
export function ancestors(path: string): string[] {
  const found: string[] = [];
  let at = path;
  while (at !== "/" && at.includes("/")) {
    at = at.slice(0, at.lastIndexOf("/")) || "/";
    found.push(at);
  }
  return found;
}

function sbplPath(path: string): string {
  if (!path.startsWith("/")) throw new SandboxSpecError(`not an absolute path: ${path}`);
  return sbplString(path);
}

/**
 * Pure: a string literal in Seatbelt's profile language. Backslash and
 * double quote are escaped; a control character can't be written safely,
 * so a path holding one is refused.
 */
export function sbplString(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new SandboxSpecError(`a path holds a control character: ${JSON.stringify(text)}`);
  }
  return `"${text.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
