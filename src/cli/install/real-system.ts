import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { FileStat, InstallSystem, RunResult } from "./system.ts";

/**
 * The real machine, for `sudo heel install`. Only bin/heel.js makes one, so
 * no test can reach it. Each method is a boundary: a thrown error becomes
 * a value (docs/adr/0003).
 */

function exitCode(error: (Error & { code?: unknown }) | null): number {
  if (error === null) return 0;
  if (error.code === "ENOENT") return 127;
  if (typeof error.code === "number") return error.code;
  return 1;
}

function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return rl
    .question(`  ? ${question} [y/N] `)
    .then((answer) => ["y", "yes"].includes(answer.trim().toLowerCase()))
    .finally(() => rl.close());
}

export function realInstallSystem(): InstallSystem {
  // Programs run as root get system folders and heel's own Node on PATH, and root's own
  // HOME: sudo can keep the caller's, whose dotfiles (an .npmrc, say) an agent could write.
  let home = "/root";
  if (process.platform === "darwin") home = "/var/root";
  const childEnv = { PATH: "/opt/heel/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, LANG: "C" };
  const system: InstallSystem = {
    platform: process.platform,
    arch: process.arch,
    uid: process.getuid?.() ?? -1,
    execPath: process.execPath,
    entry: process.argv[1] ?? "heel",
    run: (command, args, options) =>
      new Promise<RunResult>((resolve) => {
        execFile(
          command,
          args,
          { cwd: options?.cwd ?? "/", env: childEnv, maxBuffer: 16 * 1024 * 1024 },
          (error, stdout, stderr) =>
            resolve({ code: exitCode(error), output: `${stdout}${stderr}` }),
        );
      }),
    stat: (path): FileStat | null => {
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
    },
    readText: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return null;
      }
    },
    writeText: (path, text, mode) => {
      try {
        writeFileSync(path, text, { mode });
        chmodSync(path, mode);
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
        writeFileSync(dest, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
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
    tempDir: () => {
      try {
        // mkdtemp makes it 700 with a random name: nobody else can open it or guess it.
        return mkdtempSync(join(tmpdir(), "heel-install-"));
      } catch {
        return null;
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
  if (process.stdin.isTTY === true) system.confirm = ask;
  return system;
}
