/**
 * Shared setup for the sandbox runner suites under real bubblewrap (spec: CLI
 * runner, "Sandbox"), the sandbox-*.test.ts files. A fake CLI (fake-cli.ts)
 * runs inside the sandbox and reports what it can see and do; the tests
 * assert on that report and on the host around it.
 *
 * Locally the suites skip when this host can't run a sandbox. CI sets
 * HEEL_REQUIRE_SANDBOX, so there a skip is a failure. Importing this file
 * registers the hook that cleans up after each test.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect } from "vitest";
import {
  probeSandbox,
  type SandboxHost,
  type SandboxResult,
  type SandboxSpec,
  startSandboxed,
} from "../../src/runner/index.ts";

export const FAKE_CLI = fileURLToPath(new URL("./fake-cli.ts", import.meta.url));
export const TOKEN = "ghp_e2eFakeCredential0123456789abcdefXYZ";

export const probe = await probeSandbox();
if (!probe.ok && process.env["HEEL_REQUIRE_SANDBOX"] === "1") {
  throw new Error(`HEEL_REQUIRE_SANDBOX is set but the sandbox is unavailable: ${probe.message}`);
}
/**
 * These suites check bwrap's own guarantees (mounts, /proc, prlimit, its
 * network namespace), so they run only under bwrap. seatbelt.test.ts covers
 * the macOS sandbox.
 */
function foundHost(): SandboxHost | undefined {
  if (probe.ok && probe.host.kind === "bwrap") return probe.host;
  return undefined;
}
export const host = foundHost();

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A work root with a `repo` checkout inside it, where the program starts. */
export function workRoot(): { root: string; cwd: string } {
  const root = tempDir("heel-e2e-work-");
  const cwd = join(root, "repo");
  mkdirSync(cwd);
  return { root, cwd };
}

export function requireHost(): SandboxHost {
  if (host === undefined) throw new Error("no sandbox host");
  return host;
}

/** The fake CLI as a sandbox spec: heel's Node runs it, mounted read-only from outside the work root. */
export function fakeCli(args: readonly string[], extra: Partial<SandboxSpec> = {}): SandboxSpec {
  const { root, cwd } = workRoot();
  return {
    binary: requireHost().node,
    args: [FAKE_CLI, ...args],
    workRoot: root,
    cwd,
    secretEnv: { GH_TOKEN: TOKEN },
    readOnlyPaths: [FAKE_CLI],
    ...extra,
  };
}

export function report(result: SandboxResult): Record<string, unknown> {
  expect(result.outcome, result.stderr.toString("utf8")).toEqual({ kind: "exited", code: 0 });
  const parsed: unknown = JSON.parse(result.stdout.toString("utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("fake CLI printed no report");
  return parsed as Record<string, unknown>;
}

/** Host processes whose command line contains `marker`, with their argv. */
function hostProcessesWith(marker: string): { pid: number; cmdline: string[] }[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      let text: string;
      try {
        text = readFileSync(`/proc/${pid}/cmdline`, "utf8");
      } catch {
        return []; // The process exited while we scanned.
      }
      const cmdline = text.split("\0").filter(Boolean);
      if (!cmdline.includes(marker)) return [];
      return [{ pid: Number(pid), cmdline }];
    });
}

/** Starts the fake CLI sleeping with a unique marker and waits until its host process is visible. */
export async function startSleeper(): Promise<{ pid: number; kill: () => Promise<void> }> {
  const marker = `heel-e2e-marker-${process.pid}-${Date.now()}`;
  const sandboxed = await startSandboxed(requireHost(), fakeCli(["sleep", "30000", marker]));
  sandboxed.stdout.resume();
  sandboxed.stderr.resume();
  const kill = async (): Promise<void> => {
    sandboxed.kill();
    await sandboxed.done;
  };
  cleanups.push(kill);
  for (let attempt = 0; attempt < 100; attempt++) {
    const program = hostProcessesWith(marker).find(
      ({ cmdline }) => cmdline[0] === requireHost().node && cmdline.includes(FAKE_CLI),
    );
    if (program !== undefined) return { pid: program.pid, kill };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("the sandboxed program never appeared");
}
