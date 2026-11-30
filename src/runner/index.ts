/**
 * The sandbox runner: runs one program under bubblewrap (Linux) or Seatbelt
 * (macOS) with one credential set, a confined filesystem, limits and an
 * egress allowlist.
 * `heel run` and the code-mode worker both use it.
 *
 * At boot:
 *
 *   const probe = await probeSandbox({ protect: [heelHome] });
 *   if (!probe.ok) log.warn({ code: probe.code }, probe.message); // refuse /run and code mode
 *
 * Per call, once the pipeline has allowed it:
 *
 *   const result = await runSandboxed(probe.host, {
 *     binary: "/usr/bin/gh",
 *     args: ["pr", "view", "12"],
 *     workRoot: "/srv/agents/ci-bot",
 *     cwd: "/srv/agents/ci-bot/web",
 *     secretEnv: { GH_TOKEN: token },
 *     network: { kind: "egress", allow: ["api.github.com", "github.com"] },
 *   });
 *
 * The program never goes through a shell, sees `/dev/null` on stdin, can't
 * reach heel's state or the agent's other files, and reaches the network only
 * through the egress proxy. Credentials travel to bwrap over a pipe (to
 * sandbox-exec in its environment), never on a command line, and every
 * credential value is scrubbed from the output.
 */
export type { EgressDecision, EgressTarget } from "./egress.ts";
export { EgressConfigError } from "./egress.ts";
export type { DetectHostOptions, HostUnavailableReason } from "./host.ts";
export { detectSandboxHost } from "./host.ts";
export type { ProbeOptions, SandboxProbe, SandboxUnavailableReason } from "./probe.ts";
export { probeSandbox } from "./probe.ts";
export type { SandboxProcess, SandboxResult, SandboxRunOptions } from "./run.ts";
export { runSandboxed, startSandboxed } from "./run.ts";
export type { SandboxOutcome } from "./run-state.ts";
export { REDACTED } from "./scrub.ts";
export type {
  BwrapHost,
  SandboxFile,
  SandboxHost,
  SandboxLimits,
  SandboxNetwork,
  SandboxSpec,
  SeatbeltHost,
} from "./spec.ts";
export { DEFAULT_LIMITS, SandboxSpecError } from "./spec.ts";
