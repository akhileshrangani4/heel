/**
 * Runs one program outside the sandbox, for an account its owner connected
 * with `--no-sandbox` (ADR 0011). The program runs as heel's own user: it
 * can read whatever heel can, heel's files and the vault among them, and
 * reach any host. What still holds: no shell, an environment heel builds
 * (nothing inherited from heel), a private HOME and TMPDIR, the wall-time
 * and output limits, and every credential value scrubbed from the output.
 *
 * heel's egress proxy can't add the credential here: nothing forces the
 * program through it, and some TLS stacks (Go's on macOS, so gh) ignore the
 * CA bundle heel would point them at. So the placeholder a spec carries
 * becomes the credential itself, read once as the program starts.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { secretsOf } from "./plan.ts";
import type { SandboxProcess, SandboxRunOptions } from "./run.ts";
import { RunState } from "./run-state.ts";
import { DEFAULT_LIMITS, type SandboxNetwork, type SandboxSpec, SandboxSpecError } from "./spec.ts";
import { validateLimits, validateSpec } from "./validate-spec.ts";

/** Where a program finds the tools it runs, after its own directory: Homebrew's, then the system's. */
const PATH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

/**
 * Starts `spec` as a plain child process. Throws `SandboxSpecError` for a
 * spec that names files (they live at `/heel/run`, which only the sandbox
 * has), before anything runs; everything after that is reported through
 * `done`, as for a sandboxed program.
 */
export async function startUnsandboxed(
  spec: SandboxSpec,
  options: SandboxRunOptions = {},
): Promise<SandboxProcess> {
  validateSpec(spec);
  if ((spec.files ?? []).length > 0) {
    throw new SandboxSpecError("files for the program need the sandbox");
  }
  const limits = { ...DEFAULT_LIMITS, ...spec.limits };
  validateLimits(limits);
  const credential = await injectedCredential(spec.network);
  const dir = await mkdtemp(join(tmpdir(), "heel-run-"));
  try {
    const home = join(dir, "home");
    const tmp = join(dir, "tmp");
    await mkdir(home, { mode: 0o700 });
    await mkdir(tmp, { mode: 0o700 });
    const child = spawn(spec.binary, [...spec.args], {
      cwd: spec.cwd,
      env: unsandboxedEnv(spec, credential, { home, tmp }),
      stdio: [stdinMode(spec), "pipe", "pipe"],
      shell: false,
      // Its own process group, so a limit or an abort ends whatever it started too.
      detached: true,
    });
    const secrets = [...secretsOf(spec)];
    if (credential !== null) secrets.push(credential.value);
    return supervise(child, spec, { limits, secrets }, options, () =>
      rm(dir, { recursive: true, force: true }),
    );
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** The credential a spec would have had added at the proxy, with the placeholder that stood for it. */
async function injectedCredential(
  network: SandboxNetwork | undefined,
): Promise<{ placeholder: string; value: string } | null> {
  if (network?.kind !== "egress" || network.inject === undefined) return null;
  return { placeholder: network.inject.placeholder, value: await network.inject.credential() };
}

/** Pure: the program's whole environment, with the credential where its placeholder was. */
export function unsandboxedEnv(
  spec: SandboxSpec,
  credential: { placeholder: string; value: string } | null,
  dirs: { home: string; tmp: string },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...spec.env, ...spec.secretEnv })) {
    env[name] = withCredential(value, credential);
  }
  return {
    ...env,
    HOME: dirs.home,
    TMPDIR: dirs.tmp,
    PATH: [dirname(spec.binary), ...PATH_DIRS].join(":"),
  };
}

function withCredential(
  value: string,
  credential: { placeholder: string; value: string } | null,
): string {
  if (credential === null) return value;
  return value.split(credential.placeholder).join(credential.value);
}

function stdinMode(spec: SandboxSpec): "pipe" | "ignore" {
  if (spec.stdin === "pipe") return "pipe";
  return "ignore";
}

function supervise(
  child: ChildProcess,
  spec: SandboxSpec,
  plan: { limits: typeof DEFAULT_LIMITS; secrets: string[] },
  options: SandboxRunOptions,
  cleanUp: () => Promise<void>,
): SandboxProcess {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const run = new RunState(child, plan, stdout, stderr, {
    name: spec.binary,
    kill: () => killGroup(child),
  });
  child.once("spawn", () => run.markStarted());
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
    await cleanUp();
  });
  let stdin = null;
  if (spec.stdin === "pipe") stdin = child.stdin;
  return { stdin, stdout, stderr, done, kill: () => run.stop({ kind: "aborted" }) };
}

/** Kills the program and everything it started; the program alone when it has no group yet. */
function killGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already gone.
    child.kill("SIGKILL");
  }
}
