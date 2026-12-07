import type { Failure } from "../../util/result.ts";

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

/**
 * Everything `sudo heel install` does to the machine goes through this, so
 * the plan and its steps can be tested with a fake and no root.
 */
export interface InstallSystem {
  /** `process.platform` and `process.arch`. */
  platform: string;
  arch: string;
  /** Who heel install runs as: it needs root (0). */
  uid: number;
  /** The node running heel and heel's own script, for the exact `sudo` line to run. */
  execPath: string;
  entry: string;
  /** heel's package folder at its real path: the install's own when run through the launcher. */
  packageDir: string;
  /** Runs a program by absolute path, never through a shell. Code 127: not there. */
  run(
    command: string,
    args: readonly string[],
    options?: { cwd?: string; interactive?: boolean },
  ): Promise<RunResult>;
  stat(path: string): FileStat | null;
  readText(path: string): string | null;
  writeText(path: string, text: string, mode: number): { ok: true } | Failure<"write_failed">;
  fetchText(url: string): Promise<string | null>;
  /** Saves `url` to `dest`; false when it couldn't. */
  download(url: string, dest: string): Promise<boolean>;
  /** A file's SHA-256 in hex, or null when it can't be read. */
  sha256(path: string): string | null;
  /** A new folder only root can open, in a folder only root can rename, for the Node download. */
  tempDir(): string | null;
  sleep(ms: number): Promise<void>;
}
