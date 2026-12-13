import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sudoOwner } from "../../src/cli/commands/install.ts";
import { EXIT } from "../../src/cli/common.ts";
import { launchDaemon, MACOS } from "../../src/cli/install/layout.ts";
import { nodeTarball, rewriteHomePath } from "../../src/cli/install/node.ts";
import { freeRoleId } from "../../src/cli/install/plan-accounts.ts";
import { servesAs } from "../../src/cli/install/screen.ts";
import { dsclValue, listedIds, nodeVersionFromHeader } from "../../src/cli/install/state.ts";
import { FakeMachine } from "./fake-machine.ts";
import { install } from "./install-helpers.ts";

describe("sudo heel install: the pure parts", () => {
  it("writes the LaunchDaemon the docs show, byte for byte", () => {
    const docs = readFileSync(new URL("../../docs/running.md", import.meta.url), "utf8");
    const block = /```xml\n([\s\S]*?)```/.exec(docs)?.[1] ?? "";
    const unindented = block.replace(/^ {3}/gm, "");
    expect(launchDaemon(MACOS)).toBe(unindented);
  });

  it("picks the lowest ID from 450 that no user and no group has", () => {
    expect(freeRoleId({ users: [], groups: [] })).toBe(450);
    expect(freeRoleId({ users: [450, 452], groups: [451] })).toBe(453);
    const all = Array.from({ length: 50 }, (_, i) => 450 + i);
    expect(freeRoleId({ users: all, groups: [] })).toBeNull();
  });

  it("finds this machine's Node tarball and its SHA-256 in SHASUMS256.txt", () => {
    const sha = "a".repeat(64);
    const sums = [
      `${"b".repeat(64)}  node-v26.14.0-darwin-arm64.tar.xz`,
      `${sha}  node-v26.14.0-darwin-arm64.tar.gz`,
      `${"c".repeat(64)}  node-v26.14.0-linux-x64.tar.gz`,
    ].join("\n");
    expect(nodeTarball(sums, "darwin", "arm64")).toEqual({
      file: "node-v26.14.0-darwin-arm64.tar.gz",
      sha256: sha,
    });
    expect(nodeTarball(sums, "linux", "arm64")).toBeNull();
    expect(nodeTarball(`${sha}  node-v25.1.0-darwin-arm64.tar.gz`, "darwin", "arm64")).toBeNull();
  });

  it("points paths into ~/.heel at heel's home, and leaves look-alikes alone", () => {
    const yaml = [
      "tunnel:",
      "  cloudflare:",
      "    config: /Users/avi/.heel/cloudflared.yml",
      'credentials-file: "/Users/avi/.heel/cloudflared/heel-abc.json"',
      "other: /Users/avi/.heel2/x",
      "home: /Users/avi/.heel",
    ].join("\n");
    expect(rewriteHomePath(yaml, "/Users/avi/.heel", "/var/heel")).toBe(
      [
        "tunnel:",
        "  cloudflare:",
        "    config: /var/heel/cloudflared.yml",
        'credentials-file: "/var/heel/cloudflared/heel-abc.json"',
        "other: /Users/avi/.heel2/x",
        "home: /var/heel",
      ].join("\n"),
    );
  });

  it("reads dscl, getent-free ID lists and Node's version header", () => {
    expect(dsclValue("NFSHomeDirectory: /var/heel\nUniqueID: 450", "UniqueID")).toBe("450");
    expect(dsclValue("UniqueID: 450", "PrimaryGroupID")).toBeNull();
    expect(listedIds("_heel 450\nroot 0\nnobody -2\n")).toEqual([450, 0, -2]);
    expect(
      nodeVersionFromHeader("#define NODE_MAJOR_VERSION 26\n#define NODE_MINOR_VERSION 13\n"),
    ).toEqual({ major: 26, minor: 13 });
    expect(nodeVersionFromHeader(null)).toBeNull();
  });

  it("says heel serves as _heel only when every heel serve process is _heel's", () => {
    const line = "/opt/heel/bin/node /opt/heel/bin/heel serve";
    expect(servesAs(`_heel ${line}\n`, MACOS)).toBe(true);
    expect(servesAs(`_heel ${line}\navi ${line}\n`, MACOS)).toBe(false);
    expect(servesAs("avi /usr/bin/vim\n", MACOS)).toBeNull();
  });

  it("takes the owner from SUDO_USER, never root or a name that isn't one", () => {
    expect(sudoOwner({ SUDO_USER: "avi" })).toBe("avi");
    expect(sudoOwner({ SUDO_USER: "root" })).toBeNull();
    expect(sudoOwner({ SUDO_USER: "a b" })).toBeNull();
    expect(sudoOwner({})).toBeNull();
  });
});

describe("sudo heel install: before it changes anything", () => {
  it("refuses without root, with the exact sudo line to run", async () => {
    const machine = new FakeMachine();
    const result = await install(["--yes"], { ...machine.system(), uid: 501 });
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain(
      "sudo /Users/avi/.nvm/versions/node/v26.14.0/bin/node /Users/avi/.nvm/versions/node/v26.14.0/bin/heel install --yes",
    );
    expect(machine.calls).toEqual([]);
  });

  it("refuses where no machine was given, so no test can install for real", async () => {
    const result = await install(["--yes"], undefined);
    expect(result.code).toBe(EXIT.failed);
    expect(result.stderr).toContain("heel install only runs from the heel command");
  });

  it("checks its flags first", async () => {
    const machine = new FakeMachine();
    const tailscale = await install(["--approve-from", "tailscale"], machine.system());
    expect(tailscale.code).toBe(EXIT.usage);
    const bare = await install(["--approve-from", "cloudflare"], machine.system());
    expect(bare.stderr).toContain("needs --hostname");
    const stray = await install(["--hostname", "heel.example.com"], machine.system());
    expect(stray.stderr).toContain("--hostname goes with --approve-from cloudflare");
    const agents = await install(["--agent-hostname", "heel-agents.example.com"], machine.system());
    expect(agents.stderr).toContain("--agent-hostname goes with --approve-from cloudflare");
    expect(machine.calls).toEqual([]);
  });

  it("asks first, and without a terminal needs --yes", async () => {
    const machine = new FakeMachine();
    const noTerminal = await install([], machine.system());
    expect(noTerminal.code).toBe(EXIT.usage);
    const declined = await install([], machine.system(), async () => false);
    expect(declined.stderr).toContain("Nothing was changed.");
    // It looks around first (dscl, launchctl print), but makes and starts nothing.
    expect([...machine.files.keys()]).toEqual(["/Users/avi"]);
    for (const changes of ["sysadminctl", "dseditgroup", "npm", "launchctl bootstrap", "chown"]) {
      expect(machine.ran(changes)).toBe(false);
    }
  });
});
