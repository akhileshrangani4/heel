import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import type { AdminRequest } from "../../src/admin/protocol.ts";
import { heelRunStatus } from "../../src/cli/commands/status.ts";
import { SAME_USER_WARNING } from "../../src/runner/console-user.ts";
import type { SandboxProbe } from "../../src/runner/index.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { testStore } from "../helpers/store.ts";

const STDIO = {
  command: "/usr/bin/node",
  args: ["server.js"],
  egress: [],
  credentialEnv: null,
  mounts: [],
};
const CONNECT_STDIO: AdminRequest = {
  method: "account.connect",
  params: { provider: "mcp", alias: "notes", stdio: STDIO },
};
const CONNECT_CLI: AdminRequest = {
  method: "account.connect",
  params: {
    provider: "cli",
    alias: "gh",
    cli: { command: "gh", bin: "/usr/bin/true", egress: [], credentialEnv: null },
  },
};
const WINDOWS: SandboxProbe = {
  ok: false,
  code: "unsupported_platform",
  message: "the sandbox needs Linux or macOS; this host is win32",
};
/** What the probe says on a Mac whose heel holds a secret in its environment. */
const MAC_SECRET: SandboxProbe = {
  ok: false,
  code: "secret_in_environment",
  message:
    "on macOS any program of heel's user can read heel's environment, so the sandbox stays off while it holds a secret: HEEL_MASTER_KEY (use vault.key_file). Put each in the file setting named and unset the variable.",
};

function handler(sandbox: (() => SandboxProbe | null) | undefined, vault = true) {
  const t = testStore();
  let opened: Vault | null = null;
  if (vault) opened = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  return createAdminHandler({
    db: t.db,
    orgId: t.orgId,
    vault: opened,
    version: "test",
    publicUrl: new URL("https://heel.example.com"),
    ...(sandbox !== undefined && { sandbox }),
  });
}

describe("connecting what needs the sandbox", () => {
  it.each([
    ["a CLI", CONNECT_CLI],
    ["a local MCP server", CONNECT_STDIO],
  ])("refuses %s where the sandbox can't run, with why and where to go", (_, request) => {
    const answer = handler(() => WINDOWS)(request);
    expect(answer).toMatchObject({
      ok: false,
      error: {
        code: "invalid",
        message: expect.stringMatching(
          /needs Linux or macOS; this host is win32\. Run heel on .*Docker/,
        ),
      },
    });
  });

  it("on a Mac with a secret in heel's environment, gives that fix and doesn't send the user to macOS", () => {
    const message = `this needs heel's sandbox, which can't run here: ${MAC_SECRET.message}`;
    expect(handler(() => MAC_SECRET)(CONNECT_CLI)).toEqual({
      ok: false,
      error: { code: "invalid", message },
    });
    expect(message).not.toMatch(/Run heel on|\.\./);
  });

  it("refuses until the probe has answered, and says to try again", () => {
    expect(handler(() => null)(CONNECT_STDIO)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("try again once heel has started") },
    });
  });

  it("connects once the sandbox runs", () => {
    const ready: SandboxProbe = { ok: true, host: {} as never };
    expect(handler(() => ready)(CONNECT_STDIO)).toMatchObject({ ok: true });
  });

  it("leaves accounts that don't need the sandbox alone", () => {
    const answer = handler(() => WINDOWS)({
      method: "account.connect",
      params: { provider: "mcp", alias: "remote", url: "https://mcp.example.com/mcp" },
    });
    expect(answer).toMatchObject({ ok: true });
  });
});

describe("ping and heel status", () => {
  it("says whether heel run can work on this host, without the host's paths", () => {
    const ping = (sandbox: () => SandboxProbe | null, vault = true) =>
      handler(sandbox, vault)({ method: "ping" });
    expect(ping(() => WINDOWS)).toMatchObject({
      ok: true,
      result: {
        sandbox: { state: "unavailable", reason: WINDOWS.message, code: "unsupported_platform" },
      },
    });
    expect(ping(() => null)).toMatchObject({ result: { sandbox: { state: "checking" } } });
    // A closed vault keeps the agent plane down, so there's nothing to probe.
    expect(ping(() => null, false)).toMatchObject({ result: { sandbox: null } });
  });

  it("passes on the probe's warning when heel runs as the Mac's logged-in user", () => {
    const warned: SandboxProbe = { ok: true, host: {} as never, warning: SAME_USER_WARNING };
    expect(handler(() => warned)({ method: "ping" })).toMatchObject({
      result: { sandbox: { state: "ready", warning: SAME_USER_WARNING } },
    });
    expect(heelRunStatus({ state: "ready", warning: SAME_USER_WARNING })).toEqual({
      value: "ready",
      problem: SAME_USER_WARNING,
    });
  });

  it("prints a heel run line next to code mode", () => {
    expect(
      heelRunStatus({ state: "unavailable", reason: WINDOWS.message, code: WINDOWS.code }),
    ).toEqual({
      value: "can't work here",
      problem: `heel run can't work on this host: ${WINDOWS.message}. Run heel on Linux with bubblewrap, on macOS, or in Docker: https://useheel.dev/docs/connect#any-cli-with-heel-run`,
    });
    // A reason that names its own fix: no second period, and no "run heel on macOS" for a Mac.
    expect(
      heelRunStatus({ state: "unavailable", reason: MAC_SECRET.message, code: MAC_SECRET.code }),
    ).toMatchObject({ problem: `heel run can't work on this host: ${MAC_SECRET.message}` });
    // An older heel's ping has no code: just the reason.
    expect(heelRunStatus({ state: "unavailable", reason: "bubblewrap not found" })).toMatchObject({
      problem: "heel run can't work on this host: bubblewrap not found.",
    });
    expect(heelRunStatus({ state: "ready" })).toEqual({ value: "ready", problem: null });
    expect(heelRunStatus({ state: "checking" })?.value).toBe("checking…");
    expect(heelRunStatus(null)).toBeNull();
    expect(heelRunStatus(undefined)).toBeNull();
  });
});
