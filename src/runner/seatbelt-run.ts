/**
 * Runs one program under Seatbelt on macOS: the effectful shell around
 * `planSeatbelt`. It makes the run's private directory, starts the egress
 * proxy on a loopback port when the spec asks for one, writes the profile and
 * the run's files, and spawns `sandbox-exec` without a shell in a process
 * group of its own. Killing the run, or the program ending, kills that whole
 * group, since there is no PID namespace to take stragglers with it.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { egressFor, egressPort, type OpenEgress } from "./open-egress.ts";
import { nodeLibraries, opensslConfig, realPath } from "./seatbelt-libraries.ts";
import { planSeatbelt, type SeatbeltDirs, seatbeltDirs } from "./seatbelt-plan.ts";
import type { SandboxSpec, SeatbeltHost } from "./spec.ts";
import { type SandboxProcess, type SandboxRunOptions, stdinMode, supervise } from "./supervise.ts";
import { isUnder } from "./validate-spec.ts";

/** Where Homebrew keeps its tools and the libraries they link against. Read-only. */
const LIBRARY_ROOTS = [
  "/opt/homebrew/bin",
  "/opt/homebrew/opt",
  "/opt/homebrew/Cellar",
  "/opt/homebrew/lib",
  "/usr/local/opt",
  "/usr/local/Cellar",
  "/usr/local/lib",
];

export async function startSeatbelt(
  host: SeatbeltHost,
  spec: SandboxSpec,
  options: SandboxRunOptions,
): Promise<SandboxProcess> {
  // mkdtemp makes it 0700: no other user can read the run's files or write its HOME.
  const dirs = seatbeltDirs(await realpath(await mkdtemp(join(tmpdir(), "heel-sandbox-"))));
  let egress: OpenEgress | undefined;
  const cleanUp = async (): Promise<void> => {
    await egress?.close();
    await rm(dirs.root, { recursive: true, force: true });
  };
  try {
    egress = await egressFor(spec, options, "loopback");
    const port = egressPort(egress);
    const plan = planSeatbelt(host, spec, {
      dirs,
      ...(port !== undefined && { proxyPort: port }),
      ...(egress?.trust !== undefined && { trust: egress.trust }),
      realPath,
      ...libraries(spec.binary),
    });
    await makeDirs(dirs);
    await writeFile(plan.profilePath, plan.profile, { mode: 0o600 });
    for (const file of plan.files) await writeFile(file.path, file.data, { mode: 0o600 });

    const child = spawn(host.sandboxExec, plan.argv, {
      stdio: [stdinMode(spec), "pipe", "pipe"],
      // The program's whole environment; heel's own must not leak.
      env: plan.env,
      cwd: spec.cwd,
      shell: false,
      // A process group of its own, so everything the program starts can be killed with it.
      detached: true,
    });
    // Once the group is swept after the program exits, its id may belong to someone else: never kill it again.
    let swept = false;
    const killGroup = (): void => {
      if (!swept) killProcessGroup(child.pid);
    };
    // Anything left behind when the program exits would hold its output open; it ends with it.
    child.on("exit", () => {
      killGroup();
      swept = true;
    });
    return supervise(child, spec, plan, { close: cleanUp }, options, {
      startedAtOnce: true,
      kill: killGroup,
    });
  } catch (error) {
    await cleanUp();
    throw error;
  }
}

/** The developer tools `xcode-select` points at, which Apple's `/usr/bin/git` shim runs from. */
function developerDir(): string[] {
  const link = "/private/var/db/xcode_select_link";
  if (!existsSync(link)) return [];
  return [realPath(link)];
}

async function makeDirs(dirs: SeatbeltDirs): Promise<void> {
  for (const dir of [dirs.home, dirs.tmp, dirs.run]) await mkdir(dir, { mode: 0o700 });
}

function killProcessGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // ESRCH: the group has already ended, which is what killing it is for.
  }
}

/**
 * What the binary loads beyond the system: Homebrew's libraries and, for a
 * Node, its own prefix and OpenSSL config. A prefix that is the user's home
 * (a binary in `~/bin`) or above it is never granted.
 */
function libraries(binary: string): { libraryTrees: string[]; libraryFiles: string[] } {
  const real = realPath(binary);
  const roots = [...LIBRARY_ROOTS, ...developerDir()].filter((path) => existsSync(path));
  if (basename(real) !== "node") return { libraryTrees: roots, libraryFiles: [] };
  const home = realPath(homedir());
  const prefix = nodeLibraries(real).filter((path) => !isUnder(home, realPath(path)));
  const trees = [...new Set([...roots, ...prefix])];
  const config = opensslConfig(real);
  const files: string[] = [];
  if (config !== null) files.push(config);
  return { libraryTrees: trees, libraryFiles: files };
}
