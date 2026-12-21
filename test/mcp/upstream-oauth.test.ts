import { describe, expect, it, onTestFinished } from "vitest";
import { mcpPassthrough } from "../../src/definitions/mcp/passthrough.ts";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../src/definitions/mcp/upstream-oauth.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { connected } from "../helpers/connect.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * Remote MCP servers that want OAuth sign-in (D5c): the owner signs in from
 * the Connections page, heel keeps the tokens in its vault, and calls go
 * upstream with them. The upstream here is a fake with its own
 * authorization server; heel uses the MCP SDK's OAuth client against it.
 */

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}

function setUp() {
  const upstream = oauthUpstream();
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
  connected(
    h.t.db,
    h.vault,
    {
      orgId: h.t.orgId,
      ownerId: h.t.ownerId,
      provider: "mcp",
      alias: "linear",
      url: UPSTREAM_MCP_URL,
      oauth: true,
    },
    new Date(),
  );
  const pool = new UpstreamPool({
    vault: h.vault,
    log: captureLogger().logger,
    fetch: upstream.fetch,
    oauth: { db: h.t.db, vault: h.vault, publicUrl: PUBLIC_URL, now: () => h.clock.now },
  });
  onTestFinished(() => pool.close());
  return { h, upstream, pool };
}

/** The browser's part: start on Connections, follow the server's consent redirect, land on heel's callback. */
async function signIn(
  h: ReturnType<typeof setUp>["h"],
  upstream: ReturnType<typeof setUp>["upstream"],
  as: Awaited<ReturnType<typeof h.signIn>>,
) {
  const started = await h.fetch("/connections/sign-in", {
    as,
    ...form({ csrf: as.csrf, alias: "linear" }),
  });
  expect(started.status).toBe(303);
  const authorize = started.headers.get("location") ?? "";
  expect(new URL(authorize).origin).toBe("https://auth.upstream.test");
  const consented = await upstream.fetch(authorize);
  const callback = new URL(consented.headers.get("location") ?? "");
  expect(callback.origin + callback.pathname).toBe(
    new URL(UPSTREAM_CALLBACK_PATH, PUBLIC_URL).toString(),
  );
  return callback;
}

describe("remote MCP servers that want OAuth sign-in", () => {
  it("need their owner to sign in first; calls are denied until then", async () => {
    const { h } = setUp();
    const owner = await h.signIn(await h.enroll());
    expect(findAccount(h.t.db, h.t.orgId, "linear")?.status).toBe("sign_in_needed");
    const page = await (await h.fetch("/connections", { as: owner })).text();
    expect(page).toContain("Needs sign-in");
  });

  it("I-02: signing in keeps the tokens in the vault, and calls go upstream with them, scrubbed", async () => {
    const { h, upstream, pool } = setUp();
    const owner = await h.signIn(await h.enroll());

    const callback = await signIn(h, upstream, owner);
    const landed = await h.fetch(callback.pathname + callback.search, { as: owner });
    expect(landed.headers.get("location")).toMatch(/connected=1/);

    const account = findAccount(h.t.db, h.t.orgId, "linear");
    if (account === null) throw new Error("no account");
    expect(account.status).toBe("active");
    // What the server registered heel as is public, and stored with the account; tokens aren't.
    expect(upstreamSettings(account.settings)).toMatchObject({
      oauth: true,
      oauthClient: { client_id: "client-1" },
    });
    expect(JSON.stringify(account.settings)).not.toMatch(/upstream-access|upstream-refresh/);
    expect(h.vault.get(account.id).type).toBe("oauth");

    const signal = AbortSignal.timeout(10_000);
    expect((await pool.listTools(account, signal)).map((tool) => tool.name)).toEqual(["echo_auth"]);
    const result = await mcpPassthrough(account, pool).execute(
      {
        orgId: account.orgId,
        agentId: "agt_test",
        ownerId: account.ownerId,
        surface: "mcp",
        account: "linear",
        provider: account.provider,
        tool: "echo_auth",
        args: {},
        items: 1,
      },
      signal,
    );
    expect(result).toMatchObject({ content: [{ text: "auth: Bearer [redacted by heel]" }] });
    expect(JSON.stringify(result)).not.toMatch(/upstream-access/);
  });

  it("signs in again when its owner asks, even while its tokens still work", async () => {
    const { h, upstream } = setUp();
    const owner = await h.signIn(await h.enroll());
    const first = await signIn(h, upstream, owner);
    await h.fetch(first.pathname + first.search, { as: owner });
    expect(findAccount(h.t.db, h.t.orgId, "linear")?.status).toBe("active");

    // Sign in again: a refresh would work, but the person asked for the server's sign-in page.
    const again = await signIn(h, upstream, owner);
    const landed = await h.fetch(again.pathname + again.search, { as: owner });
    expect(landed.headers.get("location")).toMatch(/connected=1/);
    expect(findAccount(h.t.db, h.t.orgId, "linear")?.status).toBe("active");
  });

  it("shows a signed-in server's details and Sign in again in its Manage panel only", async () => {
    const { h, upstream } = setUp();
    const owner = await h.signIn(await h.enroll());
    const first = await signIn(h, upstream, owner);
    await h.fetch(first.pathname + first.search, { as: owner });

    const page = await (await h.fetch("/connections", { as: owner })).text();
    const start = page.indexOf('data-alias="linear"');
    const row = page.slice(start, page.indexOf("</li>", start));
    const panelAt = row.indexOf('<details class="conn-manage"');
    expect(row.slice(0, panelAt)).not.toContain("Sign in");
    const panel = row.slice(panelAt);
    expect(panel).toContain("Sign in again");
    expect(panel).toContain(UPSTREAM_MCP_URL);
    expect(panel).toContain("client-1");
    // What the panel shows is the server, never what heel signs in with.
    expect(page).not.toMatch(/upstream-access|upstream-refresh/);
  });

  it("signs in again after the server revoked heel's tokens", async () => {
    const { h, upstream } = setUp();
    const owner = await h.signIn(await h.enroll());
    const first = await signIn(h, upstream, owner);
    await h.fetch(first.pathname + first.search, { as: owner });

    // The refresh token heel holds is now refused (invalid_grant); sign-in must still reach the server.
    upstream.revokeAll();
    const again = await signIn(h, upstream, owner);
    const landed = await h.fetch(again.pathname + again.search, { as: owner });
    expect(landed.headers.get("location")).toMatch(/connected=1/);
  });

  it("I-02: a new sign-in never keeps the last sign-in's refresh token", async () => {
    const { h, upstream } = setUp();
    const owner = await h.signIn(await h.enroll());
    const first = await signIn(h, upstream, owner);
    await h.fetch(first.pathname + first.search, { as: owner });
    const account = findAccount(h.t.db, h.t.orgId, "linear");
    if (account === null) throw new Error("no account");
    const before = h.vault.get(account.id);
    if (before.type !== "oauth") throw new Error("not oauth");
    expect(before.refreshToken).not.toBeNull();

    // Signed in again, perhaps as someone else, from a server that sends no refresh token this time.
    upstream.behaviour.refreshTokensOnSignIn = false;
    const again = await signIn(h, upstream, owner);
    await h.fetch(again.pathname + again.search, { as: owner });
    const after = h.vault.get(account.id);
    if (after.type !== "oauth") throw new Error("not oauth");
    expect(after.refreshToken).toBeNull();
  });

  it("needs a new sign-in once its server refuses heel's tokens during a call", async () => {
    const { h, upstream, pool } = setUp();
    const owner = await h.signIn(await h.enroll());
    const first = await signIn(h, upstream, owner);
    await h.fetch(first.pathname + first.search, { as: owner });
    const account = findAccount(h.t.db, h.t.orgId, "linear");
    if (account === null) throw new Error("no account");

    // The person revoked heel at the server: the access token and the refresh are both refused.
    upstream.revokeAll();
    await expect(pool.listTools(account, AbortSignal.timeout(10_000))).rejects.toThrow();
    expect(findAccount(h.t.db, h.t.orgId, "linear")?.status).toBe("reconnect_required");
    const page = await (await h.fetch("/connections", { as: owner })).text();
    expect(page).toContain("Sign-in expired");
  });

  it("registers again once its server forgets the client heel registered as", async () => {
    const { h, upstream, pool } = setUp();
    const owner = await h.signIn(await h.enroll());
    const first = await signIn(h, upstream, owner);
    await h.fetch(first.pathname + first.search, { as: owner });
    const account = findAccount(h.t.db, h.t.orgId, "linear");
    if (account === null) throw new Error("no account");

    // The server dropped heel's registration: its tokens stop working and refreshing says invalid_client.
    upstream.forgetClients();
    upstream.revokeAll();
    await expect(pool.listTools(account, AbortSignal.timeout(10_000))).rejects.toThrow();
    expect(findAccount(h.t.db, h.t.orgId, "linear")?.status).toBe("reconnect_required");

    // Signing in again uses a fresh registration, not the client the server forgot.
    const again = await signIn(h, upstream, owner);
    const landed = await h.fetch(again.pathname + again.search, { as: owner });
    expect(landed.headers.get("location")).toMatch(/connected=1/);
    expect(
      upstreamSettings(findAccount(h.t.db, h.t.orgId, "linear")?.settings ?? {}),
    ).toMatchObject({
      oauthClient: { client_id: "client-2" },
    });
  });

  it("lets only the person who started a sign-in finish it, once", async () => {
    const { h, upstream } = setUp();
    const owner = await h.signIn(await h.enroll());
    h.addUser("sam", "member");
    const sam = await h.signIn(await h.enroll("sam"));

    const callback = await signIn(h, upstream, owner);
    const stolen = await h.fetch(callback.pathname + callback.search, { as: sam });
    expect(stolen.headers.get("location")).toMatch(/failed=/);
    // The stolen attempt used the state up: the owner has to start again.
    const late = await h.fetch(callback.pathname + callback.search, { as: owner });
    expect(late.headers.get("location")).toMatch(/failed=/);
    expect(findAccount(h.t.db, h.t.orgId, "linear")?.status).toBe("sign_in_needed");
  });

  it("refuses --oauth with a token, or on a local server", () => {
    const { h } = setUp();
    const connect = (input: Partial<Parameters<typeof connectAccount>[2]>) =>
      connectAccount(
        h.t.db,
        h.vault,
        { orgId: h.t.orgId, ownerId: h.t.ownerId, provider: "mcp", alias: "x", ...input },
        new Date(),
      );
    expect(
      connect({ url: UPSTREAM_MCP_URL, oauth: true, credential: { type: "static", value: "t" } }),
    ).toMatchObject({ ok: false, code: "invalid_settings" });
    expect(
      connect({
        stdio: { command: "/usr/bin/true", args: [], egress: [], credentialEnv: null, mounts: [] },
        oauth: true,
      }),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/remote/) });
  });
});

describe("a server an agent asked for (roadmap 2.5)", () => {
  it("can't send heel's sign-in to an authorization server inside the network", async () => {
    const upstream = oauthUpstream();
    const h = humanPlaneHarness({
      upstreamOAuth: { fetch: upstream.fetch },
      // The server's metadata names an authorization server that resolves privately.
      resolveHost: async (host) => {
        if (host === "auth.upstream.test") return ["10.0.0.5"];
        return ["93.184.216.34"];
      },
    });
    connected(
      h.t.db,
      h.vault,
      {
        orgId: h.t.orgId,
        ownerId: h.t.ownerId,
        provider: "mcp",
        alias: "linear",
        url: UPSTREAM_MCP_URL,
        oauth: true,
        publicOnly: true,
      },
      new Date(),
    );
    const owner = await h.signIn(await h.enroll());
    const started = await h.fetch("/connections/sign-in", {
      as: owner,
      ...form({ csrf: owner.csrf, alias: "linear" }),
    });
    expect(started.status).toBe(303);
    const location = started.headers.get("location") ?? "";
    expect(location).not.toContain("auth.upstream.test");
    expect(location).toContain("failed=");
  });
});
