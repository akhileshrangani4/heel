/**
 * The checks `planSandbox` runs before it builds anything. A spec, a limit
 * or a path that would weaken the sandbox is refused with `SandboxSpecError`.
 */
import { posix } from "node:path";
import { PLACEHOLDER_PREFIX } from "./credential-auth.ts";
import { EgressConfigError, isAllowlisted, parseEgressAllow } from "./egress.ts";
import { SANDBOX_CA_FILE, TRUST_ENV } from "./layout.ts";
import {
  type CredentialInjection,
  MAX_WALL_TIME_MS,
  type SandboxLimits,
  type SandboxSpec,
  SandboxSpecError,
} from "./spec.ts";

/** Paths the sandbox builds itself; nothing from the host may be mounted at, above or below them. */
const SANDBOX_ROOTS = ["/heel", "/proc", "/dev", "/sys"];
/**
 * The host's system view, mounted read-only (or as links into `/usr`). The
 * work root can't sit in it, and an extra read-only path inside `/usr` is
 * already visible.
 */
const SYSTEM_ROOTS = ["/usr", "/etc", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];
/**
 * The sandbox's `/tmp` is its own tmpfs. A host path below `/tmp` can be
 * mounted on top of it, but mounting `/tmp` itself (or `/`) would expose the
 * host's shared temporary files.
 */
const SANDBOX_TMPFS = "/tmp";

/** Variables the runner sets itself. */
const RESERVED_ENV = new Set([
  "HOME",
  "TMPDIR",
  "PATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  ...TRUST_ENV,
]);
/** Prefixes that make the dynamic loader or a runtime load code the caller didn't name. */
const RESERVED_ENV_PREFIXES = ["LD_", "NODE_", "BASH_FUNC_"];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function validateSpec(spec: SandboxSpec): void {
  requirePath("binary", spec.binary);
  requirePath("work root", spec.workRoot);
  requirePath("cwd", spec.cwd);
  const reserved = [...SANDBOX_ROOTS, ...SYSTEM_ROOTS].find((root) =>
    overlaps(spec.workRoot, root),
  );
  if (reserved !== undefined || isUnder(SANDBOX_TMPFS, spec.workRoot)) {
    throw new SandboxSpecError(
      `the work root ${spec.workRoot} overlaps ${reserved ?? SANDBOX_TMPFS}`,
    );
  }
  if (!isUnder(spec.cwd, spec.workRoot)) {
    throw new SandboxSpecError(`cwd ${spec.cwd} is outside the work root ${spec.workRoot}`);
  }
  // A binary the agent can write to is a binary the agent can swap (I-34).
  for (const path of [spec.binary, ...(spec.readOnlyPaths ?? [])]) {
    requirePath("read-only path", path);
    if (overlaps(path, spec.workRoot)) {
      throw new SandboxSpecError(`${path} is inside the writable work root`);
    }
    if (!isMountableReadOnly(path)) {
      throw new SandboxSpecError(`${path} can't be mounted into the sandbox`);
    }
  }
  for (const env of [spec.env, spec.secretEnv]) {
    for (const [name, value] of Object.entries(env ?? {})) validateEnv(name, value);
  }
  const shadowed = Object.keys(spec.env ?? {}).find((name) =>
    Object.hasOwn(spec.secretEnv ?? {}, name),
  );
  if (shadowed !== undefined) {
    throw new SandboxSpecError(`${shadowed} is in both env and secretEnv`);
  }
  const names = new Set<string>();
  for (const file of spec.files ?? []) {
    if (
      !FILE_NAME.test(file.name) ||
      file.name === "egress.sock" ||
      file.name === SANDBOX_CA_FILE
    ) {
      throw new SandboxSpecError(`bad sandbox file name: ${JSON.stringify(file.name)}`);
    }
    if (names.has(file.name)) throw new SandboxSpecError(`duplicate sandbox file: ${file.name}`);
    names.add(file.name);
  }
  for (const arg of spec.args) {
    if (arg.includes("\0")) throw new SandboxSpecError("an argument contains a NUL byte");
  }
  if (spec.network?.kind === "egress" && spec.network.allow.length === 0) {
    throw new SandboxSpecError("egress needs at least one allowed host; use network none instead");
  }
  if (spec.network?.kind === "egress" && spec.network.inject !== undefined) {
    validateInjection(spec.network.allow, spec.network.inject, spec);
  }
}

/** Credential hosts are allowlisted, the placeholder is one heel made, and no real credential rides along. */
function validateInjection(
  allow: readonly string[],
  inject: CredentialInjection,
  spec: SandboxSpec,
): void {
  let allowed: ReturnType<typeof parseEgressAllow>;
  let hosts: ReturnType<typeof parseEgressAllow>;
  try {
    allowed = parseEgressAllow(allow);
    hosts = parseEgressAllow(inject.hosts);
  } catch (error) {
    if (error instanceof EgressConfigError) throw new SandboxSpecError(error.message);
    throw error;
  }
  if (hosts.length === 0) {
    throw new SandboxSpecError("credential injection needs at least one host");
  }
  const outside = hosts.find((target) => !isAllowlisted(allowed, target));
  if (outside !== undefined) {
    throw new SandboxSpecError(
      `credential host ${outside.host}:${outside.port} isn't in the egress list`,
    );
  }
  if (!new RegExp(`^${PLACEHOLDER_PREFIX}[0-9a-f]{16,}$`).test(inject.placeholder)) {
    throw new SandboxSpecError("the credential placeholder isn't one heel made");
  }
  // With a placeholder, the real credential has no business in the sandbox at all.
  if (Object.keys(spec.secretEnv ?? {}).length > 0) {
    throw new SandboxSpecError(
      "a sandbox with credential hosts can't also get credential variables",
    );
  }
}

/** Pure: a variable the runner sets itself, or one that makes a runtime load code; a spec can't set it. */
export function isReservedEnv(name: string): boolean {
  return RESERVED_ENV.has(name) || RESERVED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function validateEnv(name: string, value: string): void {
  if (!ENV_NAME.test(name)) throw new SandboxSpecError(`bad environment variable name: ${name}`);
  if (isReservedEnv(name)) {
    throw new SandboxSpecError(`${name} is set by the runner and can't be overridden`);
  }
  if (value.includes("\0")) throw new SandboxSpecError(`${name} contains a NUL byte`);
}

export function validateLimits(limits: SandboxLimits): void {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new SandboxSpecError(`limit ${name} must be a positive integer`);
    }
  }
  // Node fires a longer timer at once, which would kill every program on start.
  if (limits.wallTimeMs > MAX_WALL_TIME_MS) {
    throw new SandboxSpecError(`limit wallTimeMs can't exceed ${MAX_WALL_TIME_MS}`);
  }
}

/** Absolute, normalized, no trailing slash, no NUL: bwrap and the checks above compare strings. */
export function requirePath(what: string, path: string): void {
  if (
    !path.startsWith("/") ||
    path.includes("\0") ||
    posix.normalize(path) !== path ||
    (path.length > 1 && path.endsWith("/"))
  ) {
    throw new SandboxSpecError(
      `${what} must be an absolute, normalized path: ${JSON.stringify(path)}`,
    );
  }
}

/** Inside `/usr` (already visible), or clear of the sandbox's own and system directories and the shared `/tmp`. */
function isMountableReadOnly(path: string): boolean {
  if (isUnder(path, "/usr") && path !== "/usr") return true;
  if (SANDBOX_ROOTS.some((root) => overlaps(path, root))) return false;
  if (SYSTEM_ROOTS.some((root) => overlaps(path, root))) return false;
  return !isUnder(SANDBOX_TMPFS, path);
}

export function isUnder(path: string, root: string): boolean {
  if (path === root) return true;
  if (root === "/") return path.startsWith("/");
  return path.startsWith(`${root}/`);
}

export function overlaps(a: string, b: string): boolean {
  return isUnder(a, b) || isUnder(b, a);
}
