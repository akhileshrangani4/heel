/** A program run by absolute path, with no shell. */
export interface RunAction {
  kind: "run";
  command: string;
  args: readonly string[];
  cwd?: string;
  /** When the output says this, nothing changed, and the step says `say` instead. */
  unchanged?: { when: string; say: string };
  /** Tries again this many times, a second apart, before it counts as failed. */
  retries?: number;
  /** Shows its output in the terminal as it runs, for a program that asks the owner to do something. */
  interactive?: boolean;
}

export type Action =
  | RunAction
  | { kind: "write"; path: string; text: string; mode: number }
  /** Node from nodejs.org's latest-v26.x, checked against SHASUMS256.txt, unpacked into `prefix`. */
  | { kind: "node"; os: string; arch: string; prefix: string; tar: string; mkdir: string }
  /** cloudflared from Cloudflare's latest GitHub release, checked against its SHA-256, copied to `dest`. */
  | {
      kind: "cloudflared";
      os: "macos" | "linux";
      arch: string;
      dest: string;
      tar: string;
      cp: string;
      chmod: string;
    }
  /** Each file that mentions `from` has it replaced with `to`; files that don't are left alone. */
  | { kind: "rewrite"; files: readonly string[]; from: string; to: string }
  /**
   * Fails, naming each one, when `find` lists a symlink in `dir`, a copy of
   * `from`: heel's user would follow it to a file your agents can change.
   * Links inside the `sandboxed` folder are left alone: only a sandbox reads
   * it, and a sandbox checks real paths.
   */
  | { kind: "no-links"; dir: string; from: string; sandboxed: string; find: string };

export interface Step {
  /** Stable, for tests and for telling steps apart. */
  id: string;
  /** What the step did, as the report says it. */
  title: string;
  /** Said before the step runs, when the owner has something to do during it. */
  intro?: string;
  /**
   * Part of moving heel to another version (installing it, making it root's,
   * restarting it): a heel that was already installed says that in one closing
   * line instead (rerunScreen).
   */
  routine?: boolean;
  actions: readonly Action[];
}

/** Waits for heel to answer, as its own user, before anything old is deleted. */
export interface VerifyAction {
  check: RunAction;
  tries: number;
}

/** Deleting the owner's old ~/.heel, asked first unless --yes. */
export interface Cleanup {
  path: string;
  rm: string;
}

export function run(command: string, args: readonly string[]): RunAction {
  return { kind: "run", command, args };
}
