/**
 * Runs one program under bubblewrap. This is
 * the effectful shell around `planSandbox`: it starts the egress proxy when
 * the spec asks for one, spawns bwrap without a shell, feeds it its options
 * over a pipe, scrubs credentials from the output, enforces the wall-time and
 * output limits, and tears everything down when the program ends.
 *
 * The caller (`heel run`, the code-mode worker) decides whether the
 * program may run at all; this module only makes sure that, when it runs, it
 * runs contained.
 */
import { type ChildProcess, type StdioOptions, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { createSandboxCa, type SandboxCa, trustBundle } from "./ca.ts";
import { EgressConfigError, type EgressDecision, parseEgressAllow } from "./egress.ts";
import { type EgressProxy, startEgressProxy } from "./egress-proxy.ts";
import { ARGS_FD, planSandbox, type SandboxPlan } from "./plan.ts";
import { RunState, type SandboxOutcome } from "./run-state.ts";
import { buildSeccompFilter } from "./seccomp.ts";
import type { SandboxHost, SandboxNetwork, SandboxSpec } from "./spec.ts";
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

export interface SandboxResult {
  readonly outcome: SandboxOutcome;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
}

/**
 * Starts `spec` under bubblewrap. Throws `SandboxSpecError` for a spec that
 * would weaken the sandbox and `EgressConfigError` for a bad allowlist,
 * before anything runs; everything after that is reported through `done`.
 */
export async function startSandboxed(
  host: SandboxHost,
  spec: SandboxSpec,
  options: SandboxRunOptions = {},
): Promise<SandboxProcess> {
  const egress = await egressFor(spec, options);
  let plan: SandboxPlan;
  try {
    plan = planSandbox(
      host,
      spec,
      buildSeccompFilter(host.arch),
      egress?.proxy.socketPath,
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

/** The egress proxy a sandbox on the egress network needs; none for any other network. */
async function egressFor(
  spec: SandboxSpec,
  options: SandboxRunOptions,
): Promise<OpenEgress | undefined> {
  if (spec.network?.kind !== "egress") return undefined;
  return openEgress(spec.network, options);
}

interface OpenEgress {
  readonly proxy: EgressProxy;
  /** The CA bundle the sandbox trusts, when it has credential hosts. */
  readonly trust?: string;
  close(): Promise<void>;
}

/**
 * The proxy listens in a fresh 0700 directory, so only heel's own uid (and
 * the sandbox it maps) can connect. With credential hosts it gets a CA of
 * its own, whose key never leaves this process.
 */
async function openEgress(
  network: Extract<SandboxNetwork, { kind: "egress" }>,
  options: SandboxRunOptions,
): Promise<OpenEgress> {
  const inject = network.inject;
  const ca = await caFor(inject);
  const dir = await mkdtemp(join(tmpdir(), "heel-egress-"));
  try {
    const proxy = await startEgressProxy({
      socketPath: join(dir, "egress.sock"),
      allow: network.allow,
      ...(options.onEgress !== undefined && { onDecision: options.onEgress }),
      ...(options.onEgressError !== undefined && { onError: options.onEgressError }),
      ...injection(inject, ca, options),
    });
    return {
      proxy,
      ...(ca !== undefined && { trust: trustBundle(ca.certificate) }),
      async close() {
        await proxy.close();
        await rm(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

type EgressInject = Extract<SandboxNetwork, { kind: "egress" }>["inject"];

/** A CA of the sandbox's own, for a network with credential hosts. */
async function caFor(inject: EgressInject): Promise<SandboxCa | undefined> {
  if (inject === undefined) return undefined;
  const hosts = parseEgressAllow(inject.hosts);
  if (!hosts.ok) throw new EgressConfigError(hosts.message);
  return createSandboxCa(hosts.targets.map((target) => target.host));
}

/** With credential hosts, the proxy opens their TLS with the sandbox's CA and adds the credential. */
function injection(inject: EgressInject, ca: SandboxCa | undefined, options: SandboxRunOptions) {
  if (inject === undefined || ca === undefined) return {};
  return {
    inject: {
      hosts: inject.hosts,
      intercept: {
        ca,
        auth: inject.auth,
        placeholder: inject.placeholder,
        credential: inject.credential,
        ...(options.upstreamCa !== undefined && { upstreamCa: options.upstreamCa }),
        ...(options.onCredentialRequest !== undefined && {
          onRequest: options.onCredentialRequest,
        }),
      },
    },
  };
}

function stdinMode(spec: SandboxSpec): "pipe" | "ignore" {
  if (spec.stdin === "pipe") return "pipe";
  return "ignore";
}

function pipedStdin(spec: SandboxSpec, child: ChildProcess): Writable | null {
  if (spec.stdin === "pipe") return child.stdin;
  return null;
}

function launch(
  host: SandboxHost,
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
    return supervise(child, spec, plan, egress, options);
  } catch (error) {
    // bwrap is already running and would wait on its option pipe forever; it must not be left behind.
    child.kill("SIGKILL");
    throw error;
  }
}

function supervise(
  child: ChildProcess,
  spec: SandboxSpec,
  plan: SandboxPlan,
  egress: OpenEgress | undefined,
  options: SandboxRunOptions,
): SandboxProcess {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const run = new RunState(child, plan, stdout, stderr);
  connectPlanFds(child, plan, run);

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
