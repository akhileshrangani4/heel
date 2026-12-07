import { execFileSync, spawn } from "node:child_process";
import { closeSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { constants } from "node:os";
import type { FileStat } from "../install/system.ts";
import { ownPackageDir } from "../package-dir.ts";
import type { Host } from "./host.ts";
import { realWindowsHost } from "./real-windows-host.ts";
import { keptEnv } from "./sudo.ts";

function statOf(path: string): FileStat | null {
  try {
    const stat = lstatSync(path);
    return {
      uid: stat.uid,
      gid: stat.gid,
      mode: stat.mode & 0o777,
      directory: stat.isDirectory(),
      symlink: stat.isSymbolicLink(),
    };
  } catch {
    return null;
  }
}

function textOf(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function realOf(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/**
 * Whether /dev/tty opens: a controlling terminal, where sudo asks for a
 * password. Windows has no /dev/tty: there, whether stdin is a console.
 */
function hasTerminal(): boolean {
  if (process.platform === "win32") return process.stdin.isTTY === true;
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}

/** The environment sudo itself starts with: system folders on PATH and the terminal's settings. */
function sudoEnv(given: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
  for (const pair of keptEnv(given)) {
    const at = pair.indexOf("=");
    env[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return env;
}

/** A shell's exit code: 128 and the signal's number for a process a signal ended. */
function exitCode(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  if (signal !== null) return 128 + constants.signals[signal];
  return 1;
}

/** `CliIo.host` for the heel binary. Each method is a boundary: a thrown error becomes a value (ADR 0003). */
/** The SID `whoami` reports for this process's account, on Windows. */
function windowsSid(): string | null {
  try {
    const out = execFileSync("C:\\Windows\\System32\\whoami.exe", ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
      windowsHide: true,
    });
    return /"(S-1-[\d-]+)"/.exec(out)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function realHost(given: Readonly<Record<string, string | undefined>>): Host {
  return {
    platform: process.platform,
    uid: process.getuid?.() ?? -1,
    windowsSid,
    ...(process.platform === "win32" && { windows: realWindowsHost() }),
    packageDir: ownPackageDir(),
    stat: statOf,
    realpath: realOf,
    readText: textOf,
    terminal: hasTerminal,
    run: (command, args, options) =>
      new Promise((resolve) => {
        let stdout = "";
        let stdoutMode: "inherit" | "pipe" = "inherit";
        if (options.capture) stdoutMode = "pipe";
        const child = spawn(command, [...args], {
          cwd: "/",
          env: sudoEnv(given),
          stdio: ["inherit", stdoutMode, "inherit"],
        });
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => {
          stdout += chunk;
        });
        // Ctrl-C reaches heel's user's process too; this one waits for it to finish.
        const wait = () => {};
        process.on("SIGINT", wait);
        child.on("error", (error: NodeJS.ErrnoException) => {
          process.off("SIGINT", wait);
          let code = 1;
          if (error.code === "ENOENT") code = 127;
          resolve({ code, stdout });
        });
        child.on("close", (code, signal) => {
          process.off("SIGINT", wait);
          resolve({ code: exitCode(code, signal), stdout });
        });
      }),
  };
}
