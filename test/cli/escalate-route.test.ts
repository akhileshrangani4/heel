import { describe, expect, it } from "vitest";
import { closedToOthers, trustedBinaries } from "../../src/cli/escalate/host.ts";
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

describe("another heel named by a flag", () => {
  it("runs here when --config or --home names a place outside heel's home, in either form", () => {
    expect(kind(["status", "--config", "/Users/avi/.heel/heel.yaml"])).toBe("here");
    expect(kind(["status", "--config=/tmp/x.yaml"])).toBe("here");
    expect(kind(["init", "--home", "/Users/avi/dev-heel"])).toBe("here");
    expect(kind(["rules", "check", "--config", "heel.yaml"])).toBe("here");
    expect(kind(["status", "--config", "/var/heel/heel.yaml"])).toBe("admin");
    expect(kind(["init", "--home=/var/heel"])).toBe("admin");
  });
});

/** The real paths of the install's Node and heel, or why heel won't run them as its user. */
const checked = (change: (host: FakeHost) => void = () => {}) => {
  const host = new FakeHost();
  change(host);
  return trustedBinaries(host, MACOS);
};

describe("the heel heel's user runs", () => {
  it("I-82: is the install's own, at the real paths heel checked", () => {
    expect(checked()).toEqual({
      ok: true,
      node: "/opt/heel/bin/node",
      heel: "/opt/heel/lib/node_modules/useheel/bin/heel.js",
    });
  });

  it("I-82: is refused unless each binary, its real path and every folder above both are root's alone", () => {
    const cases: [string, (host: FakeHost) => void][] = [
      ["/opt/heel/bin/node", (h) => h.file("/opt/heel/bin/node", 501)],
      ["/opt/heel/bin", (h) => h.dir("/opt/heel/bin", 0, 0o775)],
      ["/opt", (h) => h.dir("/opt", 501)],
      ["/opt/heel/lib/node_modules", (h) => h.dir("/opt/heel/lib/node_modules", 0, 0o777)],
      [
        "/opt/heel/lib/node_modules/useheel/bin/heel.js",
        (h) => h.file("/opt/heel/lib/node_modules/useheel/bin/heel.js", 0, 0o666),
      ],
    ];
    for (const [path, change] of cases) {
      expect(checked(change), path).toEqual({
        ok: false,
        code: "untrusted",
        message: `${path} isn't root's alone`,
      });
    }
    expect(checked((h) => h.files.delete("/opt/heel/bin/node"))).toMatchObject({
      ok: false,
      code: "missing",
    });
  });

  it("I-82: follows npm's link to where heel really is, and refuses a link that leaves root's folders", () => {
    const moved = checked((h) => {
      h.dir("/Users", 0);
      h.dir("/Users/avi", 501);
      h.dir("/Users/avi/.nvm", 0);
      h.file("/Users/avi/.nvm/heel.js", 0);
      const link = h.files.get("/opt/heel/bin/heel");
      if (link !== undefined) link.real = "/Users/avi/.nvm/heel.js";
    });
    expect(moved).toMatchObject({ ok: false, message: "/Users/avi isn't root's alone" });
  });
});

describe("paths a command reads, from heel's user's /", () => {
  const cwd = "/Users/avi/code";
  const args = (argv: string[]) => absolutePaths(argv, cwd).args;

  it("are made absolute against where the person typed them, and nothing else is", () => {
    expect(absolutePaths(["rules", "test", "cases.yaml", "--user", "sam"], cwd)).toEqual({
      args: ["rules", "test", "/Users/avi/code/cases.yaml", "--user", "sam"],
      paths: ["/Users/avi/code/cases.yaml"],
    });
    expect(args(["rules", "--user", "sam", "test", "c.yaml"])[4]).toBe("/Users/avi/code/c.yaml");
    expect(args(["--no-color", "rules", "test", "c.yaml"])[3]).toBe("/Users/avi/code/c.yaml");
    expect(args(["status", "--config=heel.yaml"])).toEqual([
      "status",
      "--config=/Users/avi/code/heel.yaml",
    ]);
    expect(args(["connect", "http", "--openapi", "api.json", "--as", "x"])).toEqual([
      "connect",
      "http",
      "--openapi",
      "/Users/avi/code/api.json",
      "--as",
      "x",
    ]);
    expect(args(["rules", "draft", "--cases", "/abs/c.yaml"])[3]).toBe("/abs/c.yaml");
    expect(args(["agent", "add", "coder"])).toEqual(["agent", "add", "coder"]);
    expect(args(["rules", "test", "--", "--config", "x"])).toEqual([
      "rules",
      "test",
      "--",
      "--config",
      "x",
    ]);
  });

  it("are checked for whether another user can open them, through every folder above", () => {
    const host = new FakeHost();
    host.dir("/Users", 0);
    host.dir("/Users/avi", 501, 0o750);
    host.dir("/Users/avi/code", 501);
    host.file("/Users/avi/code/c.yaml", 501, 0o644);
    expect(closedToOthers(host, "/Users/avi/code/c.yaml")).toBe("/Users/avi");
    host.dir("/Users/avi", 501, 0o755);
    expect(closedToOthers(host, "/Users/avi/code/c.yaml")).toBeNull();
    host.file("/Users/avi/code/c.yaml", 501, 0o600);
    expect(closedToOthers(host, "/Users/avi/code/c.yaml")).toBe("/Users/avi/code/c.yaml");
    expect(closedToOthers(host, "/Users/avi/code/missing.yaml")).toBeNull();
  });
});
