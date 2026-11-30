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
import { sandboxEnv, secretsOf } from "./env.ts";
import {
  RELAY_PORT,
  SANDBOX_CA_FILE,
  SANDBOX_EGRESS_SOCKET,
  SANDBOX_HOME,
  SANDBOX_RELAY,
  SANDBOX_RUN,
  SANDBOX_TMP,
} from "./layout.ts";
import {
  type BwrapHost,
  DEFAULT_LIMITS,
  type SandboxLimits,
  type SandboxSpec,
  SandboxSpecError,
} from "./spec.ts";

export { sandboxEnv, sandboxNoProxy, secretsOf } from "./env.ts";

import { isUnder, overlaps, requirePath, validateLimits, validateSpec } from "./validate-spec.ts";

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
  host: BwrapHost,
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
function systemMounts(host: BwrapHost, proc: boolean): string[] {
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
  host: BwrapHost,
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

/** prlimit sets the limits, the relay (with egress) opens the proxy port, then the program runs. */
function sandboxCommand(
  host: BwrapHost,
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

function toBytes(content: string | Uint8Array): Uint8Array {
  if (typeof content === "string") return Buffer.from(content, "utf8");
  return content;
}
