import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { MACOS } from "../../src/cli/install/layout.ts";
import { planInstall } from "../../src/cli/install/plan.ts";
import { probeInstall } from "../../src/cli/install/probe.ts";
import { HEEL_VERSION } from "../../src/version.ts";
import { FakeMachine } from "./fake-machine.ts";
import { ids, install } from "./install-helpers.ts";

/** The heel `sudo heel install` puts on the PATH, which runs the one in /opt/heel. */

const OPTIONS = {
  layout: MACOS,
  version: HEEL_VERSION,
  arch: "arm64",
  approveFrom: null,
  hostname: null,
  agentHostname: null,
};

const LAUNCHER = [
  "#!/bin/sh",
  "# heel's launcher, from sudo heel install: runs root's heel in /opt/heel.",
  'exec /opt/heel/bin/node /opt/heel/bin/heel "$@"',
  "",
].join("\n");

async function planOn(machine: FakeMachine) {
  return planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
}

/** Runs heel install expecting a refusal; whether it changed nothing on the machine. */
async function refusedUnchanged(machine: FakeMachine, says: string): Promise<boolean> {
  const before = JSON.stringify([...machine.files]);
  const result = await install(["--yes"], machine.system());
  expect(result.code).toBe(EXIT.failed);
  expect(result.stderr).toContain(says);
  const reads = machine.calls.every((call) => /dscl$|launchctl$/.test(call[0] ?? ""));
  return reads && JSON.stringify([...machine.files]) === before;
}

describe("the heel sudo heel install puts on the PATH", () => {
  it("I-85: is root's alone, in folders only root can change, and runs the install's own Node and heel", async () => {
    const machine = new FakeMachine();
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.ok);
    expect(machine.files.get("/usr/local/bin/heel")).toEqual({
      text: LAUNCHER,
      uid: 0,
      mode: 0o755,
      directory: false,
    });
    for (const dir of ["/usr", "/usr/local", "/usr/local/bin"]) {
      expect(machine.files.get(dir)).toMatchObject({ uid: 0, mode: 0o755, directory: true });
    }
    expect(machine.ran("chown root:wheel /usr/local/bin/heel.incoming")).toBe(true);
    expect(machine.ran("mv -f /usr/local/bin/heel.incoming /usr/local/bin/heel")).toBe(true);
    expect(machine.files.has("/usr/local/bin/heel.incoming")).toBe(false);
    expect(result.stdout).toContain(
      "✓ Put heel on your PATH: /usr/local/bin/heel, root's, runs heel in /opt/heel",
    );
  });

  it("is found on a rerun, and nothing changes", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    const again = await install(["--yes"], machine.system());
    expect(again.stdout).toContain("· /usr/local/bin/heel, the heel on your PATH (already there)");
    expect(again.stdout).toContain("nothing needed changing");
  });

  it("is put back on its own when it's gone, without restarting heel", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    machine.files.delete("/usr/local/bin/heel");
    expect(ids(await planOn(machine))).toEqual(["launcher"]);
    const again = await install(["--yes"], machine.system());
    expect(again.code).toBe(EXIT.ok);
    expect(machine.files.get("/usr/local/bin/heel")?.text).toBe(LAUNCHER);
    expect(again.stdout).not.toContain("Restarted heel");
  });

  it("is rewritten when it's an older launcher of heel install's, or one others can write", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    const old = LAUNCHER.replace("/opt/heel/bin/node", "/opt/heel/bin/node --old");
    machine.file("/usr/local/bin/heel", old, 0, 0o755);
    expect(ids(await planOn(machine))).toEqual(["launcher"]);
    machine.file("/usr/local/bin/heel", LAUNCHER, 0, 0o775);
    const again = await install(["--yes"], machine.system());
    expect(again.stdout).toContain("✓ Rewrote /usr/local/bin/heel, the heel on your PATH");
    expect(machine.files.get("/usr/local/bin/heel")).toMatchObject({ text: LAUNCHER, mode: 0o755 });
  });

  it("I-85: refuses before changing anything when your account can write its folder, or one above", async () => {
    const yours = new FakeMachine();
    yours.dir("/usr/local/bin", 501);
    expect(
      await refusedUnchanged(yours, "/usr/local/bin isn't a folder only root can change"),
    ).toBe(true);
    const group = new FakeMachine();
    group.dir("/usr/local/bin", 0, 0o775);
    expect(
      await refusedUnchanged(group, "/usr/local/bin isn't a folder only root can change"),
    ).toBe(true);
    const above = new FakeMachine();
    above.dir("/usr/local", 501);
    expect(await refusedUnchanged(above, "/usr/local isn't a folder only root can change")).toBe(
      true,
    );
  });

  it("I-85: refuses before changing anything when something it didn't write is there", async () => {
    const npm = new FakeMachine();
    npm.link("/usr/local/bin/heel", 0);
    expect(
      await refusedUnchanged(
        npm,
        "sudo rm /usr/local/bin/heel && sudo /usr/local/bin/node /usr/local/lib/node_modules/useheel/bin/heel.js install",
      ),
    ).toBe(true);
    const yours = new FakeMachine();
    yours.file("/usr/local/bin/heel", LAUNCHER, 501, 0o755);
    expect(await refusedUnchanged(yours, "heel install didn't write it")).toBe(true);
    const other = new FakeMachine();
    other.file("/usr/local/bin/heel", "#!/bin/sh\necho another heel\n", 0, 0o755);
    expect(await refusedUnchanged(other, "heel install didn't write it")).toBe(true);
  });
});
