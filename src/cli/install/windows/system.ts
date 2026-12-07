import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Failure } from "../../../util/result.ts";

export interface RunResult {
  code: number;
  output: string;
}

/**
 * Everything `heel install` does to a Windows machine goes through this, so
 * the plan and its steps can be tested with a fake and no Administrator.
 */
export interface WindowsSystem {
  arch: string;
  /** Runs a program by absolute path, never through a shell, with `env` only. Code 127: not there. */
  run(
    command: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
  ): Promise<RunResult>;
  exists(path: string): boolean;
  readText(path: string): string | null;
  writeText(path: string, text: string): { ok: true } | Failure<"write_failed">;
  fetchText(url: string): Promise<string | null>;
  download(url: string, dest: string): Promise<boolean>;
  sha256(path: string): string | null;
  /** A new folder with a random name inside `parent`. */
  tempDir(parent: string): string | null;
  removeTree(path: string): { ok: true } | Failure<"remove_failed">;
  makeDir(path: string): { ok: true } | Failure<"mkdir_failed">;
  copyFile(from: string, to: string): { ok: true } | Failure<"copy_failed">;
  /** `from` renamed to `to`; `to` must not be there. */
  rename(from: string, to: string): { ok: true } | Failure<"rename_failed">;
  /**
   * Copies `from` into `to`, `last` after everything else. Refuses, copying
   * nothing, when `from` holds a link or junction: heel's account would
   * follow it to files the person's agents can change.
   */
  copyTree(
    from: string,
    to: string,
    last: string,
  ): { ok: true } | Failure<"copy_failed" | "link_in_copy">;
  sleep(ms: number): Promise<void>;
}

function exitCode(error: (Error & { code?: unknown }) | null): number {
  if (error === null) return 0;
  if (error.code === "ENOENT") return 127;
  if (typeof error.code === "number") return error.code;
  return 1;
}

/** Every link or junction under `dir`, never followed. */
function linksIn(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isSymbolicLink()) found.push(join(entry.parentPath, entry.name));
  }
  return found;
}

/** Each method is a boundary: a thrown error becomes a value (docs/adr/0003). */
export function realWindowsSystem(): WindowsSystem {
  return {
    arch: process.arch,
    run: (command, args, env) =>
      new Promise<RunResult>((resolve) => {
        execFile(
          command,
          args,
          { env: { ...env }, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
          (error, stdout, stderr) =>
            resolve({ code: exitCode(error), output: `${stdout}${stderr}` }),
        );
      }),
    exists: (path) => existsSync(path),
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    writeText: (path, text) => {
      try {
        writeFileSync(path, text);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "write_failed",
          message: `Couldn't write ${path}: ${String(error)}`,
        };
      }
    },
    fetchText: async (url) => {
      try {
        const response = await fetch(url);
        if (!response.ok) return null;
        return await response.text();
      } catch {
        return null;
      }
    },
    download: async (url, dest) => {
      try {
        const response = await fetch(url);
        if (!response.ok) return false;
        writeFileSync(dest, Buffer.from(await response.arrayBuffer()));
        return true;
      } catch {
        return false;
      }
    },
    sha256: (path) => {
      try {
        return createHash("sha256").update(readFileSync(path)).digest("hex");
      } catch {
        return null;
      }
    },
    tempDir: (parent) => {
      try {
        return mkdtempSync(join(parent, "heel-install-"));
      } catch {
        return null;
      }
    },
    removeTree: (path) => {
      try {
        rmSync(path, { recursive: true, force: true });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "remove_failed",
          message: `Couldn't delete ${path}: ${String(error)}`,
        };
      }
    },
    makeDir: (path) => {
      try {
        mkdirSync(path, { recursive: true });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "mkdir_failed",
          message: `Couldn't make ${path}: ${String(error)}`,
        };
      }
    },
    copyFile: (from, to) => {
      try {
        copyFileSync(from, to);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "copy_failed",
          message: `Couldn't copy ${from} to ${to}: ${String(error)}`,
        };
      }
    },
    rename: (from, to) => {
      try {
        renameSync(from, to);
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "rename_failed",
          message: `Couldn't rename ${from} to ${to}: ${String(error)}`,
        };
      }
    },
    copyTree: (from, to, last) => {
      try {
        const links = linksIn(from);
        if (links.length > 0) {
          return {
            ok: false,
            code: "link_in_copy",
            message: `heel install doesn't move links or junctions, since heel's account would follow them to files your agents can change: ${links.join(", ")}. Replace each with what it points to, or delete it, then run this again.`,
          };
        }
        cpSync(from, to, {
          recursive: true,
          force: true,
          filter: (source) => source !== join(from, last),
        });
        if (existsSync(join(from, last)) && !lstatSync(join(from, last)).isDirectory()) {
          cpSync(join(from, last), join(to, last), { force: true });
        }
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          code: "copy_failed",
          message: `Couldn't copy ${from} to ${to}: ${String(error)}`,
        };
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
