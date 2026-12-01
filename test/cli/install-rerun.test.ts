import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { MACOS } from "../../src/cli/install/layout.ts";
import { planInstall } from "../../src/cli/install/plan.ts";
import { probeInstall } from "../../src/cli/install/probe.ts";
import { HEEL_VERSION } from "../../src/version.ts";
import { FakeMachine } from "./fake-machine.ts";
import { ids, install } from "./install-helpers.ts";

const OPTIONS = {
  layout: MACOS,
  version: HEEL_VERSION,
  arch: "arm64",
  approveFrom: null,
  hostname: null,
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
      "--userconfig /dev/null --globalconfig /dev/null --registry https://registry.npmjs.org/",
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
    const plan = await planOn(machine);
    expect(ids(plan)).toEqual(["node", "heel", "cloudflared", "own-install", "start"]);
    if (!plan.ok) throw new Error(plan.message);
    expect(plan.steps[0]?.actions[0]).toEqual({
      kind: "run",
      command: "/bin/rm",
      args: ["-rf", "--", "/opt/heel"],
    });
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
    await install([], machine.system({ confirm: async (q) => !q.includes("Delete") }));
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
