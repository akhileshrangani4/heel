import { describe, expect, it } from "vitest";
import { EXIT } from "../../src/cli/common.ts";
import { realHost } from "../../src/cli/escalate/real-host.ts";
import { main } from "../../src/cli/main.ts";
import { childOf, FakeHost, personIo } from "./fake-host.ts";

/**
 * The person's `heel` where `sudo heel install` set heel up: admin commands
 * run again as heel's user, through sudo, and nothing of the person's
 * environment or programs comes along.
 */

/** `-k`: sudo asks every time and leaves no cached login another program on this terminal could use. */
const ASK = ["-k", "-p", "[heel] password for %p: "];
const SUDO_PREFIX = [...ASK, "-u", "_heel", "--", "/usr/bin/env", "-i"];

describe("an admin command, typed by the person", () => {
  it("I-82: runs root's Node and heel as heel's user, with heel's home and none of the person's environment", async () => {
    const host = new FakeHost();
    host.code = 3;
    const { io } = personIo(host, {
      env: {
        PATH: "/Users/avi/.nvm/bin:/usr/bin",
        NODE_OPTIONS: "--require /tmp/agent.js",
        HOME: "/Users/avi",
        TERM: "xterm-256color",
        LANG: "en_US.UTF-8",
        NO_COLOR: "$(touch /tmp/x)",
        CLAUDE_CONFIG_DIR: "/Users/avi/.claude",
      },
    });
    const code = await main(["status"], io);
    expect(code).toBe(3);
    expect(host.calls).toEqual([
      {
        command: "/usr/bin/sudo",
        args: [
          ...SUDO_PREFIX,
          "HEEL_HOME=/var/heel",
          "HOME=/var/heel",
          "PATH=/opt/heel/bin:/usr/bin:/bin",
          "TERM=xterm-256color",
          "LANG=en_US.UTF-8",
          "/opt/heel/bin/node",
          "/opt/heel/lib/node_modules/useheel/bin/heel.js",
          "status",
        ],
        capture: false,
      },
    ]);
  });

  it("I-82: sends sudo from /, with only system folders on PATH and nothing else of the caller's", async () => {
    const host = realHost({ PATH: "/Users/avi/.nvm/bin", NODE_OPTIONS: "--inspect", TERM: "dumb" });
    const where = await host.run("/bin/pwd", [], { capture: true });
    expect(where).toEqual({ code: 0, stdout: "/\n" });
    const env = await host.run("/usr/bin/env", [], { capture: true });
    expect(env.stdout.trim().split("\n").sort()).toEqual([
      "PATH=/usr/bin:/bin:/usr/sbin:/sbin",
      "TERM=dumb",
    ]);
  });

  it("I-82: refuses, and runs nothing, when the install isn't root's alone", async () => {
    const host = new FakeHost();
    host.file("/opt/heel/bin/node", 501);
    const { io, out } = personIo(host);
    expect(await main(["status"], io)).toBe(EXIT.failed);
    expect(out.stderr).toContain("/opt/heel/bin/node isn't root's alone");
    expect(out.stderr).toContain("sudo heel install");
    expect(host.calls).toEqual([]);
  });

  it("passes the person's arguments along as typed, with paths made absolute", async () => {
    const host = new FakeHost();
    const { io } = personIo(host);
    await main(["--no-color", "rules", "test", "cases.yaml"], io);
    expect(childOf(host.calls[0]?.args ?? []).argv).toEqual([
      "--no-color",
      "rules",
      "test",
      "/Users/avi/code/cases.yaml",
    ]);
  });

  it("refuses a file heel's user couldn't open, before asking for the password", async () => {
    const host = new FakeHost();
    host.dir("/Users", 0);
    host.dir("/Users/avi", 501, 0o750);
    host.dir("/Users/avi/code", 501);
    host.file("/Users/avi/code/cases.yaml", 501, 0o644);
    const { io, out } = personIo(host);
    expect(await main(["rules", "test", "cases.yaml"], io)).toBe(EXIT.failed);
    expect(out.stderr).toContain(
      "heel runs as _heel, which can't read /Users/avi/code/cases.yaml: /Users/avi is closed to other users",
    );
    expect(host.calls).toEqual([]);
  });

  it("without a terminal for the password, says to run it in one, and runs nothing", async () => {
    const host = new FakeHost();
    host.hasTerminal = false;
    const { io, out } = personIo(host);
    expect(await main(["user", "enroll", "owner"], io)).toBe(EXIT.failed);
    expect(out.stderr).toContain("Run it in your own terminal: heel user enroll owner");
    expect(host.calls).toEqual([]);
  });

  it("as root, needs no terminal: sudo asks root for nothing", async () => {
    const host = new FakeHost();
    host.uid = 0;
    host.hasTerminal = false;
    const { io } = personIo(host);
    expect(await main(["status"], io)).toBe(EXIT.ok);
    expect(host.calls[0]?.args.slice(3, 5)).toEqual(["-u", "_heel"]);
  });

  it("says when there's no sudo to reach heel's user with", async () => {
    const host = new FakeHost();
    host.code = 127;
    const { io, out } = personIo(host);
    expect(await main(["status"], io)).toBe(EXIT.failed);
    expect(out.stderr).toContain("heel runs as _heel, and reaching it needs /usr/bin/sudo");
  });
});

describe("plain heel, where heel runs as its own user", () => {
  it("shows heel's own screen, as heel's user", async () => {
    const host = new FakeHost();
    const { io } = personIo(host);
    await main([], io);
    expect(childOf(host.calls[0]?.args ?? []).argv).toEqual([]);
  });

  it("says where heel runs when it can't ask for the password, and never to set heel up", async () => {
    const host = new FakeHost();
    host.hasTerminal = false;
    const { io, out } = personIo(host);
    expect(await main([], io)).toBe(EXIT.ok);
    expect(out.stdout).toContain("runs as _heel, from /var/heel");
    expect(out.stdout).toContain("run them in your own terminal");
    expect(out.stdout).toContain("heel status");
    expect(out.stdout).not.toContain("heel init");
    expect(out.stdout).not.toContain("not set up");
    expect(host.calls).toEqual([]);
  });

  it("names a HEEL_HOME with no heel in it, instead of offering to set one up there", async () => {
    const host = new FakeHost();
    const { io, out } = personIo(host, { env: { HEEL_HOME: "/Users/avi/.heel-gone" } });
    expect(await main([], io)).toBe(EXIT.ok);
    expect(out.stdout).toContain("HEEL_HOME names /Users/avi/.heel-gone, which has no heel");
    expect(out.stdout).not.toContain("heel init");
    expect(host.calls).toEqual([]);
  });
});

describe("heel start and restart, where launchd or systemd runs heel", () => {
  it("asks launchd to start heel, and restart kicks it", async () => {
    const host = new FakeHost();
    const { io, out } = personIo(host);
    expect(await main(["start"], io)).toBe(EXIT.ok);
    expect(out.stdout).toContain("Asked launchd to start heel, as _heel");
    await main(["restart"], io);
    expect(host.calls.map((c) => c.args.slice(ASK.length))).toEqual([
      ["--", "/bin/launchctl", "kickstart", "system/dev.useheel.heel"],
      ["--", "/bin/launchctl", "kickstart", "-k", "system/dev.useheel.heel"],
    ]);
  });

  it("asks systemd on Linux, and takes no flags, since the unit starts heel as it is", async () => {
    const host = new FakeHost("linux");
    const { io, out } = personIo(host);
    await main(["restart"], io);
    expect(host.calls[0]?.args.slice(ASK.length)).toEqual([
      "--",
      "/bin/systemctl",
      "restart",
      "heel",
    ]);
    expect(await main(["start", "--watch"], io)).toBe(EXIT.usage);
    expect(out.stderr).toContain("heel start takes no flags here");
    expect(host.calls).toHaveLength(1);
  });
});
