/**
 * What both backends do once their process is running: the wall-time limit,
 * aborting, scrubbed output through RunState, and closing the egress proxy
 * once the program has ended.
 */
import type { ChildProcess } from "node:child_process";
import { PassThrough, type Readable, type Writable } from "node:stream";
import type { EgressDecision } from "./egress.ts";
import { type RunHow, type RunPlan, RunState, type SandboxOutcome } from "./run-state.ts";
import type { SandboxSpec } from "./spec.ts";
import type { InterceptEvent } from "./tunnel.ts";

export interface SandboxRunOptions {
  /** Aborting kills the sandbox and everything in it. */
  readonly signal?: AbortSignal;
  /** Every egress decision, for audit. */
  readonly onEgress?: (decision: EgressDecision) => void;
  /** An egress connection failed for a reason other than its decision; it was closed. */
  readonly onEgressError?: (error: unknown) => void;
  /** Every request heel read inside a credential host's tunnel, for audit. */
  readonly onCredentialRequest?: (event: InterceptEvent) => void;
  /**
   * Trust roots for credential hosts' own certificates, in place of Node's.
   * Tests only: it never comes from a spec or an account's settings.
   */
  readonly upstreamCa?: readonly string[];
}

export interface SandboxProcess {
  /**
   * The program's stdin when the spec asked for `pipe`; otherwise it reads
   * `/dev/null`. The caller owns its `error` events: a write after the
   * program exits fails with EPIPE.
   */
  readonly stdin: Writable | null;
  /** Scrubbed output. Consume both, or the program blocks once a pipe fills. */
  readonly stdout: Readable;
  readonly stderr: Readable;
  /** Settles after the program has ended, the output has drained and the egress proxy is closed. */
  readonly done: Promise<SandboxOutcome>;
  /** Kills the sandbox; `done` settles as `aborted`. */
  kill(): void;
}

export function stdinMode(spec: SandboxSpec): "pipe" | "ignore" {
  if (spec.stdin === "pipe") return "pipe";
  return "ignore";
}

export function pipedStdin(spec: SandboxSpec, child: ChildProcess): Writable | null {
  if (spec.stdin === "pipe") return child.stdin;
  return null;
}

export function supervise(
  child: ChildProcess,
  spec: SandboxSpec,
  plan: RunPlan,
  egress: { close(): Promise<void> } | undefined,
  options: SandboxRunOptions,
  how: RunHow = {},
  connect: (run: RunState) => void = () => {},
): SandboxProcess {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const run = new RunState(child, plan, stdout, stderr, how);
  connect(run);

  const timer = setTimeout(
    () => run.stop({ kind: "limit", limit: "time" }),
    plan.limits.wallTimeMs,
  );
  const onAbort = (): void => run.stop({ kind: "aborted" });
  if (options.signal?.aborted === true) onAbort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const done = run.finished.finally(async () => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    await egress?.close();
  });

  return {
    stdin: pipedStdin(spec, child),
    stdout,
    stderr,
    done,
    kill: () => run.stop({ kind: "aborted" }),
  };
}
