import type { Failure } from "../../util/result.ts";

/**
 * Everything `sudo heel install` does to the machine goes through this, so
 * the plan and its steps can be tested with a fake and no root. Only the
 * `heel` binary passes the real one (real-system.ts); without it, heel
 * install refuses before touching anything.
 */

export interface RunResult {
  code: number;
  /** stdout and stderr together. */
  output: string;
}

/** What `lstat` says about a path; a symlink is never followed. */
export interface FileStat {
  uid: number;
  gid: number;
  /** The permission bits only (`0o700`). */
  mode: number;
  directory: boolean;
  symlink: boolean;
}

export interface InstallSystem {
  /** `process.platform` and `process.arch`. */
  platform: string;
  arch: string;
  /** Who heel install runs as: it needs root (0). */
  uid: number;
  /** The node running heel and heel's own script, for the exact `sudo` line to run. */
  execPath: string;
  entry: string;
  /** Runs a program by absolute path, never through a shell. Code 127: not there. */
  run(command: string, args: readonly string[], options?: { cwd?: string }): Promise<RunResult>;
  stat(path: string): FileStat | null;
  readText(path: string): string | null;
  writeText(path: string, text: string, mode: number): { ok: true } | Failure<"write_failed">;
  fetchText(url: string): Promise<string | null>;
  /** Saves `url` to `dest`; false when it couldn't. */
  download(url: string, dest: string): Promise<boolean>;
  /** A file's SHA-256 in hex, or null when it can't be read. */
  sha256(path: string): string | null;
  /** A new folder only root can open, for the Node download. */
  tempDir(): string | null;
  sleep(ms: number): Promise<void>;
  /** Asks a yes or no question in a terminal; absent without one. */
  confirm?: (question: string) => Promise<boolean>;
}
