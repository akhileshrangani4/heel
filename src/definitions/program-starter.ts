import type { SandboxProcess, SandboxRunOptions } from "../runner/run.ts";
import type { SandboxHost, SandboxSpec } from "../runner/spec.ts";
import { startUnsandboxed } from "../runner/unsandboxed.ts";

export type StartSandboxed = (
  host: SandboxHost,
  spec: SandboxSpec,
  options?: SandboxRunOptions,
) => Promise<SandboxProcess>;

export type StartUnsandboxed = (
  spec: SandboxSpec,
  options?: SandboxRunOptions,
) => Promise<SandboxProcess>;

/** Starts one program for an account, in the sandbox or (by the owner's choice) outside it. */
export type StartProgram = StartUnsandboxed;

export interface StarterDeps {
  /** The host's sandbox facts; null where bubblewrap isn't usable. */
  sandbox: SandboxHost | null;
  start: StartSandboxed;
  /** Tests only; the real runner otherwise. */
  startUnsandboxed?: StartUnsandboxed;
}

/**
 * How an account's program starts. In the sandbox, unless its owner chose
 * `--no-sandbox` for it (ADR 0011); null where the sandbox can't run and they
 * didn't, so its calls are refused as before. Never a fallback: a sandboxed
 * account never runs outside it.
 */
export function programStarter(noSandbox: boolean, deps: StarterDeps): StartProgram | null {
  if (noSandbox) return deps.startUnsandboxed ?? startUnsandboxed;
  const host = deps.sandbox;
  if (host === null) return null;
  return (spec, options) => deps.start(host, spec, options);
}
