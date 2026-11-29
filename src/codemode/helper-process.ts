/**
 * The code-mode helper process (`heel codemode-host`, see hosted.ts) as heel
 * starts and ends it: what it may read of heel's install, the process with
 * its pipes wired, and the error a script gets when it stops.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { hoistedDependencies } from "./install.ts";
import { lineReader, MAX_LINE } from "./protocol.ts";

export interface HelperExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  /** The last few KB of the helper's stderr, or a spawn error. */
  detail: string;
}

/** How much of the helper's stderr heel keeps for the log. */
const STDERR_TAIL = 4096;
/** What the helper may read of heel's install: the parts it runs, as the bubblewrap worker mounts. */
const INSTALL_PARTS = ["bin", "src", "dist", "node_modules", "package.json"] as const;
/** How long a closing heel waits for the helper to exit before killing it. */
const CLOSE_GRACE_MS = 2000;
/** The most of a helper's startup error a script's error carries. */
const MAX_REASON = 300;

/**
 * Pure: why a helper that never got going stopped, from its stderr, for the
 * error every script on it gets. Node's own startup errors are one line, or
 * a heading ending in a colon and then the line that says what failed
 * ("OpenSSL configuration error:", then the file it couldn't open). Cut to
 * `MAX_REASON` characters; null when there's nothing to say.
 */
export function startupReason(stderr: string): string | null {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [first, second] = lines;
  if (first === undefined) return null;
  const reason = headingAndLine(first, second);
  if (reason.length > MAX_REASON) return `${reason.slice(0, MAX_REASON - 1)}…`;
  return reason;
}

/** A heading ending in a colon reads with the line after it. */
function headingAndLine(first: string, second: string | undefined): string {
  if (first.endsWith(":") && second !== undefined) return `${first} ${second}`;
  return first;
}

const HELPER_STOPPED = "the code-mode helper stopped; heel's log says why (heel logs)";

/**
 * Pure: the error a script gets when its helper stopped. A helper that
 * stopped before it wrote heel anything didn't get going: its stderr is the
 * error Node or heel's code hit on the way up, and it can't hold a
 * credential, since the helper runs with an empty environment and never
 * gets one. So the reason goes with the error. Once the helper has answered,
 * its stderr could hold what scripts were doing, so that stays in heel's log.
 */
export function helperStoppedError(answered: boolean, detail: string): string {
  if (answered) return HELPER_STOPPED;
  const reason = startupReason(detail);
  if (reason === null) return HELPER_STOPPED;
  return `the code-mode helper couldn't start: ${reason} (more in heel's log: heel logs)`;
}

/** What the helper may read: the parts of heel's install it runs, and hoisted dependencies. */
export function helperReads(install: string): string[] {
  const reads = [
    ...INSTALL_PARTS.map((part) => join(install, part)).filter((p) => existsSync(p)),
    hoistedDependencies(install),
  ].filter((p) => p !== null);
  if ([install, ...reads].some((p) => p.includes("*"))) {
    throw new Error(`code mode can't run from a path with "*" in it: ${install}`);
  }
  return reads;
}

/**
 * Starts the helper with an empty environment and wires its pipes: each line
 * it writes goes to `receive`, and `exited` hears once that it is gone, with
 * the end of its stderr and whether it ever answered.
 */
export function spawnHelper(
  command: { file: string; args: string[] },
  cwd: string,
  receive: (raw: unknown, broken: () => void) => void,
  exited: (exit: HelperExit, answered: boolean) => void,
): ChildProcess {
  const child = spawn(command.file, command.args, {
    cwd,
    env: {},
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  // Whether the helper has sent heel anything: until then, it hasn't started.
  let answered = false;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (text: string) => {
    stderr = (stderr + text).slice(-STDERR_TAIL);
  });
  child.stdin?.on("error", () => {});
  // A line heel can't read, or one past the protocol's longest, means the helper is broken
  // (or broken into): it goes, and every script on it fails.
  const broken = () => child.kill("SIGKILL");
  const read = lineReader((raw) => receive(raw, broken), {
    maxLine: MAX_LINE + 1024,
    onOverflow: broken,
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    answered = true;
    read(chunk);
  });
  const onExit = (code: number | null, signal: NodeJS.Signals | null, error?: Error) =>
    exited({ code, signal, detail: error?.message ?? stderr.trim() }, answered);
  // `close`, not `exit`: by then heel has read all the helper wrote, stdout and stderr.
  child.on("close", (code, signal) => onExit(code, signal));
  child.on("error", (error) => onExit(null, null, error));
  return child;
}

/** Ends the helper: it exits when its stdin ends, and is killed if it hasn't after a grace period. */
export async function endHelper(child: ChildProcess): Promise<void> {
  // The helper exits when its stdin ends.
  child.stdin?.end();
  await new Promise<void>((done) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done();
    }, CLOSE_GRACE_MS);
    child.once("exit", () => {
      clearTimeout(timer);
      done();
    });
  });
}
