/**
 * The boot probe: user namespaces are restricted on Ubuntu 24.04 and later
 * and under Docker seccomp. `heel serve` calls it once; if
 * it fails, `/run` and code mode refuse every call and the reason is logged,
 * while MCP and HTTP keep working.
 *
 * It decides by running real sandboxes, with every option heel uses, rather
 * than by reading sysctls: a host can have the AppArmor restriction on and
 * still allow bwrap through a profile. The sysctls only explain a failure.
 *
 * On macOS it runs the same trials under Seatbelt, plus three that must
 * fail: reading a file beside the work root, a direct connection to a local
 * listener, and a certificate check that would make trustd fetch from that
 * listener (seatbelt-escape.ts). A `sandbox-exec` that runs programs but no
 * longer enforces its profile fails the probe, rather than running every
 * program unconfined. Before any trial, it fails when heel's own environment
 * holds one of its secrets, which any program of heel's user could read
 * there (secret-env.ts).
 */
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Failure } from "../util/result.ts";
import { type MacUsers, macUsers, sameUserWarning } from "./console-user.ts";
import { type DetectHostOptions, detectSandboxHost, type HostUnavailableReason } from "./host.ts";
import { runSandboxed } from "./run.ts";
import type { SandboxOutcome } from "./run-state.ts";
import { escapeTrials } from "./seatbelt-escape.ts";
import { secretEnvFailure } from "./secret-env.ts";
import type { SandboxHost, SandboxSpec } from "./spec.ts";

export type SandboxUnavailableReason =
  | HostUnavailableReason
  /** bwrap is there, but the kernel or a security policy won't let it create user namespaces. */
  | "userns_unavailable"
  /** The sandbox failed for another reason; `message` says what bwrap or the relay reported. */
  | "sandbox_failed"
  /** The sandbox ran a program but let it read a file outside its grants, or reach a local listener. */
  | "sandbox_not_enforced"
  /** macOS: heel's own environment holds a secret any program of its user could read. */
  | "secret_in_environment";

export type SandboxProbe =
  | {
      readonly ok: true;
      readonly host: SandboxHost;
      /** macOS: what the sandbox can't hide on this Mac, said at startup and in `heel status`. */
      readonly warning?: string;
    }
  | Failure<SandboxUnavailableReason>;

export interface ProbeOptions extends DetectHostOptions {
  /** Where the trial's empty work root is created; defaults to the OS temp directory. */
  readonly scratchDir?: string;
  /** Per trial; a sandbox that takes longer to start than this is treated as broken. */
  readonly timeoutMs?: number;
  /**
   * heel's own environment, checked for its secrets on macOS. `heel serve`
   * passes the one it started with; left out, there is nothing to check.
   */
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /** macOS: heel's uid and the console's owner; read from the system when left out. */
  readonly macUsers?: MacUsers;
}

/** Sysctls that explain why unprivileged user namespaces fail. Absent ones are `undefined`. */
export interface UsernsSysctls {
  readonly maxUserNamespaces?: number;
  /** Debian's switch. */
  readonly unprivilegedUsernsClone?: number;
  /** Ubuntu 23.10+. */
  readonly apparmorRestrict?: number;
}

/** A program every supported host has under `/usr`. */
const TRIAL_BINARY = "/usr/bin/true";
const DEFAULT_TIMEOUT_MS = 15_000;
/** bwrap's messages when it can't create or configure a user namespace. */
const USERNS_FAILURE =
  /user namespace|uid map|gid map|setgroups|new namespace|unshare|operation not permitted|permission denied/i;

/**
 * Two trials: a bare sandbox, then one with egress, which also proves Node
 * and the relay run inside it.
 */
export async function probeSandbox(options: ProbeOptions = {}): Promise<SandboxProbe> {
  const detection = detectSandboxHost(options);
  if (!detection.ok) return detection;
  const { host } = detection;
  if (host.kind === "seatbelt") {
    const secret = secretEnvFailure(options.environment ?? {});
    if (secret !== undefined) return secret;
  }
  const root = await realpath(await mkdtemp(join(options.scratchDir ?? tmpdir(), "heel-probe-")));
  const workRoot = join(root, "work");
  await mkdir(workRoot);
  try {
    const base: SandboxSpec = {
      binary: TRIAL_BINARY,
      args: [],
      workRoot,
      cwd: workRoot,
      limits: { wallTimeMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS },
    };
    const bare = await runSandboxed(host, base);
    const bareFailure = trialFailure(host, bare.outcome, bare.stderr.toString("utf8"));
    if (bareFailure !== undefined) return bareFailure;

    // The discard port on loopback: never dialled, since `true` makes no connection.
    const egress = await runSandboxed(host, {
      ...base,
      network: { kind: "egress", allow: ["127.0.0.1:9"] },
    });
    const egressFailure = trialFailure(host, egress.outcome, egress.stderr.toString("utf8"));
    if (egressFailure !== undefined) {
      return { ...egressFailure, message: `the egress trial failed: ${egressFailure.message}` };
    }
    if (host.kind === "seatbelt") {
      const canary = join(root, "canary");
      await writeFile(canary, "heel probe\n");
      const read = await runSandboxed(host, { ...base, binary: HEAD, args: [canary] });
      const leaked = enforcementFailure(read.outcome, read.stdout.toString("utf8"));
      if (leaked !== undefined) return leaked;
      const escaped = await escapeTrials(host, base);
      if (escaped !== undefined) return escaped;
      const warning = sameUserWarning(options.macUsers ?? macUsers());
      if (warning !== undefined) return { ok: true, host, warning };
    }
    return { ok: true, host };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Under `/usr` on both hosts, so the spec checks allow it as a binary. */
const HEAD = "/usr/bin/head";

/** Why a trial failed; user namespaces only explain a failure under bwrap. */
function trialFailure(
  host: SandboxHost,
  outcome: SandboxOutcome,
  stderr: string,
): Extract<SandboxProbe, { ok: false }> | undefined {
  if (host.kind === "seatbelt" && outcome.kind === "sandbox_error") {
    return { ok: false, code: "sandbox_failed", message: outcome.detail };
  }
  return classifyTrial(outcome, stderr, readUsernsSysctls());
}

/** Pure: a failure when the canary trial read the file it must not reach. */
export function enforcementFailure(
  outcome: SandboxOutcome,
  stdout: string,
): Extract<SandboxProbe, { ok: false }> | undefined {
  if (outcome.kind === "exited" && outcome.code !== 0 && stdout === "") return undefined;
  return {
    ok: false,
    code: "sandbox_not_enforced",
    message: "sandbox-exec ran a program but didn't stop it reading a file outside its grants",
  };
}

/** Pure: why a trial run failed, or `undefined` if it succeeded. */
export function classifyTrial(
  outcome: SandboxOutcome,
  stderr: string,
  sysctls: UsernsSysctls,
): Extract<SandboxProbe, { ok: false }> | undefined {
  switch (outcome.kind) {
    case "exited": {
      if (outcome.code === 0) return undefined;
      const said = stderr.trim().split("\n")[0] ?? "";
      const exited = `the trial program exited with status ${outcome.code}`;
      if (said === "") return { ok: false, code: "sandbox_failed", message: exited };
      return { ok: false, code: "sandbox_failed", message: `${exited}: ${said}` };
    }
    case "limit":
      return {
        ok: false,
        code: "sandbox_failed",
        message: `the trial passed the ${outcome.limit} limit`,
      };
    case "aborted":
      return { ok: false, code: "sandbox_failed", message: "the trial was aborted" };
    case "sandbox_error": {
      const hint = usernsHint(sysctls);
      if (hint !== undefined || USERNS_FAILURE.test(outcome.detail)) {
        return {
          ok: false,
          code: "userns_unavailable",
          message: `bubblewrap can't create a user namespace (${outcome.detail}). ${hint ?? CONTAINER_HINT}`,
        };
      }
      return { ok: false, code: "sandbox_failed", message: outcome.detail };
    }
  }
}

const CONTAINER_HINT =
  "If heel runs in a container, its seccomp profile must allow unshare and clone with CLONE_NEWUSER (for Docker, a custom --security-opt seccomp profile).";

/** Pure: the sysctl to change, when one explains the failure. */
export function usernsHint(sysctls: UsernsSysctls): string | undefined {
  if (sysctls.maxUserNamespaces === 0) {
    return "user.max_user_namespaces is 0; set it above 0 (for example sysctl -w user.max_user_namespaces=15000).";
  }
  if (sysctls.unprivilegedUsernsClone === 0) {
    return "kernel.unprivileged_userns_clone is 0; set it to 1.";
  }
  if (sysctls.apparmorRestrict === 1) {
    return "kernel.apparmor_restrict_unprivileged_userns is 1; give bwrap an AppArmor profile that allows userns, or set it to 0.";
  }
  return undefined;
}

export function readUsernsSysctls(): UsernsSysctls {
  return {
    ...sysctl("maxUserNamespaces", "/proc/sys/user/max_user_namespaces"),
    ...sysctl("unprivilegedUsernsClone", "/proc/sys/kernel/unprivileged_userns_clone"),
    ...sysctl("apparmorRestrict", "/proc/sys/kernel/apparmor_restrict_unprivileged_userns"),
  };
}

function sysctl(key: keyof UsernsSysctls, path: string): UsernsSysctls {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    // The kernel doesn't have this switch, so it can't be the cause.
    return {};
  }
  const value = Number(text.trim());
  if (Number.isInteger(value)) return { [key]: value };
  return {};
}
