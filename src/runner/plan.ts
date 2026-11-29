/**
 * The bubblewrap command line for one sandboxed process, built by a pure
 * function so every mount, namespace and environment variable is table-testable
 * without bwrap.
 *
 * Inside the sandbox the program sees:
 * - `/usr` (and the host's `/bin`, `/lib*` links into it), the CA bundle,
 *   and any extra read-only paths the caller names, all read-only;
 * - its binary, read-only at the same absolute path;
 * - the work root, read-write at the same path, starting in `cwd`;
 * - a private `/proc`, a minimal `/dev`, and tmpfs `HOME` (`/heel/home`) and `/tmp`;
 * - credential files, read-only under `/heel/run`;
 * - with credential hosts, a CA bundle at `/heel/run/ca.pem` that trusts
 *   heel's per-sandbox CA, which the egress proxy uses to add the credential
 *   on the wire, so the program only ever holds a placeholder;
 * - nothing else from the host: no other home directories, no `/etc/passwd`,
 *   no heel state, and no network unless egress is on.
 */
import { parseHostPort } from "./egress.ts";
import {
  RELAY_PORT,
  SANDBOX_CA_FILE,
  SANDBOX_CA_PATH,
  SANDBOX_EGRESS_SOCKET,
  SANDBOX_HOME,
  SANDBOX_RELAY,
  SANDBOX_RUN,
  SANDBOX_TMP,
  TRUST_ENV,
} from "./layout.ts";
import {
  DEFAULT_LIMITS,
  type SandboxHost,
  type SandboxLimits,
  type SandboxSpec,
  SandboxSpecError,
} from "./spec.ts";
import { isUnder, overlaps, requirePath, validateLimits, validateSpec } from "./validate-spec.ts";

/** The sandbox's own loopback names, reached directly rather than through the proxy. */
const LOOPBACK_NAMES = ["localhost", "127.0.0.1", "::1"];

/**
 * `NO_PROXY` for a sandbox: its own loopback, so Node's env proxy doesn't
 * send a server talking to itself out to heel. A loopback name the egress
 * list allows (a service on the host's loopback) is left out: that one must
 * go through the proxy, the only route to the host.
 */
export function sandboxNoProxy(allow: readonly string[]): string {
  const allowed = new Set(allow.map((entry) => parseHostPort(entry, 443)?.host));
  return LOOPBACK_NAMES.filter((name) => !allowed.has(name)).join(",");
}
const SANDBOX_PATH_ENV = "/usr/local/bin:/usr/bin:/bin";

/** One fd the child inherits: data heel writes into it, or a status pipe heel reads. */
export type PlanFd =
  | { readonly fd: number; readonly kind: "write"; readonly data: Uint8Array }
  | { readonly fd: number; readonly kind: "status" };

type PlanFdRequest =
  | { readonly kind: "write"; readonly data: Uint8Array }
  | { readonly kind: "status" };

export interface SandboxPlan {
  /**
   * bwrap's real argv: `--args 3 -- <command…>`. Every option, including the
   * credential `--setenv`s, travels over fd 3 instead, because any local user
   * can read a process's `/proc/<pid>/cmdline` but only its owner can read
   * `environ`. The command itself is the agent's own argv and isn't secret.
   */
  readonly argv: readonly string[];
  /** The options sent over fd 3, for inspection and tests. */
  readonly options: readonly string[];
  /** Extra fds from 3 upward, in order. */
  readonly fds: readonly PlanFd[];
  /** The fd bwrap reports `child-pid` on once the sandbox is set up. */
  readonly statusFd: number;
  readonly limits: SandboxLimits;
  /** Values scrubbed from stdout and stderr. */
  readonly secrets: readonly string[];
}

/** The fd carrying bwrap's options; always the first extra fd. */
export const ARGS_FD = 3;

/**
 * The bwrap invocation for `spec`. `egressSocket` is the host path of the
 * egress proxy's socket, required exactly when the spec asks for egress;
 * `trust` is the CA bundle (PEM) the sandbox trusts, required exactly when
 * the spec names credential hosts. Throws `SandboxSpecError` for anything
 * that would weaken the sandbox.
 */
export function planSandbox(
  host: SandboxHost,
  spec: SandboxSpec,
  seccomp: Uint8Array,
  egressSocket?: string,
  trust?: string,
): SandboxPlan {
  validateSpec(spec);
  const limits = { ...DEFAULT_LIMITS, ...spec.limits };
  validateLimits(limits);
  const egress = spec.network?.kind === "egress";
  if (egress !== (egressSocket !== undefined)) {
    throw new SandboxSpecError("an egress socket is needed exactly when the network is egress");
  }
  const injects = spec.network?.kind === "egress" && spec.network.inject !== undefined;
  if (injects !== (trust !== undefined)) {
    throw new SandboxSpecError(
      "a CA bundle is needed exactly when the sandbox has credential hosts",
    );
  }
  if (egressSocket !== undefined) requirePath("egress socket", egressSocket);
  // These run with the credentials in their environment, so the agent mustn't be able to swap them (I-34).
  const trusted = [host.prlimit];
  if (egress) trusted.push(host.node, host.relay);
  for (const path of trusted) {
    if (overlaps(path, spec.workRoot)) {
      throw new SandboxSpecError(`${path} is inside the writable work root`);
    }
  }

  // fd 3 (the options) is filled in last, once every other fd number is known.
  const fds: PlanFd[] = [];
  const allocate = (request: PlanFdRequest): number => {
    const number = ARGS_FD + 1 + fds.length;
    fds.push({ ...request, fd: number });
    return number;
  };
  const statusFd = allocate({ kind: "status" });
  const seccompFd = allocate({ kind: "write", data: seccomp });

  const options = [
    ...NAMESPACE_OPTIONS,
    "--json-status-fd",
    String(statusFd),
    "--seccomp",
    String(seccompFd),
    ...systemMounts(host, spec.proc !== false),
    ...programMounts(host, spec, egressSocket),
  ];
  const files = [...(spec.files ?? [])];
  if (trust !== undefined) files.push({ name: SANDBOX_CA_FILE, content: trust });
  for (const file of files) {
    const fd = allocate({ kind: "write", data: toBytes(file.content) });
    options.push("--ro-bind-data", String(fd), `${SANDBOX_RUN}/${file.name}`);
  }
  options.push("--bind", spec.workRoot, spec.workRoot, "--remount-ro", "/", "--chdir", spec.cwd);
  for (const [name, value] of Object.entries(sandboxEnv(spec, egress, trust !== undefined))) {
    options.push("--setenv", name, value);
  }

  const optionBytes = Buffer.from(options.map((option) => `${option}\0`).join(""), "utf8");
  return {
    argv: ["--args", String(ARGS_FD), "--", ...sandboxCommand(host, spec, limits, egress)],
    options,
    fds: [{ fd: ARGS_FD, kind: "write", data: optionBytes }, ...fds],
    statusFd,
    limits,
    secrets: secretsOf(spec),
  };
}

const NAMESPACE_OPTIONS = [
  "--unshare-user",
  "--unshare-pid",
  "--unshare-ipc",
  "--unshare-uts",
  "--unshare-net",
  "--unshare-cgroup-try",
  "--disable-userns",
  "--die-with-parent",
  "--new-session",
  "--clearenv",
  "--hostname",
  "heel-sandbox",
];

/** The read-only system view plus the sandbox's own `/proc`, `/dev` and tmpfs directories. */
function systemMounts(host: SandboxHost, proc: boolean): string[] {
  const options = ["--ro-bind", "/usr", "/usr"];
  for (const dir of host.systemDirs) {
    if (dir.kind === "symlink") options.push("--symlink", dir.target, dir.path);
    else options.push("--ro-bind", dir.path, dir.path);
  }
  for (const certs of ["/etc/ssl", "/etc/ca-certificates", "/etc/pki"]) {
    options.push("--ro-bind-try", certs, certs);
  }
  if (proc) options.push("--proc", "/proc");
  options.push(
    "--dev",
    "/dev",
    "--tmpfs",
    SANDBOX_TMP,
    "--dir",
    "/heel",
    "--tmpfs",
    SANDBOX_HOME,
    "--dir",
    SANDBOX_RUN,
  );
  return options;
}

/** The binary, extra read-only paths and, with egress, the relay and the proxy socket. */
function programMounts(
  host: SandboxHost,
  spec: SandboxSpec,
  egressSocket: string | undefined,
): string[] {
  const readOnly = new Set<string>(spec.readOnlyPaths ?? []);
  readOnly.add(spec.binary);
  readOnly.add(host.prlimit);
  if (egressSocket !== undefined) readOnly.add(host.node);
  const options: string[] = [];
  for (const path of readOnly) {
    // `/usr` is already mounted, and bwrap can't create a mount point inside a read-only mount.
    if (!isUnder(path, "/usr")) options.push("--ro-bind", path, path);
  }
  if (egressSocket !== undefined) {
    options.push(
      "--ro-bind",
      host.relay,
      SANDBOX_RELAY,
      "--bind",
      egressSocket,
      SANDBOX_EGRESS_SOCKET,
    );
  }
  return options;
}

/** The program's whole environment; nothing is inherited from heel. */
export function sandboxEnv(
  spec: SandboxSpec,
  egress: boolean,
  trust = false,
): Record<string, string> {
  const env: Record<string, string> = {
    ...spec.env,
    ...spec.secretEnv,
    HOME: SANDBOX_HOME,
    TMPDIR: SANDBOX_TMP,
    PATH: SANDBOX_PATH_ENV,
  };
  if (egress) {
    const proxy = `http://127.0.0.1:${RELAY_PORT}`;
    const noProxy = sandboxNoProxy(egressAllow(spec.network));
    Object.assign(env, {
      HTTPS_PROXY: proxy,
      HTTP_PROXY: proxy,
      https_proxy: proxy,
      http_proxy: proxy,
      // Node's fetch and http ignore the proxy variables without it, and there is no other route.
      NODE_USE_ENV_PROXY: "1",
      // Loopback is the sandbox's own network namespace; the proxy would refuse it anyway.
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    });
  }
  if (trust) for (const name of TRUST_ENV) env[name] = SANDBOX_CA_PATH;
  return env;
}

/** prlimit sets the limits, the relay (with egress) opens the proxy port, then the program runs. */
function sandboxCommand(
  host: SandboxHost,
  spec: SandboxSpec,
  limits: SandboxLimits,
  egress: boolean,
): string[] {
  const command = [
    host.prlimit,
    "--core=0",
    `--data=${limits.memoryBytes}`,
    `--nproc=${limits.maxProcesses}`,
    "--",
  ];
  if (egress) {
    command.push(
      host.node,
      SANDBOX_RELAY,
      "--socket",
      SANDBOX_EGRESS_SOCKET,
      "--port",
      String(RELAY_PORT),
      "--",
    );
  }
  command.push(spec.binary, ...spec.args);
  return command;
}

/** Every value scrubbed from the output: credential env values and the explicit list. */
export function secretsOf(spec: SandboxSpec): string[] {
  const values = [...Object.values(spec.secretEnv ?? {}), ...(spec.secrets ?? [])];
  return [...new Set(values.filter((value) => value !== ""))];
}

function toBytes(content: string | Uint8Array): Uint8Array {
  if (typeof content === "string") return Buffer.from(content, "utf8");
  return content;
}

function egressAllow(network: SandboxSpec["network"]): readonly string[] {
  if (network?.kind === "egress") return network.allow;
  return [];
}
