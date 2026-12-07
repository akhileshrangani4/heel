import { describe, expect, it } from "vitest";
import { isPersonUid, isServiceSid, refuseAsPerson } from "../../src/cli/as-me.ts";
import { EXIT, RefusedError } from "../../src/cli/common.ts";
import { main } from "../../src/cli/main.ts";
import { tempDir } from "../helpers/store.ts";
import { FakeHost, personIo } from "./fake-host.ts";

/**
 * heel doesn't serve as the person's own account, where their agents run
 * too, unless they say --as-me. heel's own user, root and the container
 * image run as before.
 */

/** A Mac with no heel set up as its own user, as `uid`. */
function bareMac(uid = 501): FakeHost {
  const host = new FakeHost();
  host.files.delete("/var/heel");
  host.uid = uid;
  return host;
}

describe("heel serve, start and restart as a person's own account", () => {
  it("I-84: are refused without --as-me, pointing at sudo heel install, before anything starts or stops", async () => {
    for (const command of ["serve", "start", "restart"]) {
      const { io, out } = personIo(bareMac(), { env: { HEEL_HOME: tempDir("heel-asme-") } });
      expect(await main([command], io), command).toBe(EXIT.failed);
      expect(out.stderr).toContain("heel won't run as you: your agents run as you too");
      expect(out.stderr).toContain("sudo heel install");
      expect(out.stderr).toContain(`heel ${command} --as-me`);
      expect(out.stdout).toBe("");
    }
  });

  it("I-84: name the heel that already runs as its own user, when there is one", async () => {
    const host = new FakeHost();
    const { io, out } = personIo(host, { env: { HEEL_HOME: tempDir("heel-asme-") } });
    expect(await main(["serve"], io)).toBe(EXIT.failed);
    expect(out.stderr).toContain("heel already runs as its own user, _heel, from /var/heel");
    expect(host.calls).toEqual([]);
  });

  it("I-84: run as heel's own user, root, a system account, in the container, or with --as-me", () => {
    const allowed: [FakeHost, Record<string, string>, boolean][] = [
      [bareMac(450), {}, false],
      [bareMac(0), {}, false],
      [bareMac(501), { HEEL_CONTAINER: "1" }, false],
      [bareMac(501), {}, true],
    ];
    const linux = new FakeHost("linux");
    linux.uid = 999;
    allowed.push([linux, {}, false]);
    for (const [host, env, asMe] of allowed) {
      const { io } = personIo(host, { env });
      expect(() => refuseAsPerson(io, "serve", asMe), `${host.uid}`).not.toThrow();
    }
    const { io } = personIo(bareMac());
    expect(() => refuseAsPerson(io, "serve", undefined)).toThrow(RefusedError);
  });

  it("I-84: count a person's account by the OS's own lines: 500 up on macOS, 1000 up on Linux", () => {
    expect([499, 500, 501].map((uid) => isPersonUid("darwin", uid))).toEqual([false, true, true]);
    expect([999, 1000].map((uid) => isPersonUid("linux", uid))).toEqual([false, true]);
    expect(isPersonUid("darwin", 0)).toBe(false);
    expect(isPersonUid("win32", 1000)).toBe(false);
  });

  it("I-84: refuse a person's Windows account without --as-me, pointing at heel install", async () => {
    for (const command of ["serve", "start", "restart"]) {
      const host = bareMac();
      host.platform = "win32";
      host.uid = -1;
      host.windowsSid = () => "S-1-5-21-1004336348-1177238915-682003330-1001";
      const { io, out } = personIo(host, { env: { HEEL_HOME: tempDir("heel-asme-win-") } });
      expect(await main([command], io), command).toBe(EXIT.failed);
      expect(out.stderr).toContain(
        "heel install, from a terminal opened with Run as administrator",
      );
      expect(out.stderr).toContain(`heel ${command} --as-me`);
      expect(out.stderr).not.toContain("sudo heel install");
    }
  });

  it("I-84: on Windows, an account heel can't read counts as a person", () => {
    const host = bareMac();
    host.platform = "win32";
    host.uid = -1;
    expect(() => refuseAsPerson(personIo(host).io, "serve", undefined)).toThrow(RefusedError);
    host.windowsSid = () => null;
    expect(() => refuseAsPerson(personIo(host).io, "serve", undefined)).toThrow(RefusedError);
  });

  it("I-84: heel's own service account, SYSTEM and the service accounts serve on Windows", () => {
    const heel = "S-1-5-80-2307598178-4101535963-2471948179-256226450-3810613208";
    for (const sid of [heel, "S-1-5-18", "S-1-5-19", "S-1-5-20"]) {
      const host = bareMac();
      host.platform = "win32";
      host.uid = -1;
      host.windowsSid = () => sid;
      expect(() => refuseAsPerson(personIo(host).io, "serve", undefined), sid).not.toThrow();
    }
    expect(isServiceSid("S-1-5-21-1-2-3-1001")).toBe(false);
    expect(isServiceSid("S-1-5-32-544")).toBe(false);
    expect(isServiceSid(null)).toBe(false);
  });

  it("I-84: run on Windows with --as-me, or in the container", () => {
    const host = bareMac();
    host.platform = "win32";
    host.uid = -1;
    expect(() => refuseAsPerson(personIo(host).io, "serve", true)).not.toThrow();
    const container = personIo(host, { env: { HEEL_CONTAINER: "1" } }).io;
    expect(() => refuseAsPerson(container, "serve", undefined)).not.toThrow();
  });

  it("init tells a person to start their own heel with --as-me", async () => {
    const home = tempDir("heel-asme-");
    const { io, out } = personIo(bareMac(), { env: { HEEL_HOME: home } });
    expect(await main(["init", "--yes", "--approve-from", "this-computer"], io)).toBe(EXIT.ok);
    expect(out.stdout).toContain("heel start --as-me");
  });
});
