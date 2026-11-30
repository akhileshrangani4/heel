/**
 * Runs one program under bubblewrap (Linux) or Seatbelt (macOS, in
 * seatbelt-run.ts). This is the effectful shell around `planSandbox`: it
 * starts the egress proxy when the spec asks for one, spawns bwrap without a
 * shell, feeds it its options over a pipe, scrubs credentials from the
 * output, enforces the wall-time and output limits, and tears everything
 * down when the program ends.
 *
 * The caller (`heel run`, the code-mode worker) decides whether the
 * program may run at all; this module only makes sure that, when it runs, it
 * runs contained.
 */
import { type ChildProcess, type StdioOptions, spawn } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { egressFor, egressSocket, type OpenEgress } from "./open-egress.ts";
import { ARGS_FD, planSandbox, type SandboxPlan } from "./plan.ts";
import type { RunState, SandboxOutcome } from "./run-state.ts";
import { startSeatbelt } from "./seatbelt-run.ts";
import { buildSeccompFilter } from "./seccomp.ts";
import type { BwrapHost, SandboxHost, SandboxSpec } from "./spec.ts";
import { type SandboxProcess, type SandboxRunOptions, stdinMode, supervise } from "./supervise.ts";

export type { SandboxProcess, SandboxRunOptions } from "./supervise.ts";

export interface SandboxResult {
  readonly outcome: SandboxOutcome;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

/**
 * Starts `spec` under the host's sandbox. Throws `SandboxSpecError` for a
 * spec that would weaken the sandbox and `EgressConfigError` for a bad
 * allowlist, before anything runs; everything after that is reported
 * through `done`.
 */
export async function startSandboxed(
  host: SandboxHost,
  spec: SandboxSpec,
  options: SandboxRunOptions = {},
): Promise<SandboxProcess> {
  if (host.kind === "seatbelt") return startSeatbelt(host, spec, options);
  const egress = await egressFor(spec, options, "socket");
  let plan: SandboxPlan;
  try {
    plan = planSandbox(
      host,
      spec,
      buildSeccompFilter(host.arch),
      egressSocket(egress),
      egress?.trust,
    );
  } catch (error) {
    await egress?.close();
    throw error;
  }
  try {
    return launch(host, spec, plan, egress, options);
  } catch (error) {
    await egress?.close();
    throw error;
  }
}

/** `startSandboxed`, with the output collected in memory (bounded by the output limit). */
export async function runSandboxed(
  host: SandboxHost,
  spec: SandboxSpec,
  options: SandboxRunOptions = {},
): Promise<SandboxResult> {
  const sandboxed = await startSandboxed(host, spec, options);
  const [stdout, stderr, outcome] = await Promise.all([
    collect(sandboxed.stdout),
    collect(sandboxed.stderr),
    sandboxed.done,
  ]);
  return { outcome, stdout, stderr };
}

function launch(
  host: BwrapHost,
  spec: SandboxSpec,
  plan: SandboxPlan,
  egress: OpenEgress | undefined,
  options: SandboxRunOptions,
): SandboxProcess {
  const stdio: StdioOptions = [stdinMode(spec), "pipe", "pipe"];
  plan.fds.forEach((fd, index) => {
    if (fd.fd !== ARGS_FD + index) throw new Error(`sandbox plan fds out of order at ${fd.fd}`);
    stdio.push("pipe");
  });
  // bwrap gets an empty environment: --clearenv builds the program's, and heel's own must not leak.
  const child = spawn(host.bwrap, plan.argv, { stdio, env: {}, shell: false });
  try {
    return supervise(child, spec, plan, egress, options, {}, (run) =>
      connectPlanFds(child, plan, run),
    );
  } catch (error) {
    // bwrap is already running and would wait on its option pipe forever; it must not be left behind.
    child.kill("SIGKILL");
    throw error;
  }
}

/** Feeds bwrap its option, seccomp and file fds, and listens on its status fd. */
function connectPlanFds(child: ChildProcess, plan: SandboxPlan, run: RunState): void {
  for (const fd of plan.fds) {
    const stream = child.stdio[fd.fd];
    if (fd.kind === "write") {
      if (!(stream instanceof Writable)) throw new Error(`sandbox fd ${fd.fd} has no input pipe`);
      // bwrap exited before reading its input; reported through `done` if the program never started.
      stream.on("error", (error: Error) => run.inputError(fd.fd, error));
      stream.end(fd.data);
    } else {
      if (!(stream instanceof Readable)) throw new Error(`sandbox fd ${fd.fd} has no status pipe`);
      stream.setEncoding("utf8");
      stream.on("data", (text: string) => run.status(text));
    }
  }
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}
