import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { ownPackageDir } from "../package-dir.ts";
import type { FileStat, InstallSystem, RunResult } from "./system.ts";

function exitCode(error: (Error & { code?: unknown }) | null): number {
  if (error === null) return 0;
  if (error.code === "ENOENT") return 127;
  if (typeof error.code === "number") return error.code;
  return 1;
}

/** Each method is a boundary: a thrown error becomes a value (docs/adr/0003). */
export function realInstallSystem(): InstallSystem {
  // Programs run as root get only system folders on PATH, and root's own HOME: sudo can
  // keep the caller's, whose dotfiles (an .npmrc, say) an agent could write.
  let home = "/root";
  if (process.platform === "darwin") home = "/var/root";
  const childEnv = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, LANG: "C" };
  return {
    platform: process.platform,
    arch: process.arch,
    uid: process.getuid?.() ?? -1,
    execPath: process.execPath,
    entry: process.argv[1] ?? "heel",
    packageDir: ownPackageDir(),
    run: (command, args, options) =>
      new Promise<RunResult>((resolve) => {
        if (options?.interactive === true) {
          // Its output goes straight to the terminal, so the owner sees the link it prints.
          const child = spawn(command, args, {
            cwd: options.cwd ?? "/",
            env: childEnv,
            stdio: ["ignore", "inherit", "inherit"],
          });
          child.on("error", (error) => resolve({ code: exitCode(error), output: error.message }));
          child.on("exit", (status) => resolve({ code: status ?? 1, output: "" }));
          return;
        }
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
        // mkdtemp makes it 700 with a random name: nobody else can open it or guess it. /tmp,
        // not $TMPDIR: sudo -E keeps the owner's, whose parent an agent could rename, swapping
        // the folder between the checksum and tar. /tmp is sticky, so only root can.
        return mkdtempSync("/tmp/heel-install-");
      } catch {
        return null;
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}
