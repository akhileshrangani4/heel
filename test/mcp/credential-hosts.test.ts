import { spawn } from "node:child_process";
import { describe, expect, it, onTestFinished } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { type StdioLauncher, UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { findAccount } from "../../src/store/directory.ts";
import { configureAccount } from "../../src/vault/configure.ts";
import { listAccounts } from "../../src/vault/connect.ts";
import { connected } from "../helpers/connect.ts";
import { captureLogger } from "../helpers/log.ts";
import { FIXTURE, STDIO, setUp } from "./credential-hosts-setup.ts";

/**
 * Credential hosts for local MCP servers: `heel connect mcp --credential-host`
 * and `heel account set`, which move the credential out of the server's
 * sandbox to heel's egress proxy.
 */

describe("heel connect mcp --credential-host", () => {
  it("stores the hosts and the auth, bearer by default", () => {
    const { t, connect } = setUp();
    connect("notes", { credentialHosts: ["api.notes.example"] });
    connect("keyed", {
      credentialHosts: ["cdn.notes.example:8443"],
      credentialAuth: "header:X-Key",
    });
    const settings = (alias: string) =>
      upstreamSettings(findAccount(t.db, t.orgId, alias)?.settings ?? {});
    expect(settings("notes")).toMatchObject({
      credentialHosts: ["api.notes.example"],
      credentialAuth: "bearer",
    });
    expect(settings("keyed")).toMatchObject({ credentialAuth: "header:X-Key" });
  });

  it.each([
    [
      "a host the server can't reach",
      { credentialHosts: ["evil.example"] },
      /isn't one of the account's --egress hosts/,
    ],
    [
      "the right host on another port",
      { credentialHosts: ["api.notes.example:8443"] },
      /isn't one of/,
    ],
    [
      "a query parameter",
      { credentialHosts: ["api.notes.example"], credentialAuth: "query:key" },
      /won't put a credential in a URL/,
    ],
    ["an auth with no hosts", { credentialAuth: "bearer" }, /needs --credential-host/],
    [
      "hosts with no variable for the placeholder",
      { credentialHosts: ["api.notes.example"], credentialEnv: null },
      /needs --credential-env/,
    ],
    [
      "a framing header",
      { credentialHosts: ["api.notes.example"], credentialAuth: "header:Host" },
      /bearer, basic or header/,
    ],
  ])("refuses %s", (_label, stdio, message) => {
    const { connect } = setUp();
    expect(() => connect("bad", stdio)).toThrow("connect refused (invalid_settings)");
    expect(() => connect("bad", stdio)).toThrow(message);
  });
});

describe("heel account set", () => {
  it("moves an existing server's credential to the proxy without touching the stored credential", () => {
    const { t, vault, legacy } = setUp();
    legacy("notes");
    expect(listAccounts(t.db, t.orgId)[0]?.credentialDelivery).toBe("refused");
    const configured = configureAccount(t.db, vault, t.orgId, "notes", {
      credentialHosts: ["api.notes.example"],
      credentialAuth: null,
    });
    // The server held the credential before heel refused that, and none was given to replace it: rotate.
    expect(configured).toMatchObject({
      ok: true,
      configured: { alias: "notes", credentialDelivery: "proxy", rotate: true },
    });
    const account = findAccount(t.db, t.orgId, "notes");
    expect(upstreamSettings(account?.settings ?? {})).toMatchObject({
      ...STDIO,
      credentialHosts: ["api.notes.example"],
      credentialAuth: "bearer",
      credentialDelivery: "proxy",
    });
    expect(vault.get(account?.id ?? "")).toMatchObject({ type: "static" });
    expect(listAccounts(t.db, t.orgId)[0]?.credentialDelivery).toBe("proxy");
  });

  it("keeps the account's auth when --credential-auth is left out", () => {
    const { t, vault, connect } = setUp();
    connect("keyed", { credentialHosts: ["api.notes.example"], credentialAuth: "header:X-Key" });
    expect(
      configureAccount(t.db, vault, t.orgId, "keyed", {
        credentialHosts: ["api.notes.example", "cdn.notes.example:8443"],
        credentialAuth: null,
      }).ok,
    ).toBe(true);
    expect(upstreamSettings(findAccount(t.db, t.orgId, "keyed")?.settings ?? {})).toMatchObject({
      credentialHosts: ["api.notes.example", "cdn.notes.example:8443"],
      credentialAuth: "header:X-Key",
    });
  });

  it("stores a rotated credential given with it, and then there's nothing left to rotate", () => {
    const { t, vault, legacy } = setUp();
    legacy("notes");
    const configured = configureAccount(t.db, vault, t.orgId, "notes", {
      credentialHosts: ["api.notes.example"],
      credentialAuth: null,
      credential: { type: "static", value: "rotated-token-4567" },
    });
    expect(configured).toMatchObject({ ok: true, configured: { rotate: false } });
    const id = findAccount(t.db, t.orgId, "notes")?.id ?? "";
    expect(vault.get(id)).toMatchObject({ type: "static" });
    expect(JSON.stringify(vault.get(id))).not.toContain("notes-token-0123");
  });

  it("stops the running server at once, through the admin socket's hook", async () => {
    const { t, vault, legacy } = setUp();
    legacy("notes");
    const evicted: string[] = [];
    const handle = createAdminHandler({
      db: t.db,
      orgId: t.orgId,
      vault,
      version: "test",
      publicUrl: new URL("https://heel.example.com"),
      onAccountConfigured: (id) => evicted.push(id),
    });
    const response = await handle({
      method: "account.configure",
      params: { alias: "notes", credentialHosts: ["api.notes.example"], credentialAuth: null },
    });
    expect(response).toMatchObject({ ok: true });
    expect(evicted).toEqual([findAccount(t.db, t.orgId, "notes")?.id]);
  });

  it("UpstreamPool.evict stops a running server without waiting for its next call", async () => {
    const { t, vault, connect } = setUp();
    connect("notes", { credentialDelivery: "env" });
    let killed = 0;
    const launch: StdioLauncher = async () => {
      const child = spawn(process.execPath, [FIXTURE], { stdio: ["pipe", "pipe", "pipe"] });
      onTestFinished(() => {
        child.kill();
      });
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        done: new Promise((resolve) => child.once("exit", resolve)),
        kill: () => {
          killed++;
          child.kill();
        },
      };
    };
    const pool = new UpstreamPool({ vault, log: captureLogger().logger, launchStdio: launch });
    onTestFinished(() => pool.close());
    const account = findAccount(t.db, t.orgId, "notes");
    if (account === null) throw new Error("no account");
    await pool.listTools(account, AbortSignal.timeout(10_000));
    pool.evict(account.id);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(killed).toBe(1);
  });

  it("applies the same checks as connect", () => {
    const { t, vault, legacy } = setUp();
    legacy("notes");
    expect(
      configureAccount(t.db, vault, t.orgId, "notes", {
        credentialHosts: ["evil.example"],
        credentialAuth: null,
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/isn't one of/) });
    expect(
      configureAccount(t.db, vault, t.orgId, "notes", {
        credentialHosts: [],
        credentialAuth: null,
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/at least one/) });
  });

  it("refuses accounts that aren't local MCP servers, and unknown ones", () => {
    const { t, vault } = setUp();
    connected(
      t.db,
      vault,
      {
        orgId: t.orgId,
        ownerId: t.ownerId,
        provider: "mcp",
        alias: "remote",
        url: "https://mcp.example/mcp",
      },
      new Date(),
    );
    const set = (alias: string) =>
      configureAccount(t.db, vault, t.orgId, alias, {
        credentialHosts: ["api.notes.example"],
        credentialAuth: null,
      });
    expect(set("remote")).toMatchObject({
      ok: false,
      message: expect.stringMatching(/only local MCP servers/),
    });
    expect(set("missing")).toMatchObject({ ok: false, code: "not_found" });
  });

  it("replaces a running server whose settings changed, so the old environment doesn't outlive the change", async () => {
    const { t, vault, connect } = setUp();
    connect("notes", { credentialDelivery: "env" });
    const launches: (string | null)[] = [];
    const killed: number[] = [];
    // The fixture server as a plain child process; the settings it was started with are recorded.
    const launch: StdioLauncher = async (_account, upstream) => {
      const index = launches.push(upstream.credentialHosts.join(",") || null) - 1;
      const child = spawn(process.execPath, [FIXTURE], { stdio: ["pipe", "pipe", "pipe"] });
      onTestFinished(() => {
        child.kill();
      });
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        done: new Promise((resolve) => child.once("exit", resolve)),
        kill: () => {
          killed.push(index);
          child.kill();
        },
      };
    };
    const pool = new UpstreamPool({ vault, log: captureLogger().logger, launchStdio: launch });
    onTestFinished(() => pool.close());
    const signal = AbortSignal.timeout(10_000);
    const before = findAccount(t.db, t.orgId, "notes");
    if (before === null) throw new Error("no account");
    await pool.listTools(before, signal);
    await pool.listTools(before, signal);
    expect(launches).toEqual([null]);
    expect(
      configureAccount(t.db, vault, t.orgId, "notes", {
        credentialHosts: ["api.notes.example"],
        credentialAuth: null,
      }).ok,
    ).toBe(true);
    const after = findAccount(t.db, t.orgId, "notes");
    if (after === null) throw new Error("no account");
    await pool.listTools(after, signal);
    expect(launches).toEqual([null, "api.notes.example"]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(killed).toEqual([0]);
  });
});
