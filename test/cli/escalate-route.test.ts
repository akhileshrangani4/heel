import { describe, expect, it } from "vitest";
import { untrustedPath } from "../../src/cli/escalate/host.ts";
import { route, SIDES } from "../../src/cli/escalate/route.ts";
import { absolutePaths } from "../../src/cli/escalate/sudo.ts";
import { LINUX, MACOS } from "../../src/cli/install/layout.ts";
import { ACCOUNT_COMMANDS } from "../../src/cli/usage-accounts.ts";
import { HEEL_COMMANDS } from "../../src/cli/usage-heel.ts";
import { FakeHost } from "./fake-host.ts";

/** Which heel a command reaches, from what anyone can see without sudo. */

const kind = (argv: string[], env: Record<string, string> = {}, host = new FakeHost()) =>
  route(argv, env, host).kind;

describe("which side a command runs on", () => {
  it("knows every command heel lists, so none reaches heel's user by accident", () => {
    for (const command of [...Object.keys(HEEL_COMMANDS), ...Object.keys(ACCOUNT_COMMANDS)]) {
      expect(SIDES[command], command).toBeDefined();
    }
  });

  it("runs admin commands and plain heel as heel's user, and start through launchd", () => {
    for (const command of ["status", "connect", "user", "agent", "rules", "logs", "stop", "tui"]) {
      expect(kind([command]), command).toBe("admin");
    }
    expect(kind([])).toBe("admin");
    expect(kind(["start"])).toBe("service");
    expect(kind(["restart"])).toBe("service");
  });

  it("keeps the agent's side, install, update, serve, help and unknown commands here", () => {
    for (const argv of [
      ["run", "--", "gh", "pr", "list"],
      ["install"],
      ["update"],
      ["serve"],
      ["help", "status"],
      ["--version"],
      ["status", "--help"],
      ["frob"],
    ]) {
      expect(kind(argv), argv.join(" ")).toBe("here");
    }
  });

  it("stays here as heel's own user, in a container, or with another heel named", () => {
    const own = new FakeHost();
    own.uid = 450;
    expect(kind(["status"], {}, own)).toBe("here");
    expect(kind(["status"], { HEEL_CONTAINER: "1" })).toBe("here");
    expect(kind(["status"], { HEEL_HOME: "/tmp/dev-heel" })).toBe("here");
    expect(kind(["status"], { HEEL_CONFIG: "/etc/heel/heel.yaml" })).toBe("here");
    expect(kind(["status"], { HEEL_HOME: "/var/heel" })).toBe("admin");
  });

  it("reaches heel's user from root too, and finds a heel by its home or its service file", () => {
    const root = new FakeHost();
    root.uid = 0;
    expect(kind(["status"], {}, root)).toBe("admin");
    const none = new FakeHost();
    none.files.delete("/var/heel");
    expect(kind(["status"], {}, none)).toBe("here");
    none.file(MACOS.service.path, 0, 0o644);
    expect(kind(["status"], {}, none)).toBe("admin");
    const linux = new FakeHost("linux");
    expect(route(["status"], {}, linux)).toEqual({
      kind: "admin",
      system: { layout: LINUX, homeUid: 450 },
    });
  });
});

describe("the heel heel's user runs", () => {
  it("I-82: is trusted only when it, its real path and every folder above both are root's alone", () => {
    expect(untrustedPath(new FakeHost(), MACOS)).toBeNull();
    const cases: [string, (host: FakeHost) => void][] = [
      ["/opt/heel/bin/node", (h) => h.file("/opt/heel/bin/node", 501)],
      ["/opt/heel/bin", (h) => h.dir("/opt/heel/bin", 0, 0o775)],
      ["/opt", (h) => h.dir("/opt", 501)],
      [
        "/opt/heel/lib/node_modules/useheel/bin/heel.js",
        (h) => h.file("/opt/heel/lib/node_modules/useheel/bin/heel.js", 0, 0o666),
      ],
      ["/opt/heel/bin/node", (h) => h.files.delete("/opt/heel/bin/node")],
    ];
    for (const [path, change] of cases) {
      const host = new FakeHost();
      change(host);
      expect(untrustedPath(host, MACOS), path).toBe(path);
    }
  });

  it("I-82: follows npm's link to where heel really is, and refuses a link that leaves root's folders", () => {
    const host = new FakeHost();
    host.dir("/Users/avi/.nvm", 501);
    host.file("/Users/avi/.nvm/heel.js", 501);
    const link = host.files.get("/opt/heel/bin/heel");
    if (link !== undefined) link.real = "/Users/avi/.nvm/heel.js";
    expect(untrustedPath(host, MACOS)).toBe("/Users/avi/.nvm/heel.js");
  });
});

describe("paths a command reads, from heel's user's /", () => {
  it("are made absolute against where the person typed them, and nothing else is", () => {
    const cwd = "/Users/avi/code";
    expect(absolutePaths(["rules", "test", "cases.yaml", "--user", "sam"], cwd)).toEqual([
      "rules",
      "test",
      "/Users/avi/code/cases.yaml",
      "--user",
      "sam",
    ]);
    expect(absolutePaths(["rules", "test", "--user", "sam", "c.yaml"], cwd)[4]).toBe(
      "/Users/avi/code/c.yaml",
    );
    expect(absolutePaths(["status", "--config=heel.yaml"], cwd)).toEqual([
      "status",
      "--config=/Users/avi/code/heel.yaml",
    ]);
    expect(absolutePaths(["connect", "http", "--openapi", "api.json", "--as", "x"], cwd)).toEqual([
      "connect",
      "http",
      "--openapi",
      "/Users/avi/code/api.json",
      "--as",
      "x",
    ]);
    expect(absolutePaths(["rules", "draft", "--cases", "/abs/c.yaml"], cwd)[3]).toBe("/abs/c.yaml");
    expect(absolutePaths(["agent", "add", "coder"], cwd)).toEqual(["agent", "add", "coder"]);
  });
});
