import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rewriteWindowsPath } from "../../../src/cli/install/windows/apply.ts";
import { nodeZip } from "../../../src/cli/install/windows/downloads.ts";
import { childEnv, serviceXml, windowsLayout } from "../../../src/cli/install/windows/layout.ts";
import {
  closedSddl,
  elevatedFrom,
  regValue,
  scField,
  sidFrom,
} from "../../../src/cli/install/windows/probe.ts";
import { realWindowsSystem } from "../../../src/cli/install/windows/system.ts";
import { tempDir } from "../../helpers/store.ts";
import { HEEL_SID, ROOTS } from "./fake-windows.ts";

const layout = windowsLayout(ROOTS);

describe("Windows install: reading what Windows prints", () => {
  it("reads a registry value, plain or expandable", () => {
    const out = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList
    ProgramData    REG_EXPAND_SZ    %SystemDrive%\\ProgramData
`;
    expect(regValue(out, "ProgramData")).toBe("%SystemDrive%\\ProgramData");
    expect(
      regValue("    ProgramFilesDir    REG_SZ    C:\\Program Files\r\n", "ProgramFilesDir"),
    ).toBe("C:\\Program Files");
    expect(regValue("ERROR: not found", "ProgramData")).toBeNull();
  });

  it("reads whoami's SID and integrity level", () => {
    expect(sidFrom('"desktop\\ada","S-1-5-21-1-2-3-1001"\r\n')).toBe("S-1-5-21-1-2-3-1001");
    expect(sidFrom("")).toBeNull();
    expect(elevatedFrom('"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""')).toBe(
      true,
    );
    expect(elevatedFrom('"Mandatory Label\\Medium Mandatory Level","Label","S-1-16-8192",""')).toBe(
      false,
    );
  });

  it("reads sc.exe's fields", () => {
    const qc = "        SERVICE_START_NAME : NT SERVICE\\heel\r\n";
    expect(scField(qc, "SERVICE_START_NAME")).toBe("NT SERVICE\\heel");
    expect(scField("        STATE              : 4  RUNNING \r\n", "STATE")).toBe("4  RUNNING");
    expect(scField("", "STATE")).toBeNull();
  });

  it("I-87: counts heel's data closed only with a protected DACL of SYSTEM, Administrators and heel", () => {
    const closed = `O:BAG:SYD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${HEEL_SID})`;
    expect(closedSddl(closed, HEEL_SID)).toBe(true);
    // Inherited: Users could be granted from above.
    expect(closedSddl(closed.replace("D:PAI", "D:AI"), HEEL_SID)).toBe(false);
    // Anyone else, even read-only.
    expect(closedSddl(`${closed}(A;OICI;FR;;;BU)`, HEEL_SID)).toBe(false);
    // heel's account short of full control.
    expect(closedSddl(closed.replace(`FA;;;${HEEL_SID}`, `FR;;;${HEEL_SID}`), HEEL_SID)).toBe(
      false,
    );
    // Someone else's service.
    expect(closedSddl(closed, "S-1-5-80-1-2-3-4-5")).toBe(false);
    expect(closedSddl("", HEEL_SID)).toBe(false);
  });
});

describe("Windows install: what it writes", () => {
  it("finds Node 26's zip for this CPU in SHASUMS256.txt", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const sums = `${a}  node-v26.13.1-win-x64.7z\n${b}  node-v26.13.1-win-x64.zip\n${a}  node-v26.13.1-win-arm64.zip\n`;
    expect(nodeZip(sums, "x64")).toEqual({ file: "node-v26.13.1-win-x64.zip", sha256: b });
    expect(nodeZip(sums, "arm64")?.file).toBe("node-v26.13.1-win-arm64.zip");
    expect(nodeZip(sums, "x86")).toBeNull();
    expect(nodeZip("nonsense  node-v26.13.1-win-x64.zip", "x64")).toBeNull();
  });

  it("points paths into the old home at the new one, plain or doubled, and leaves lookalikes", () => {
    const from = "C:\\Users\\ada\\.heel";
    const to = "C:\\ProgramData\\heel";
    const yaml = [
      `db: C:\\Users\\ada\\.heel\\heel.db`,
      `quoted: "C:\\\\Users\\\\ada\\\\.heel\\\\cloudflared.yml"`,
      `other: C:\\Users\\ada\\.heel2\\x`,
      `bare: C:\\Users\\ada\\.heel`,
    ].join("\n");
    expect(rewriteWindowsPath(yaml, from, to)).toBe(
      [
        `db: C:\\ProgramData\\heel\\heel.db`,
        `quoted: "C:\\\\ProgramData\\\\heel\\\\cloudflared.yml"`,
        `other: C:\\Users\\ada\\.heel2\\x`,
        `bare: C:\\ProgramData\\heel`,
      ].join("\n"),
    );
  });

  it("runs the service from the install's own Node and heel, with heel's home", () => {
    const xml = serviceXml(layout);
    expect(xml).toContain("<executable>C:\\Program Files\\heel\\node.exe</executable>");
    expect(xml).toContain(
      '<arguments>"C:\\Program Files\\heel\\node_modules\\useheel\\bin\\heel.js" serve</arguments>',
    );
    expect(xml).toContain('<env name="HEEL_HOME" value="C:\\ProgramData\\heel"/>');
    expect(xml).toContain("<logpath>C:\\ProgramData\\heel\\logs</logpath>");
  });

  it("gives what it runs System32 and the install, and nothing of the caller's", () => {
    expect(childEnv(layout)).toEqual({
      SystemRoot: "C:\\Windows",
      windir: "C:\\Windows",
      PATH: "C:\\Program Files\\heel;C:\\Windows\\System32",
      PATHEXT: ".COM;.EXE;.BAT;.CMD",
    });
  });
});

describe("Windows install: moving a home", () => {
  it("I-87: refuses a home holding a link, copying nothing, and copies master.key last otherwise", () => {
    const sys = realWindowsSystem();
    const from = tempDir("heel-win-from-");
    const to = tempDir("heel-win-to-");
    writeFileSync(join(from, "master.key"), "key");
    mkdirSync(join(from, "sub"));
    writeFileSync(join(from, "sub", "a.txt"), "a");
    expect(sys.copyTree(from, to, "master.key")).toEqual({ ok: true });
    expect(readFileSync(join(to, "master.key"), "utf8")).toBe("key");
    expect(readFileSync(join(to, "sub", "a.txt"), "utf8")).toBe("a");

    const linked = tempDir("heel-win-linked-");
    const empty = tempDir("heel-win-empty-");
    writeFileSync(join(linked, "master.key"), "key");
    symlinkSync(from, join(linked, "elsewhere"), "dir");
    const refused = sys.copyTree(linked, empty, "master.key");
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.code).toBe("link_in_copy");
    expect(readdirSync(empty)).toEqual([]);
  });
});
