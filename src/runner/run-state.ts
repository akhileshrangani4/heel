/**
 * One bwrap process as run.ts supervises it: its scrubbed output, the output
 * limit, and the outcome it ends with, told apart from bwrap's own errors.
 */
import type { ChildProcess } from "node:child_process";
import { constants } from "node:os";
import type { PassThrough, Readable } from "node:stream";
import type { SandboxPlan } from "./plan.ts";
import { createScrubber, type Scrubber, scrubAll } from "./scrub.ts";

export type SandboxOutcome =
  /** The program ran and exited. A program killed by a signal shows as `128 + n`, as in a shell. */
  | { readonly kind: "exited"; readonly code: number }
  /** heel killed the program for passing a limit. */
  | { readonly kind: "limit"; readonly limit: "time" | "output" }
  | { readonly kind: "aborted" }
  /** The sandbox never started; the program didn't run. `detail` is bwrap's own error. */
  | { readonly kind: "sandbox_error"; readonly detail: string };

/** bwrap reports `{"child-pid": N}` on its status fd once the sandbox is set up and the program started. */
export function statusShowsStarted(status: string): boolean {
  return /"child-pid"\s*:\s*\d+/.test(status);
}

/** The first line of bwrap's own error output, for the operator. */
export function sandboxErrorDetail(stderr: string, code: number): string {
  const line = stderr
    .split("\n")
    .map((text) => text.trim())
    .find((text) => text !== "");
  return line ?? `bwrap exited with status ${code} before the program started`;
}

/**
 * What started the program: bwrap by default. A program heel runs outside the
 * sandbox (unsandboxed.ts) names itself, has started once it spawned, and
 * is killed with its whole process group.
 */
export interface Launcher {
  readonly name: string;
  readonly kill?: () => void;
}

/** Output, limits and the outcome of one bwrap process, or of a program run outside the sandbox. */
export class RunState {
  readonly finished: Promise<SandboxOutcome>;
  private statusText = "";
  private spawned = false;
  private outputBytes = 0;
  private stopped: SandboxOutcome | undefined;
  private inputFailure: string | undefined;
  /** stderr held back until the status fd says the program started; before that it is bwrap's own. */
  private earlyStderr: Buffer[] = [];
  private readonly stdoutScrubber: Scrubber;
  private readonly stderrScrubber: Scrubber;
  private readonly child: ChildProcess;
  private readonly plan: Pick<SandboxPlan, "limits" | "secrets">;
  private readonly launcher: Launcher;
  private readonly stdout: PassThrough;
  private readonly stderr: PassThrough;

  constructor(
    child: ChildProcess,
    plan: Pick<SandboxPlan, "limits" | "secrets">,
    stdout: PassThrough,
    stderr: PassThrough,
    launcher: Launcher = { name: "bwrap" },
  ) {
    this.child = child;
    this.plan = plan;
    this.launcher = launcher;
    this.stdout = stdout;
    this.stderr = stderr;
    this.stdoutScrubber = createScrubber(plan.secrets);
    this.stderrScrubber = createScrubber(plan.secrets);
    child.stdout?.on("data", (chunk: Buffer) => this.output(chunk, "stdout"));
    child.stderr?.on("data", (chunk: Buffer) => this.output(chunk, "stderr"));
    this.finished = new Promise((resolve) => {
      let spawnError: Error | undefined;
      child.on("error", (error) => {
        spawnError = error;
      });
      // `close` fires once the process has exited and every pipe has drained.
      child.on("close", (code, signal) =>
        resolve(this.outcome(exitCode(code, signal), spawnError)),
      );
    });
  }

  status(text: string): void {
    this.statusText += text;
  }

  /** The program itself is running: there is no bwrap to report it on a status fd. */
  markStarted(): void {
    this.spawned = true;
  }

  inputError(fd: number, error: Error): void {
    this.inputFailure ??= `bwrap stopped reading fd ${fd}: ${error.message}`;
  }

  stop(outcome: SandboxOutcome): void {
    if (this.stopped !== undefined) return;
    this.stopped = outcome;
    if (this.launcher.kill !== undefined) {
      this.launcher.kill();
      return;
    }
    // Killing bwrap kills the sandbox: its init has --die-with-parent, and the pid namespace dies with init.
    this.child.kill("SIGKILL");
  }

  private get started(): boolean {
    return this.spawned || statusShowsStarted(this.statusText);
  }

  private output(chunk: Buffer, stream: "stdout" | "stderr"): void {
    this.outputBytes += chunk.length;
    if (this.outputBytes > this.plan.limits.maxOutputBytes) {
      this.stop({ kind: "limit", limit: "output" });
      return;
    }
    if (stream === "stdout") {
      this.forward(this.child.stdout, this.stdout, this.stdoutScrubber.push(chunk));
    } else if (this.started) {
      this.flushEarlyStderr();
      this.forward(this.child.stderr, this.stderr, this.stderrScrubber.push(chunk));
    } else {
      this.earlyStderr.push(chunk);
    }
  }

  /** Backpressure: a consumer that stops reading stalls the program rather than growing heel's memory. */
  private forward(source: Readable | null, sink: PassThrough, data: Buffer): void {
    if (sink.write(data) || source === null) return;
    source.pause();
    sink.once("drain", () => source.resume());
  }

  private flushEarlyStderr(): void {
    for (const held of this.earlyStderr) this.stderr.write(this.stderrScrubber.push(held));
    this.earlyStderr = [];
  }

  private outcome(code: number, spawnError: Error | undefined): SandboxOutcome {
    const started = this.started;
    if (started) this.flushEarlyStderr();
    this.stdout.end(this.stdoutScrubber.end());
    this.stderr.end(this.stderrScrubber.end());
    if (this.stopped !== undefined) return this.stopped;
    if (spawnError !== undefined)
      return {
        kind: "sandbox_error",
        detail: `can't start ${this.launcher.name}: ${spawnError.message}`,
      };
    if (!started) {
      const early = Buffer.concat(this.earlyStderr).toString("utf8");
      const detail = failureDetail(early, this.inputFailure);
      // bwrap's errors can quote its options, and the credential --setenv values are among them.
      const scrubbed = scrubAll(Buffer.from(detail, "utf8"), this.plan.secrets).toString("utf8");
      return { kind: "sandbox_error", detail: sandboxErrorDetail(scrubbed, code) };
    }
    return { kind: "exited", code };
  }
}

/** A process's status as a shell reports it: its exit code, or `128 + n` for signal `n`. */
export function exitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  if (signal === null) return 128;
  return 128 + (constants.signals[signal] ?? 0);
}

/** What bwrap said before it started; what failed feeding it its input when it said nothing. */
function failureDetail(early: string, inputFailure: string | undefined): string {
  if (early.trim() === "" && inputFailure !== undefined) return inputFailure;
  return early;
}
