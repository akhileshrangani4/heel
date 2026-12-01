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
};

/** A Mac where avi ran heel the old way, in ~/.heel, with a Cloudflare tunnel. */
function withOldHeel(): FakeMachine {
  const machine = new FakeMachine();
  machine.dir("/Users/avi/.heel", 501, 0o700);
  machine.file("/Users/avi/.heel/master.key", "old key", 501);
  machine.file("/Users/avi/.heel/heel.db", "db", 501, 0o644);
  machine.file(
    "/Users/avi/.heel/heel.yaml",
    "public_url: https://heel.example.com\ntunnel:\n  cloudflare:\n    config: /Users/avi/.heel/cloudflared.yml\n",
    501,
  );
  machine.file(
    "/Users/avi/.heel/cloudflared.yml",
    'credentials-file: "/Users/avi/.heel/cloudflared/heel-abc.json"\n',
    501,
  );
  machine.file("/opt/homebrew/bin/cloudflared", "cloudflared", 501, 0o755);
  return machine;
}

describe("sudo heel install with a heel in ~/.heel", () => {
  it("stops it, copies it, points its paths at /var/heel, and doesn't run init", async () => {
    const machine = withOldHeel();
    const plan = planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
    expect(ids(plan)).toEqual([
      "group",
      "user",
      "home",
      "node",
      "heel",
      "cloudflared",
      "own-install",
      "stop-old",
      "copy",
      "rewrite",
      "own-data",
      "service-file",
      "start",
    ]);
  });

  it("moves it, checks the new heel answers, then deletes the old copy with rm", async () => {
    const machine = withOldHeel();
    const result = await install(["--yes"], machine.system());
    expect(result.stderr).toBe("");
    expect(result.code).toBe(EXIT.ok);
    // Stopped as avi, with avi's heel home.
    const stop = machine.calls.find((call) => call.includes("stop")) ?? [];
    expect(stop.slice(0, 5)).toEqual([
      "/usr/bin/sudo",
      "-u",
      "avi",
      "/usr/bin/env",
      "HEEL_HOME=/Users/avi/.heel",
    ]);
    expect(stop).toContain("HOME=/Users/avi");
    expect(machine.files.get("/var/heel/master.key")?.text).toBe("old key");
    expect(machine.files.get("/var/heel/master.key")?.uid).toBe(450);
    expect(machine.files.get("/var/heel/heel.db")?.mode).toBe(0o600);
    expect(machine.files.get("/var/heel/heel.yaml")?.text).toContain(
      "config: /var/heel/cloudflared.yml",
    );
    expect(machine.files.get("/var/heel/cloudflared.yml")?.text).toContain(
      '"/var/heel/cloudflared/heel-abc.json"',
    );
    expect(machine.ran("init")).toBe(false);
    expect(machine.ran("/bin/rm -rf -- /Users/avi/.heel")).toBe(true);
    expect(machine.files.has("/Users/avi/.heel/master.key")).toBe(false);
    expect(result.stdout).toContain("✓ Your heel in /Users/avi/.heel wasn't running");
    expect(result.stdout).toContain("✓ Pointed heel.yaml and cloudflared.yml at /var/heel");
    expect(result.stdout).toContain("✓ Deleted /Users/avi/.heel (rm, not the Trash)");
    expect(result.stdout).toContain("heel status)");
    // The copy was made, rewritten and locked before heel was started.
    const order = ["/bin/cp -R", "chmod -R go-rwx", "bootstrap"].map((c) =>
      machine.calls.findIndex((call) => call.join(" ").includes(c)),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("asks before deleting, and warns loudly when the old copy stays", async () => {
    const machine = withOldHeel();
    let asked = "";
    const result = await install([], machine.system(), async (question) => {
      asked = question;
      return keepOldCopy(question);
    });
    expect(result.code).toBe(EXIT.ok);
    expect(asked).toContain("Delete /Users/avi/.heel now?");
    expect(machine.ran("/bin/rm -rf -- /Users/avi/.heel")).toBe(false);
    expect(machine.files.get("/Users/avi/.heel/master.key")?.text).toBe("old key");
    expect(result.stdout).toContain("! /Users/avi/.heel is still there.");
    expect(result.stdout).toContain("Your agents can read its master.key");
  });

  it("deletes nothing when the new heel doesn't answer, and says the old one is untouched", async () => {
    const machine = withOldHeel();
    machine.answers = false;
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("heel didn't answer as _heel");
    expect(result.stderr).toContain("Nothing old was deleted");
    expect(result.stderr).toContain("Your heel in /Users/avi/.heel is untouched");
    expect(machine.ran("/bin/rm -rf -- /Users/avi/.heel")).toBe(false);
    expect(machine.files.get("/Users/avi/.heel/master.key")?.text).toBe("old key");
  });

  it("on a rerun after a kept copy, only offers the delete again", async () => {
    const machine = withOldHeel();
    await install([], machine.system(), keepOldCopy);
    const plan = planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
    expect(ids(plan)).toEqual(["stop-old"]);
    expect(plan.ok && plan.mode).toBe("leftover");
    expect(plan.ok && plan.cleanup?.path).toBe("/Users/avi/.heel");
  });

  it("puts nothing in /var/heel when the move stops partway, so a rerun moves it again instead of deleting ~/.heel", async () => {
    const machine = withOldHeel();
    // After the copy, before it's _heel's: the old way, master.key was already in /var/heel.
    machine.failOn = "chown -R -h _heel:_heel /var/heel.incoming";
    const failed = await install(["--yes"], machine.system());
    expect(failed.code).toBe(EXIT.failed);
    expect(machine.files.has("/var/heel/master.key")).toBe(false);
    machine.failOn = null;
    const again = await install(["--yes"], machine.system());
    expect(again.code).toBe(EXIT.ok);
    expect(again.stdout).toContain("✓ Copied /Users/avi/.heel to /var/heel");
    expect(machine.files.get("/var/heel/heel.db")).toMatchObject({ text: "db", uid: 450 });
    expect(machine.files.has("/Users/avi/.heel/master.key")).toBe(false);
  });

  it("refuses to move a symlink, which would point heel's user at files your agents can change", async () => {
    const machine = withOldHeel();
    machine.link("/Users/avi/.heel/rules");
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("doesn't move symlinks");
    expect(result.stderr).toContain("/Users/avi/.heel/rules");
    expect(machine.files.has("/var/heel/master.key")).toBe(false);
    expect(machine.files.get("/Users/avi/.heel/master.key")?.text).toBe("old key");
    expect(machine.ran("bootstrap")).toBe(false);
  });

  it("leaves two different heels alone, and says why", async () => {
    const machine = withOldHeel();
    await install(["--yes"], machine.system());
    machine.dir("/Users/avi/.heel", 501, 0o700);
    machine.file("/Users/avi/.heel/master.key", "another key", 501);
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.ok);
    expect(result.stdout).toContain("holds a different heel than /var/heel");
    expect(machine.files.get("/Users/avi/.heel/master.key")?.text).toBe("another key");
  });
});
