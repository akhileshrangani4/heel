import { describe, expect, it } from "vitest";
import {
  launcherCmd,
  serviceXml,
  WINSW,
  windowsLayout,
} from "../../../src/cli/install/windows/layout.ts";
import { planWindowsInstall, windowsNodeOk } from "../../../src/cli/install/windows/plan.ts";
import type { WindowsState } from "../../../src/cli/install/windows/probe.ts";
import { freshState, HEEL_SID, ROOTS } from "./fake-windows.ts";

const layout = windowsLayout(ROOTS);
const options = { layout, version: "0.3.0", packageFile: null, arch: "x64" as const };

function plan(state: WindowsState) {
  const planned = planWindowsInstall(state, options);
  if (!planned.ok) throw new Error(planned.message);
  return planned;
}

/** A machine heel install already set up, with heel running. */
function installed(overrides: Partial<WindowsState> = {}): WindowsState {
  return freshState({
    node: "v26.13.1",
    heelVersion: "0.3.0",
    winsw: WINSW.assets.x64.sha256,
    serviceXml: serviceXml(layout),
    launcher: launcherCmd(layout),
    onPath: true,
    service: { exists: true, running: true, account: "NT SERVICE\\heel", sid: HEEL_SID },
    data: { exists: true, closed: true, key: "key-a" },
    ...overrides,
  });
}

describe("Windows install plan", () => {
  it("refuses outside an elevated terminal, before changing anything", () => {
    const planned = planWindowsInstall(freshState({ elevated: false }), options);
    expect(planned.ok).toBe(false);
    if (!planned.ok) expect(planned.message).toContain("Run as administrator");
  });

  it("takes Node 26.13 or later on the 26 line only", () => {
    expect(windowsNodeOk("v26.13.0")).toBe(true);
    expect(windowsNodeOk("v26.12.9")).toBe(false);
    expect(windowsNodeOk("v27.0.0")).toBe(false);
    expect(windowsNodeOk(null)).toBe(false);
  });

  it("I-87: on a fresh machine, builds the install aside, makes the service as heel's account, closes the data and starts it", () => {
    const planned = plan(freshState());
    expect(planned.steps.map((s) => s.id)).toEqual([
      "node",
      "heel",
      "winsw",
      "service-file",
      "launcher",
      "own-install",
      "service",
      "account",
      "home",
      "init",
      "path",
      "start",
    ]);
    expect(planned.mode).toBe("new");
    expect(planned.cleanup).toBeNull();
    const account = planned.steps.find((s) => s.id === "account")?.actions[0];
    expect(account).toMatchObject({
      command: "C:\\Windows\\System32\\sc.exe",
      args: ["config", "heel", "obj=", "NT SERVICE\\heel"],
    });
    const home = planned.steps.find((s) => s.id === "home")?.actions[1];
    expect(home).toMatchObject({
      command: "C:\\Windows\\System32\\icacls.exe",
      args: [
        "C:\\ProgramData\\heel",
        "/inheritance:r",
        "/grant:r",
        "*S-1-5-18:(OI)(CI)F",
        "*S-1-5-32-544:(OI)(CI)F",
        "NT SERVICE\\heel:(OI)(CI)F",
      ],
    });
    const swap = planned.steps.find((s) => s.id === "own-install")?.actions.at(-1);
    expect(swap).toEqual({
      kind: "swap",
      from: "C:\\Program Files\\heel.incoming",
      to: "C:\\Program Files\\heel",
    });
  });

  it("I-87: installs heel from npm's registry with an npmrc of its own, never the caller's", () => {
    const heel = plan(freshState()).steps.find((s) => s.id === "heel")?.actions[0];
    expect(heel).toMatchObject({ command: "C:\\Program Files\\heel.incoming\\node.exe" });
    if (heel?.kind !== "run") throw new Error("heel step isn't a run");
    expect(heel.args).toContain("useheel@0.3.0");
    expect(heel.args).toContain("https://registry.npmjs.org/");
    const etc = "C:\\Program Files\\heel.incoming\\etc";
    expect(heel.args).toContain(`${etc}\\npmrc`);
    expect(heel.args).toContain(`${etc}\\npmrc-user`);
  });

  it("does nothing on a machine already set up, and says what it found", () => {
    const planned = plan(installed());
    expect(planned.steps).toEqual([]);
    expect(planned.mode).toBe("kept");
    expect(planned.found).toContain("heel, running as a service");
    expect(planned.found).toContain("the heel service, as NT SERVICE\\heel");
  });

  it("stops the running service before an upgrade, and restarts it after", () => {
    const planned = plan(installed({ heelVersion: "0.2.9" }));
    expect(planned.steps.map((s) => s.id)).toEqual(["stop", "heel", "own-install", "start"]);
    expect(planned.steps[1]?.title).toBe(
      "Moved heel in C:\\Program Files\\heel from 0.2.9 to 0.3.0",
    );
    expect(planned.steps.at(-1)?.title).toBe("Restarted heel's service");
  });

  it("I-87: moves the person's heel in, and offers to delete their copy only once it's moved", () => {
    const owner = { dir: "C:\\Users\\ada\\.heel", key: "key-a" };
    const planned = plan(freshState({ ownerHeel: owner }));
    expect(planned.mode).toBe("migrate");
    const ids = planned.steps.map((s) => s.id);
    expect(ids).not.toContain("init");
    expect(ids.slice(ids.indexOf("home"))).toEqual([
      "home",
      "stop-old",
      "copy",
      "rewrite",
      "own-data",
      "path",
      "start",
    ]);
    const copy = planned.steps.find((s) => s.id === "copy")?.actions[0];
    expect(copy).toEqual({
      kind: "copy",
      from: owner.dir,
      to: "C:\\ProgramData\\heel",
      last: "master.key",
    });
    expect(planned.cleanup).toBe(owner.dir);
  });

  it("leaves two different heels alone, and says so", () => {
    const planned = plan(installed({ ownerHeel: { dir: "C:\\Users\\ada\\.heel", key: "key-b" } }));
    expect(planned.mode).toBe("both");
    expect(planned.cleanup).toBeNull();
    expect(planned.notes[0]).toContain("left both alone");
  });

  it("offers to delete a leftover copy of the same heel", () => {
    const planned = plan(installed({ ownerHeel: { dir: "C:\\Users\\ada\\.heel", key: "key-a" } }));
    expect(planned.mode).toBe("leftover");
    expect(planned.steps.map((s) => s.id)).toEqual(["stop", "stop-old", "start"]);
    expect(planned.cleanup).toBe("C:\\Users\\ada\\.heel");
  });

  it("I-87: puts a service of another account back to heel's own", () => {
    const planned = plan(
      installed({
        service: { exists: true, running: true, account: "LocalSystem", sid: HEEL_SID },
      }),
    );
    expect(planned.steps.map((s) => s.id)).toEqual(["stop", "account", "start"]);
  });

  it("closes the data folder again when its ACL was opened", () => {
    const planned = plan(installed({ data: { exists: true, closed: false, key: "key-a" } }));
    expect(planned.steps.map((s) => s.id)).toEqual(["stop", "home", "start"]);
  });
});

describe("Windows install: heel on the PATH", () => {
  it("I-87: writes a heel.cmd that runs the install's own Node and heel by absolute path", () => {
    expect(launcherCmd(layout)).toBe(
      '@"C:\\Program Files\\heel\\node.exe" "C:\\Program Files\\heel\\node_modules\\useheel\\bin\\heel.js" %*\r\n',
    );
    const step = plan(freshState()).steps.find((s) => s.id === "launcher");
    expect(step?.actions.at(-1)).toEqual({
      kind: "write",
      path: "C:\\Program Files\\heel.incoming\\bin\\heel.cmd",
      text: launcherCmd(layout),
    });
  });

  it("adds its folder to the machine's PATH once", () => {
    const path = plan(freshState()).steps.find((s) => s.id === "path")?.actions[0];
    expect(path).toMatchObject({ env: { HEEL_BIN: "C:\\Program Files\\heel\\bin" } });
    expect(plan(installed()).found).toContain("C:\\Program Files\\heel\\bin on the PATH");
  });
});
