import { describe, expect, it } from "vitest";
import { NODE_DIST } from "../../../src/cli/install/node.ts";
import { applyWindowsPlan } from "../../../src/cli/install/windows/apply.ts";
import { WINSW, windowsLayout } from "../../../src/cli/install/windows/layout.ts";
import { planWindowsInstall, type WindowsPlan } from "../../../src/cli/install/windows/plan.ts";
import { probeWindows } from "../../../src/cli/install/windows/probe.ts";
import { paint } from "../../../src/cli/style.ts";
import { FakeWindows, freshState, HEEL_SID, PERSON_SID, ROOTS } from "./fake-windows.ts";

const layout = windowsLayout(ROOTS);
const options = { layout, version: "0.3.0", packageFile: null, arch: "x64" as const };
const NODE_SHA = "c".repeat(64);

function machine(): FakeWindows {
  const sys = new FakeWindows();
  sys.downloads.set(`${NODE_DIST}/SHASUMS256.txt`, `${NODE_SHA}  node-v26.13.1-win-x64.zip\n`);
  sys.downloads.set(`${NODE_DIST}/node-v26.13.1-win-x64.zip`, NODE_SHA);
  sys.downloads.set(`${WINSW.release}/WinSW-x64.exe`, WINSW.assets.x64.sha256);
  return sys;
}

function plan(sys: FakeWindows, ownerHeel: { dir: string; key: string } | null = null) {
  const planned = planWindowsInstall(freshState({ ownerHeel }), options);
  if (!planned.ok) throw new Error(planned.message);
  return { sys, planned };
}

async function apply(sys: FakeWindows, planned: WindowsPlan, yes = true) {
  const lines: string[] = [];
  const result = await applyWindowsPlan(planned, sys, {
    layout,
    yes,
    askYes: undefined,
    out: (line) => lines.push(line),
    p: paint(false),
  });
  return { result, lines };
}

describe("Windows install: carrying out the plan", () => {
  it("I-87: runs every program by absolute path, with only System32 and the install on its PATH", async () => {
    const { sys, planned } = plan(machine());
    const { result } = await apply(sys, planned);
    expect(result.ok).toBe(true);
    expect(sys.ran.length).toBeGreaterThan(5);
    for (const ran of sys.ran) {
      expect(ran.command, ran.command).toMatch(/^C:\\/);
      expect(ran.env["PATH"]).toBe("C:\\Program Files\\heel;C:\\Windows\\System32");
      expect(Object.keys(ran.env)).not.toContain("USERPROFILE");
    }
    // Node unpacked from the checked zip, into the folder built aside.
    const tar = sys.ran.find((r) => r.command.endsWith("tar.exe"));
    expect(tar?.args).toEqual([
      "-xf",
      "C:\\Program Files\\heel-install-1\\node-v26.13.1-win-x64.zip",
      "-C",
      "C:\\Program Files\\heel.incoming",
      "--strip-components",
      "1",
    ]);
    expect(sys.files.get("C:\\Program Files\\heel\\heel-service.exe")).toBe(
      WINSW.assets.x64.sha256,
    );
    expect(sys.exists("C:\\Program Files\\heel-install-1")).toBe(false);
  });

  it("I-87: refuses a WinSW that doesn't match the SHA-256 heel pins, and stops there", async () => {
    const sys = machine();
    sys.downloads.set(`${WINSW.release}/WinSW-x64.exe`, "d".repeat(64));
    const { planned } = plan(sys);
    const { result } = await apply(sys, planned);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("doesn't match its SHA-256");
    expect(sys.ran.some((r) => r.command.endsWith("sc.exe"))).toBe(false);
  });

  it("I-87: deletes the person's old heel only once the new one answers", async () => {
    const sys = machine();
    const old = "C:\\Users\\ada\\.heel";
    sys.files.set(`${old}\\master.key`, "key-a");
    sys.answer = (exe, args) => {
      if (exe === "node.exe" && args.at(-1) === "status") return { code: 1, output: "" };
      return { code: 0, output: "" };
    };
    const { planned } = plan(sys, { dir: old, key: "key-a" });
    const { result, lines } = await apply(sys, planned);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("Nothing old was deleted");
    expect(sys.exists(old)).toBe(true);
    expect(lines.join("\n")).toContain("isn't answering as NT SERVICE\\heel");

    sys.answer = () => ({ code: 0, output: "" });
    const again = await apply(sys, planned);
    expect(again.result.ok).toBe(true);
    expect(sys.exists(old)).toBe(false);
  });

  it("keeps the old heel, and warns, when the person doesn't say to delete it", async () => {
    const sys = machine();
    const old = "C:\\Users\\ada\\.heel";
    sys.files.set(`${old}\\master.key`, "key-a");
    const { planned } = plan(sys, { dir: old, key: "key-a" });
    const { lines } = await apply(sys, planned, false);
    expect(sys.exists(old)).toBe(true);
    expect(lines.join("\n")).toContain("can read its master.key");
  });

  it("never deletes a folder that isn't a profile's .heel", async () => {
    const sys = machine();
    sys.files.set("C:\\Windows\\x", "x");
    const { planned } = plan(sys, { dir: "C:\\Windows", key: "key-a" });
    await apply(sys, planned);
    expect(sys.exists("C:\\Windows\\x")).toBe(true);
  });
});

describe("Windows install: looking at the machine", () => {
  it("reads who's running it, the service and its account, and the data's ACL", async () => {
    const sys = new FakeWindows();
    sys.files.set("C:\\ProgramData\\heel\\master.key", "key-a");
    sys.files.set("C:\\Users\\ada\\.heel\\master.key", "key-b");
    sys.answer = (exe, args) => {
      if (exe === "whoami.exe" && args[0] === "/user") {
        return { code: 0, output: `"desktop\\ada","${PERSON_SID}"` };
      }
      if (exe === "whoami.exe") return { code: 0, output: '"Mandatory Label","S-1-16-12288"' };
      if (exe === "reg.exe")
        return { code: 0, output: "    ProfileImagePath    REG_EXPAND_SZ    C:\\Users\\ada" };
      if (exe === "sc.exe" && args[0] === "qc") {
        return { code: 0, output: "        SERVICE_START_NAME : NT SERVICE\\heel" };
      }
      if (exe === "sc.exe" && args[0] === "query") {
        return { code: 0, output: "        STATE              : 4  RUNNING" };
      }
      if (exe === "sc.exe") return { code: 0, output: `SERVICE SID: ${HEEL_SID}` };
      if (exe === "powershell.exe") {
        return {
          code: 0,
          output: `O:BAG:SYD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${HEEL_SID})`,
        };
      }
      return { code: 1, output: "" };
    };
    const state = await probeWindows(sys, ROOTS);
    expect(state).toMatchObject({
      elevated: true,
      sid: PERSON_SID,
      profile: "C:\\Users\\ada",
      service: { exists: true, running: true, account: "NT SERVICE\\heel", sid: HEEL_SID },
      data: { exists: true, closed: true, key: "key-a" },
      ownerHeel: { dir: "C:\\Users\\ada\\.heel", key: "key-b" },
    });
    const ps = sys.ran.find((r) => r.command.endsWith("powershell.exe"));
    // The path goes in through the environment, never into the script.
    expect(ps?.args.join(" ")).not.toContain("ProgramData");
    expect(ps?.env["HEEL_PATH"]).toBe("C:\\ProgramData\\heel");
  });
});
