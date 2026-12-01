import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { MACOS } from "../../src/cli/install/layout.ts";
import { planInstall } from "../../src/cli/install/plan.ts";
import { probeInstall } from "../../src/cli/install/probe.ts";
import { HEEL_VERSION } from "../../src/version.ts";
import { FakeMachine } from "./fake-machine.ts";
import { ids, install, keepOldCopy } from "./install-helpers.ts";

const OPTIONS = {
  layout: MACOS,
  version: HEEL_VERSION,
  arch: "arm64",
  approveFrom: null,
  hostname: null,
  agentHostname: null,
};

async function planOn(machine: FakeMachine) {
  return planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
}

describe("sudo heel install, run again", () => {
  it("installs heel with npm reading no one's .npmrc, from the public registry", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    const npm = machine.calls.find((call) => call.includes("install")) ?? [];
    expect(npm.join(" ")).toContain(
      "--userconfig /dev/null --globalconfig /opt/heel.incoming/etc/npmrc --registry https://registry.npmjs.org/",
    );
  });

  it("wipes an /opt/heel that wasn't root's before installing, so nothing planted survives", async () => {
    const machine = new FakeMachine();
    machine.file("/opt/homebrew/bin/cloudflared", "cloudflared", 501, 0o755);
    machine.file("/Users/avi/.cloudflared/cert.pem", "cert", 501);
    await install(
      ["--yes", "--approve-from", "cloudflare", "--hostname", "heel.example.com"],
      machine.system(),
    );
    machine.file("/opt/heel/bin/cloudflared", "planted", 501, 0o755);
    machine.file("/opt/heel/lib/planted.js", "planted", 501);
    const plan = await planOn(machine);
    expect(ids(plan)).toEqual(["node", "heel", "cloudflared", "own-install", "start"]);
    const again = await install(["--yes"], machine.system());
    expect(again.code).toBe(EXIT.ok);
    expect(machine.files.get("/opt/heel/bin/cloudflared")).toMatchObject({
      text: "cloudflared",
      uid: 0,
    });
    expect(machine.files.has("/opt/heel/lib/planted.js")).toBe(false);
  });

  it("never has root run a Node your account owns, though nodejs.org's tarball says it's 501's", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    expect(machine.npmNodeOwners).toEqual([0]);
  });

  it("leaves /opt/heel alone when it stops before Node and heel are both in, and builds it again on a rerun", async () => {
    const machine = new FakeMachine();
    machine.failOn = "npm install";
    const failed = await install(["--yes"], machine.system());
    expect(failed.code).toBe(EXIT.failed);
    expect(machine.under("/opt/heel")).toEqual([]);
    machine.failOn = null;
    const again = await install(["--yes"], machine.system());
    expect(again.code).toBe(EXIT.ok);
    expect(machine.files.get("/opt/heel/lib/node_modules/useheel/package.json")?.text).toContain(
      HEEL_VERSION,
    );
    expect(machine.under("/opt/heel.incoming")).toEqual([]);
  });

  it("refuses before changing anything when your account can write to /opt", async () => {
    const machine = new FakeMachine();
    machine.dir("/opt", 501);
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("/opt isn't a folder only root can change");
    expect(machine.ran("dseditgroup")).toBe(false);
  });

  it("starts a heel launchd has but that was stopped", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    machine.running = false;
    const plan = await planOn(machine);
    expect(ids(plan)).toEqual(["start"]);
    const again = await install(["--yes"], machine.system());
    expect(again.code).toBe(EXIT.ok);
    expect(again.stdout).toContain("✓ Started heel, which was stopped");
    expect(machine.ran("kickstart -k system/dev.useheel.heel")).toBe(true);
  });

  it("counts deleting the old ~/.heel as a change", async () => {
    const machine = new FakeMachine();
    machine.dir("/Users/avi/.heel", 501, 0o700);
    machine.file("/Users/avi/.heel/master.key", "old key", 501);
    await install([], machine.system(), keepOldCopy);
    const again = await install(["--yes"], machine.system());
    expect(again.stdout).toContain("✓ Deleted /Users/avi/.heel");
    expect(again.stdout).not.toContain("nothing needed changing");
  });

  it("looks for heel serve with ps flags both macOS and Linux read", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    expect(machine.ran("/bin/ps -A -o user= -o args=")).toBe(true);
  });
});
