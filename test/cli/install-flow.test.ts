import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { LINUX, MACOS } from "../../src/cli/install/layout.ts";
import { planInstall } from "../../src/cli/install/plan.ts";
import { probeInstall } from "../../src/cli/install/probe.ts";
import { HEEL_VERSION } from "../../src/version.ts";
import { CLOUDFLARED_TEXT, cloudflaredRelease, FakeMachine } from "./fake-machine.ts";
import { ids, install } from "./install-helpers.ts";

const OPTIONS = {
  layout: MACOS,
  version: HEEL_VERSION,
  arch: "arm64",
  approveFrom: null,
  hostname: null,
  agentHostname: null,
};

describe("sudo heel install on a Mac with no heel yet", () => {
  it("plans every step in order: accounts, home, Node, heel, the launcher, init, then the LaunchDaemon", async () => {
    const machine = new FakeMachine();
    const plan = planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
    expect(ids(plan)).toEqual([
      "group",
      "user",
      "home",
      "node",
      "heel",
      "own-install",
      "launcher",
      "init",
      "service-file",
      "start",
    ]);
  });

  it("only reads while it looks: dscl reads and launchctl print, nothing else", async () => {
    const machine = new FakeMachine();
    await probeInstall(machine.system(), MACOS, "avi");
    expect(machine.calls.filter((call) => !/dscl|launchctl$/.test(call[0] ?? ""))).toEqual([]);
    expect(
      machine.calls.every((call) =>
        ["-read", "-list", "print"].some((verb) => call.includes(verb)),
      ),
    ).toBe(true);
  });

  it("installs, starts heel as _heel, and ends with the checks and the passkey step", async () => {
    const machine = new FakeMachine();
    const result = await install(["--yes"], machine.system());
    expect(result.stderr).toBe("");
    expect(result.code).toBe(EXIT.ok);
    expect(machine.ran("dseditgroup -o create -i 450 -r heel _heel")).toBe(true);
    expect(
      machine.ran("sysadminctl -addUser _heel -fullName heel -UID 450 -GID 450 -roleAccount"),
    ).toBe(true);
    expect(machine.files.get("/opt/heel/lib/node_modules/useheel/package.json")).toMatchObject({
      text: JSON.stringify({ version: HEEL_VERSION }),
      uid: 0,
    });
    expect(machine.ran("init --yes --approve-from this-computer")).toBe(true);
    expect(machine.ran("plutil -lint /Library/LaunchDaemons/dev.useheel.heel.plist")).toBe(true);
    expect(machine.ran("bootstrap system /Library/LaunchDaemons/dev.useheel.heel.plist")).toBe(
      true,
    );
    const init = machine.calls.find((call) => call.includes("init")) ?? [];
    expect(init.slice(0, 5)).toEqual([
      "/usr/bin/sudo",
      "-u",
      "_heel",
      "/usr/bin/env",
      "HEEL_HOME=/var/heel",
    ]);
    expect(init).toContain("HOME=/var/heel");
    expect(machine.files.get("/opt/heel/bin/node")?.uid).toBe(0);
    expect(machine.files.get("/var/heel")?.mode).toBe(0o700);
    expect(result.stdout).toContain("✓ Created the _heel user (UID 450)");
    expect(result.stdout).toContain("✓ Runs as _heel");
    expect(result.stdout).toContain("✓ Your user can't read /var/heel, so neither can your agents");
    expect(result.stdout).toContain("Approve at  http://localhost:7301");
    expect(result.stdout).toContain("heel user enroll owner");
    expect(result.stdout).toContain("heel agent add claude-code --client claude-code");
  });

  it("finds everything there on a rerun, changes nothing and says so", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    const plan = planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
    expect(ids(plan)).toEqual([]);
    const again = await install(["--yes"], machine.system());
    expect(again.code).toBe(EXIT.ok);
    expect(again.stdout.split("\n")[0]).toBe(
      `✓ heel ${HEEL_VERSION} is up to date. Nothing changed.`,
    );
    expect(again.stdout).not.toContain("(already there)");
  });

  it("moves to the running version, and says it changed", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    machine.file("/opt/heel/lib/node_modules/useheel/package.json", '{"version":"0.0.1"}', 0);
    const again = await install(["--yes"], machine.system());
    // Moving, making /opt/heel root's and restarting are one change: one line.
    expect(again.stdout.split("\n")[0]).toBe(`✓ Updated heel from 0.0.1 to ${HEEL_VERSION}.`);
    expect(again.stdout).not.toContain("Moved heel");
    expect(again.stdout).not.toContain("Restarted heel");
    expect(again.stdout).not.toContain("(already there)");
    expect(again.stdout).not.toContain("Approve at");
  });

  it("reinstalls Node an agent could have replaced", async () => {
    const machine = new FakeMachine();
    await install(["--yes"], machine.system());
    (machine.files.get("/opt/heel/bin/node") as { uid: number }).uid = 501;
    const plan = planInstall(await probeInstall(machine.system(), MACOS, "avi"), OPTIONS);
    expect(ids(plan)).toEqual(["node", "heel", "own-install", "start"]);
  });

  it("stops at the first step that fails, and runs nothing after it", async () => {
    const machine = new FakeMachine();
    machine.failOn = "sysadminctl";
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stdout).toContain("✓ Created the _heel group (GID 450)");
    expect(result.stdout).toContain("✗ Created the _heel user");
    expect(result.stderr).toContain("it broke");
    expect(machine.ran("tar")).toBe(false);
    expect(machine.ran("bootstrap")).toBe(false);
  });

  it("unpacks nothing when the download doesn't match nodejs.org's SHA-256", async () => {
    const machine = new FakeMachine();
    machine.sums = `${"f".repeat(64)}  node-v26.14.0-darwin-arm64.tar.gz\n`;
    const result = await install(["--yes"], machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("doesn't match nodejs.org's SHA-256");
    expect(machine.ran("/usr/bin/tar")).toBe(false);
    expect(machine.files.has("/tmp/heel-install-1")).toBe(false);
  });
});

describe("sudo heel install with Cloudflare", () => {
  const flags = ["--yes", "--approve-from", "cloudflare", "--hostname", "heel.example.com"];

  it("signs heel's user in to Cloudflare when you have no cloudflared login, with its output on screen", async () => {
    const machine = new FakeMachine();
    const result = await install(flags, machine.system());
    expect(result.code).toBe(EXIT.ok);
    expect(machine.interactive).toEqual([
      "/usr/bin/sudo -u _heel /usr/bin/env HOME=/var/heel /opt/heel/bin/cloudflared tunnel login",
    ]);
    expect(machine.files.get("/var/heel/.cloudflared/cert.pem")?.uid).toBe(450);
    expect(machine.files.has("/Users/avi/.cloudflared/cert.pem")).toBe(false);
    expect(result.stdout).toContain(
      "→ Sign in to Cloudflare: open the link cloudflared prints below, then pick the domain heel.example.com is on.",
    );
    expect(result.stdout).toContain("✓ Signed _heel in to Cloudflare, for heel init");
    const login = machine.calls.findIndex((call) => call.includes("login"));
    const init = machine.calls.findIndex((call) => call.includes("init"));
    expect(login).toBeGreaterThan(machine.calls.findIndex((call) => call.includes("-xzf")));
    expect(login).toBeLessThan(init);
  });

  it("stops before heel init when the Cloudflare sign-in isn't finished", async () => {
    const machine = new FakeMachine();
    machine.signsIn = false;
    const result = await install(flags, machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stdout).toContain("✗ Signed _heel in to Cloudflare");
    expect(machine.ran("init --yes")).toBe(false);
    expect(machine.ran("bootstrap")).toBe(false);
  });

  it("gives _heel a copy of your login and a cloudflared it downloaded, then runs init with the hostname", async () => {
    const machine = new FakeMachine();
    machine.file("/Users/avi/.cloudflared/cert.pem", "cert", 501);
    const result = await install(flags, machine.system());
    expect(result.code).toBe(EXIT.ok);
    expect(machine.files.get("/opt/heel/bin/cloudflared")).toMatchObject({
      text: CLOUDFLARED_TEXT,
      uid: 0,
      mode: 0o755,
    });
    expect(machine.ran("tar -xzf /tmp/heel-install-1/cloudflared-darwin-arm64.tgz")).toBe(true);
    expect(result.stdout).toContain("✓ Downloaded cloudflared from Cloudflare's GitHub releases");
    expect(machine.files.get("/var/heel/.cloudflared/cert.pem")?.uid).toBe(450);
    expect(machine.ran("init --yes --approve-from cloudflare --hostname heel.example.com")).toBe(
      true,
    );
  });

  it("gives init the agents' address too, for agents on other computers", async () => {
    const machine = new FakeMachine();
    machine.file("/Users/avi/.cloudflared/cert.pem", "cert", 501);
    const result = await install(
      [...flags, "--agent-hostname", "Heel-Agents.example.com"],
      machine.system(),
    );
    expect(result.code).toBe(EXIT.ok);
    expect(
      machine.ran("--hostname heel.example.com --agent-hostname heel-agents.example.com"),
    ).toBe(true);
  });

  it("installs no cloudflared that doesn't match GitHub's SHA-256", async () => {
    const machine = new FakeMachine();
    machine.file("/Users/avi/.cloudflared/cert.pem", "cert", 501);
    machine.cloudflared = cloudflaredRelease(`sha256:${"f".repeat(64)}`);
    const result = await install(flags, machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("doesn't match the SHA-256 GitHub lists");
    expect(machine.files.has("/opt/heel/bin/cloudflared")).toBe(false);
    expect(machine.files.has("/tmp/heel-install-1")).toBe(false);
  });

  it("fails closed when GitHub can't be reached", async () => {
    const machine = new FakeMachine();
    machine.file("/Users/avi/.cloudflared/cert.pem", "cert", 501);
    machine.cloudflared = null;
    const result = await install(flags, machine.system());
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("github.com");
    expect(machine.ran("bootstrap")).toBe(false);
  });
});

describe("sudo heel install on Linux", () => {
  it("makes a heel system user, /var/lib/heel and a systemd unit", async () => {
    const machine = new FakeMachine("linux");
    machine.sums = machine.sums.replace("darwin-arm64", "linux-arm64");
    const plan = planInstall(await probeInstall(machine.system(), LINUX, "avi"), {
      ...OPTIONS,
      layout: LINUX,
    });
    expect(ids(plan)).toEqual([
      "group",
      "user",
      "home",
      "node",
      "heel",
      "own-install",
      "launcher",
      "init",
      "service-file",
      "start",
    ]);
    const result = await install(["--yes"], machine.system());
    expect(result.stderr).toBe("");
    expect(machine.files.get("/usr/local/bin/heel")?.text).toContain("exec /opt/heel/bin/node");
    expect(machine.ran("chown root:root /usr/local/bin/heel.incoming")).toBe(true);
    expect(
      machine.ran(
        "useradd --system --gid heel --home-dir /var/lib/heel --no-create-home --shell /usr/sbin/nologin heel",
      ),
    ).toBe(true);
    expect(machine.ran("chown -R -h root:root /opt/heel")).toBe(true);
    const unit = machine.files.get("/etc/systemd/system/heel.service")?.text ?? "";
    expect(unit).toContain("ExecStart=/opt/heel/bin/node /opt/heel/bin/heel serve");
    // heel binds its admin socket in /run/heel, which only systemd can make for it (#415).
    expect(unit).toContain("RuntimeDirectory=heel\nRuntimeDirectoryMode=0700\n");
    expect(machine.ran("systemctl enable --now heel")).toBe(true);
    expect(result.stdout).toContain("✓ Runs as heel");
  });
});
