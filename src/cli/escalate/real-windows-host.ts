import { execFile, execFileSync } from "node:child_process";
import { elevatedFrom, regValue } from "../install/windows/probe.ts";
import { windowsCommandLine } from "./windows-acl.ts";
import type { WindowsHost } from "./windows-host.ts";

const SYSTEM32 = "C:\\Windows\\System32";
const POWERSHELL = `${SYSTEM32}\\WindowsPowerShell\\v1.0\\powershell.exe`;

/** Only Windows' own folders: nothing of the caller's environment, which an agent could have set, reaches these. */
const ENV = {
  SystemRoot: "C:\\Windows",
  windir: "C:\\Windows",
  PATH: SYSTEM32,
  PSModulePath: `${SYSTEM32}\\WindowsPowerShell\\v1.0\\Modules`,
};

/** ERROR_CANCELLED: the prompt was turned down. */
const CANCELLED = 1223;

function run(
  file: string,
  args: readonly string[],
  env: Record<string, string> = {},
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { env: { ...ENV, ...env }, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        let code = 0;
        if (error !== null) code = 1;
        if (error !== null && typeof error.code === "number") code = error.code;
        resolve({ code, output: `${stdout}${stderr}` });
      },
    );
  });
}

function powershell(script: string, env: Record<string, string>) {
  return run(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command", script], env);
}

async function reg(key: string, name: string): Promise<string | null> {
  const ran = await run(`${SYSTEM32}\\reg.exe`, ["query", key, "/v", name]);
  if (ran.code !== 0) return null;
  return regValue(ran.output, name);
}

/** `Host.windows` for the heel binary. Each method is a boundary: a thrown error becomes a value (ADR 0003). */
export function realWindowsHost(): WindowsHost {
  return {
    elevated: () => {
      try {
        const out = execFileSync(`${SYSTEM32}\\whoami.exe`, ["/groups", "/fo", "csv", "/nh"], {
          encoding: "utf8",
          env: ENV,
          windowsHide: true,
        });
        return elevatedFrom(out);
      } catch {
        return false;
      }
    },
    roots: async () => {
      const programFiles = await reg(
        "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion",
        "ProgramFilesDir",
      );
      const data = await reg(
        "HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList",
        "ProgramData",
      );
      if (programFiles === null || data === null) return null;
      const programData = data.replace(/%SystemDrive%/i, programFiles.slice(0, 2));
      return { programFiles, programData, system32: SYSTEM32 };
    },
    sddl: async (paths) => {
      const ran = await powershell(
        "foreach ($p in ($env:HEEL_PATHS -split \"`n\")) { try { (Get-Acl -LiteralPath $p -ErrorAction Stop).Sddl } catch { '-' } }",
        { HEEL_PATHS: paths.join("\n") },
      );
      const lines = ran.output.split(/\r?\n/).filter((line) => line !== "");
      return paths.map((_, i) => {
        const line = lines[i];
        if (ran.code !== 0 || line === undefined || line === "-") return null;
        return line;
      });
    },
    elevate: async (file, args, cwd) => {
      const ran = await powershell(
        `try { $p = Start-Process -FilePath $env:HEEL_FILE -ArgumentList $env:HEEL_ARGS -WorkingDirectory $env:HEEL_CWD -Verb RunAs -Wait -PassThru -ErrorAction Stop; exit $p.ExitCode } catch { exit ${CANCELLED} }`,
        { HEEL_FILE: file, HEEL_ARGS: windowsCommandLine(args), HEEL_CWD: cwd },
      );
      if (ran.code === CANCELLED) return null;
      return ran.code;
    },
    service: (action) => run(`${SYSTEM32}\\sc.exe`, [action, "heel"]),
    pause: () =>
      new Promise((resolve) => {
        if (process.stdin.isTTY !== true) {
          resolve();
          return;
        }
        process.stdin.resume();
        process.stdin.once("data", () => {
          process.stdin.pause();
          resolve();
        });
      }),
  };
}
