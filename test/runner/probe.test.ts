import { describe, expect, it } from "vitest";
import { SAME_USER_WARNING, sameUserWarning } from "../../src/runner/console-user.ts";
import { decideSandboxHost, type HostFacts } from "../../src/runner/host.ts";
import { classifyTrial, usernsHint } from "../../src/runner/probe.ts";

const FACTS: HostFacts = {
  realPath: (path) => path,
  platform: "linux",
  arch: "x64",
  isExecutable: (path) => ["/usr/bin/bwrap", "/usr/bin/prlimit", "/opt/bwrap"].includes(path),
  systemDir: (path) => {
    if (path === "/bin") return { path, kind: "symlink", target: "usr/bin" };
    if (path === "/lib64") return { path, kind: "dir" };
    return undefined;
  },
  node: "/usr/bin/node",
  relay: "/opt/heel/src/runner/relay.ts",
};

function messageOf(detection: ReturnType<typeof decideSandboxHost>): string {
  if (detection.ok) return "";
  return detection.message;
}

describe("decideSandboxHost", () => {
  it("finds bwrap and prlimit in their standard places and mirrors the system dirs that exist", () => {
    expect(decideSandboxHost(FACTS)).toEqual({
      ok: true,
      host: {
        kind: "bwrap",
        bwrap: "/usr/bin/bwrap",
        prlimit: "/usr/bin/prlimit",
        node: FACTS.node,
        relay: FACTS.relay,
        arch: "x64",
        systemDirs: [
          { path: "/bin", kind: "symlink", target: "usr/bin" },
          { path: "/lib64", kind: "dir" },
        ],
      },
    });
  });

  it("uses a configured bwrap path", () => {
    const detection = decideSandboxHost(FACTS, { bwrap: "/opt/bwrap" });
    expect(detection.ok && detection.host.kind === "bwrap" && detection.host.bwrap).toBe(
      "/opt/bwrap",
    );
  });

  it("reports a missing bubblewrap, with how to install it", () => {
    const detection = decideSandboxHost({
      ...FACTS,
      isExecutable: (path) => path === "/usr/bin/prlimit",
    });
    expect(detection).toMatchObject({ ok: false, code: "bwrap_missing" });
    expect(messageOf(detection)).toMatch(/install the bubblewrap package/);
  });

  it("reports a configured bwrap that is relative or not there", () => {
    expect(decideSandboxHost(FACTS, { bwrap: "bwrap" })).toMatchObject({ code: "bwrap_missing" });
    expect(decideSandboxHost(FACTS, { bwrap: "/nowhere/bwrap" })).toMatchObject({
      code: "bwrap_missing",
    });
  });

  it("reports a missing prlimit", () => {
    const detection = decideSandboxHost({
      ...FACTS,
      isExecutable: (path) => path === "/usr/bin/bwrap",
    });
    expect(detection).toMatchObject({ ok: false, code: "prlimit_missing" });
  });

  it("uses Seatbelt on macOS and protects heel's home by its real path", () => {
    const detection = decideSandboxHost(
      {
        ...FACTS,
        platform: "darwin",
        arch: "arm64",
        isExecutable: (path) => path === "/usr/bin/sandbox-exec",
        realPath: (path) => path.replace(/^\/var\//, "/private/var/"),
      },
      { protect: ["/var/heel", "/var/heel"] },
    );
    expect(detection).toEqual({
      ok: true,
      host: {
        kind: "seatbelt",
        sandboxExec: "/usr/bin/sandbox-exec",
        node: FACTS.node,
        protect: ["/private/var/heel"],
      },
    });
  });

  it("I-77: protects a database's -wal and -shm beside the file a linked database points at", () => {
    const detection = decideSandboxHost(
      {
        ...FACTS,
        platform: "darwin",
        isExecutable: (path) => path === "/usr/bin/sandbox-exec",
        // heel.db is a link to /data/heel.db; its sidecars don't exist yet.
        realPath: (path) => path.replace(/^\/srv\/heel\.db$/, "/data/heel.db"),
      },
      { protect: ["/srv/heel.db", "/srv/heel.db-wal", "/srv/heel.db-shm", "/srv/heelx/key"] },
    );
    if (!detection.ok || detection.host.kind !== "seatbelt") throw new Error("expected Seatbelt");
    expect(detection.host.protect).toEqual([
      "/data/heel.db",
      "/srv/heel.db-wal",
      "/srv/heel.db-shm",
      "/srv/heelx/key",
      "/data/heel.db-wal",
      "/data/heel.db-shm",
    ]);
  });

  it("refuses a Mac without sandbox-exec", () => {
    expect(
      decideSandboxHost({ ...FACTS, platform: "darwin", isExecutable: () => false }),
    ).toMatchObject({ ok: false, code: "sandbox_exec_missing" });
  });

  it("refuses hosts it has no sandbox for", () => {
    expect(decideSandboxHost({ ...FACTS, platform: "win32" })).toMatchObject({
      code: "unsupported_platform",
    });
    expect(decideSandboxHost({ ...FACTS, arch: "ia32" })).toMatchObject({
      code: "unsupported_platform",
    });
  });
});

describe("sameUserWarning", () => {
  it("warns when heel runs as the user logged in at the Mac, and only then", () => {
    expect(sameUserWarning({ uid: 501, consoleUid: 501 })).toBe(SAME_USER_WARNING);
    expect(SAME_USER_WARNING).toMatch(/its own macOS user/);
    // heel's own user, nobody logged in (root owns the console), or unknown: nothing to say.
    expect(sameUserWarning({ uid: 502, consoleUid: 501 })).toBeUndefined();
    expect(sameUserWarning({ uid: 0, consoleUid: 0 })).toBeUndefined();
    expect(sameUserWarning({ uid: 501, consoleUid: undefined })).toBeUndefined();
  });
});

describe("classifyTrial", () => {
  const noSysctls = {};

  it("passes a trial program that exited 0", () => {
    expect(classifyTrial({ kind: "exited", code: 0 }, "", noSysctls)).toBeUndefined();
  });

  it("reports missing user namespaces from bwrap's own error", () => {
    const failure = classifyTrial(
      {
        kind: "sandbox_error",
        detail:
          "bwrap: Creating new namespace failed: nesting depth or /proc/sys/user/max_*_namespaces exceeded (ENOSPC)",
      },
      "",
      noSysctls,
    );
    expect(failure).toMatchObject({ ok: false, code: "userns_unavailable" });
    expect(failure?.message).toMatch(/seccomp profile must allow unshare/);
  });

  it("names the sysctl that turned user namespaces off", () => {
    const failure = classifyTrial(
      { kind: "sandbox_error", detail: "bwrap: setting up uid map: Permission denied" },
      "",
      { maxUserNamespaces: 0 },
    );
    expect(failure).toMatchObject({ code: "userns_unavailable" });
    expect(failure?.message).toMatch(/user\.max_user_namespaces is 0/);
  });

  it("reports any other sandbox error as is", () => {
    expect(
      classifyTrial(
        { kind: "sandbox_error", detail: "bwrap: Can't mount proc on /newroot/proc" },
        "",
        noSysctls,
      ),
    ).toEqual({
      ok: false,
      code: "sandbox_failed",
      message: "bwrap: Can't mount proc on /newroot/proc",
    });
  });

  it("reports a trial that ran but failed, with its first stderr line", () => {
    expect(
      classifyTrial({ kind: "exited", code: 127 }, "prlimit: failed\nmore\n", noSysctls),
    ).toEqual({
      ok: false,
      code: "sandbox_failed",
      message: "the trial program exited with status 127: prlimit: failed",
    });
  });

  it("reports a trial that hit a limit or was aborted", () => {
    expect(classifyTrial({ kind: "limit", limit: "time" }, "", noSysctls)).toMatchObject({
      code: "sandbox_failed",
      message: "the trial passed the time limit",
    });
    expect(classifyTrial({ kind: "aborted" }, "", noSysctls)).toMatchObject({
      code: "sandbox_failed",
    });
  });
});

describe("usernsHint", () => {
  it("names the first switch that explains the failure", () => {
    expect(usernsHint({ maxUserNamespaces: 0, apparmorRestrict: 1 })).toMatch(
      /max_user_namespaces/,
    );
    expect(usernsHint({ unprivilegedUsernsClone: 0 })).toMatch(/unprivileged_userns_clone/);
    expect(usernsHint({ maxUserNamespaces: 1000, apparmorRestrict: 1 })).toMatch(/apparmor/);
  });

  it("has nothing to say when every switch allows user namespaces", () => {
    expect(
      usernsHint({ maxUserNamespaces: 1000, unprivilegedUsernsClone: 1, apparmorRestrict: 0 }),
    ).toBeUndefined();
    expect(usernsHint({})).toBeUndefined();
  });
});
