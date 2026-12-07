import { describe, expect, it } from "vitest";
import type { CliIo } from "../../src/cli/common.ts";
import { RefusedError } from "../../src/cli/common.ts";
import { onWindows } from "../../src/cli/escalate/windows.ts";
import { changeableByOthers, windowsArg } from "../../src/cli/escalate/windows-acl.ts";
import type { WindowsHost } from "../../src/cli/escalate/windows-host.ts";
import type { WindowsRoots } from "../../src/cli/install/windows/layout.ts";
import { FakeHost, personIo } from "./fake-host.ts";

const PROGRAMS = "C:\\Program Files\\heel";
const NODE = `${PROGRAMS}\\node.exe`;
const HEEL = `${PROGRAMS}\\node_modules\\useheel\\bin\\heel.js`;
const DATA = "C:\\ProgramData\\heel";
/** Program Files' own ACL, which heel install resets heel's folder to. */
const CLOSED =
  "O:BAG:SYD:PAI(A;;FA;;;S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464)(A;OICIIO;GA;;;S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464)(A;;FA;;;SY)(A;OICIIO;GA;;;SY)(A;;FA;;;BA)(A;OICIIO;GA;;;BA)(A;;0x1200a9;;;BU)(A;OICIIO;GXGR;;;BU)(A;OICIIO;GA;;;CO)(A;;0x1200a9;;;AC)";

class FakeWindows implements WindowsHost {
  isElevated = false;
  acl = CLOSED;
  elevations: { file: string; args: readonly string[]; cwd: string }[] = [];
  answer: number | null = 0;
  services: string[] = [];
  paused = 0;
  elevated() {
    return this.isElevated;
  }
  roots(): Promise<WindowsRoots | null> {
    return Promise.resolve({
      programFiles: "C:\\Program Files",
      programData: "C:\\ProgramData",
      system32: "C:\\Windows\\System32",
    });
  }
  sddl(paths: readonly string[]) {
    return Promise.resolve(paths.map(() => this.acl));
  }
  elevate(file: string, args: readonly string[], cwd: string) {
    this.elevations.push({ file, args, cwd });
    return Promise.resolve(this.answer);
  }
  service(action: "start" | "stop") {
    this.services.push(action);
    return Promise.resolve({ code: 0, output: "" });
  }
  pause() {
    this.paused++;
    return Promise.resolve();
  }
}

function machine(installed = true) {
  const host = new FakeHost();
  host.platform = "win32";
  host.packageDir = "C:\\Users\\ada\\AppData\\Roaming\\npm\\node_modules\\useheel";
  const win = new FakeWindows();
  host.windows = win;
  if (installed) {
    host.file(HEEL);
    host.file(`${PROGRAMS}\\heel-service.xml`);
  }
  const ran: { argv: string[]; home: string | undefined }[] = [];
  const run = (argv: string[], io: CliIo) => {
    ran.push({ argv, home: io.env["HEEL_HOME"] });
    return Promise.resolve(0);
  };
  return { host, win, ran, run };
}

describe("heel on Windows, where heel install set it up", () => {
  it("I-88: runs an admin command again elevated, as the install's own Node and heel", async () => {
    const { host, win, run } = machine();
    const { io, out } = personIo(host);
    win.answer = 3;
    expect(await onWindows(["rules", "test", "cases.yaml"], io, run)).toBe(3);
    expect(win.elevations).toEqual([
      {
        file: NODE,
        args: [HEEL, "elevated", "--", "rules", "test", "cases.yaml"],
        cwd: "/Users/avi/code",
      },
    ]);
    expect(out.stderr).toContain("Windows asks to run this as an administrator");
  });

  it("I-88: never asks Windows to elevate without a terminal, so an agent can't raise the prompt", async () => {
    const { host, win, run } = machine();
    host.hasTerminal = false;
    await expect(onWindows(["status"], personIo(host).io, run)).rejects.toThrow(
      "there's no terminal here to ask from",
    );
    expect(win.elevations).toEqual([]);
  });

  it("I-88: won't elevate an install someone besides Administrators can change", async () => {
    const { host, win, run } = machine();
    win.acl = `${CLOSED}(A;;0x1301bf;;;BU)`;
    await expect(onWindows(["status"], personIo(host).io, run)).rejects.toThrow(
      "can be changed by BU",
    );
    win.acl = CLOSED.replace("O:BA", "O:S-1-5-21-1-2-3-1001");
    await expect(onWindows(["status"], personIo(host).io, run)).rejects.toThrow(RefusedError);
    expect(win.elevations).toEqual([]);
  });

  it("says nothing ran when the prompt is turned down", async () => {
    const { host, win, run } = machine();
    win.answer = null;
    await expect(onWindows(["status"], personIo(host).io, run)).rejects.toThrow("nothing ran");
  });

  it("runs here from an elevated terminal, with heel's home", async () => {
    const { host, win, ran, run } = machine();
    win.isElevated = true;
    expect(await onWindows([], personIo(host).io, run)).toBe(0);
    expect(ran).toEqual([{ argv: [], home: DATA }]);
    expect(win.elevations).toEqual([]);
  });

  it("asks the service to start, stop and restart, and takes no flags there", async () => {
    const { host, win, ran, run } = machine();
    win.isElevated = true;
    for (const command of ["start", "stop", "restart"]) {
      expect(await onWindows([command], personIo(host).io, run)).toBe(0);
    }
    expect(win.services).toEqual(["start", "stop", "stop", "start"]);
    expect(ran).toEqual([]);
    await expect(onWindows(["start", "--as-me"], personIo(host).io, run)).rejects.toThrow(
      "takes no flags here",
    );
  });

  it("leaves heel run, help, another home and a machine without the install to run as they are", async () => {
    const { host, win, run } = machine();
    expect(await onWindows(["run", "--", "gh"], personIo(host).io, run)).toBeNull();
    expect(await onWindows(["status", "--help"], personIo(host).io, run)).toBeNull();
    const elsewhere = personIo(host, { env: { HEEL_HOME: "C:\\Users\\ada\\.heel" } }).io;
    expect(await onWindows(["status"], elsewhere, run)).toBeNull();
    const same = personIo(host, { env: { HEEL_HOME: "c:\\programdata\\HEEL" } }).io;
    win.answer = 0;
    expect(await onWindows(["status"], same, run)).toBe(0);
    const none = machine(false);
    expect(await onWindows(["status"], personIo(none.host).io, none.run)).toBeNull();
  });

  it("I-88: the elevated window runs the command with heel's home, then waits for Enter", async () => {
    const { host, win, ran, run } = machine();
    win.isElevated = true;
    const { io, out } = personIo(host);
    expect(await onWindows(["elevated", "--", "user", "enroll", "owner"], io, run)).toBe(0);
    expect(ran).toEqual([{ argv: ["user", "enroll", "owner"], home: DATA }]);
    expect(win.paused).toBe(1);
    expect(out.stdout).toContain("Press Enter to close this window");
    win.isElevated = false;
    await expect(onWindows(["elevated", "--", "status"], io, run)).rejects.toThrow(
      "only as an administrator",
    );
  });

  it("heel install from a normal terminal elevates itself", async () => {
    const { host, win, run } = machine(false);
    await onWindows(["install", "--yes"], personIo(host).io, run);
    expect(win.elevations[0]?.args).toEqual([
      `${host.packageDir}\\bin\\heel.js`,
      "elevated",
      "--",
      "install",
      "--yes",
    ]);
    win.isElevated = true;
    expect(await onWindows(["install"], personIo(host).io, run)).toBeNull();
  });
});

describe("who can change what runs elevated", () => {
  it("I-88: allows only SYSTEM, Administrators and TrustedInstaller to own or change it", () => {
    expect(changeableByOthers(CLOSED)).toBeNull();
    expect(changeableByOthers(`${CLOSED}(A;;FW;;;AU)`)).toBe("AU");
    expect(changeableByOthers(`${CLOSED}(A;;0x100116;;;S-1-5-21-1-2-3-1001)`)).toBe(
      "S-1-5-21-1-2-3-1001",
    );
    // Passed only to children: not this file's.
    expect(changeableByOthers(`${CLOSED}(A;OICIIO;GA;;;BU)`)).toBeNull();
    expect(changeableByOthers("garbage")).not.toBeNull();
  });

  it("quotes each argument as Node on Windows reads it back", () => {
    expect(windowsArg("status")).toBe("status");
    expect(windowsArg("C:\\Program Files\\heel\\x.js")).toBe('"C:\\Program Files\\heel\\x.js"');
    expect(windowsArg('say "hi"')).toBe('"say \\"hi\\""');
    expect(windowsArg("C:\\dir with space\\")).toBe('"C:\\dir with space\\\\"');
    expect(windowsArg("")).toBe('""');
  });
});

describe("heel's own helpers on Windows", () => {
  it("asks Windows nothing for a command that isn't an admin one, so code mode's helper starts no program", async () => {
    const { host, win, run } = machine();
    let asked = 0;
    win.roots = () => {
      asked++;
      return Promise.resolve(null);
    };
    for (const command of ["codemode-host", "codemode-worker", "run", "serve", "--version"]) {
      expect(await onWindows([command], personIo(host).io, run)).toBeNull();
    }
    expect(asked).toBe(0);
  });
});
