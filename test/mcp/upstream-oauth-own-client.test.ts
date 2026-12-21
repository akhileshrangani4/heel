import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mcpPassthrough } from "../../src/definitions/mcp/passthrough.ts";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import {
  secretMethod,
  UPSTREAM_CALLBACK_PATH,
  UpstreamOAuthProvider,
} from "../../src/definitions/mcp/upstream-oauth.ts";
import { sealedClientSecret } from "../../src/store/client-secrets.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { removeAccount } from "../../src/vault/manage.ts";
import { connected } from "../helpers/connect.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * A server that signs in only apps registered ahead of time (GitHub's,
 * Slack's), with no registration endpoint: its owner registers an OAuth app
 * there and connects it with `--client-id`, and a secret with
 * `--client-secret-stdin`. heel never registers over that app, keeps it when
 * the server refuses it, and sends its secret only to the token endpoint.
 */

const CLIENT_ID = "Iv1.owners-app";
const SECRET = "owners-client-secret-6f1c";
const CALLBACK = new URL(UPSTREAM_CALLBACK_PATH, PUBLIC_URL).toString();

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}

function setUp(options: { secret?: string; authMethods?: string[]; connectSecret?: string } = {}) {
  // The SDK warns on the console when it retries a refused client.
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  const upstream = oauthUpstream({
    registers: false,
    preRegistered: {
      clientId: CLIENT_ID,
      redirectUris: [CALLBACK],
      ...(options.secret !== undefined && { secret: options.secret }),
    },
    ...(options.authMethods !== undefined && { authMethods: options.authMethods }),
  });
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
  const clientSecret = options.connectSecret ?? options.secret;
  connected(
    h.t.db,
    h.vault,
    {
      orgId: h.t.orgId,
      ownerId: h.t.ownerId,
      provider: "mcp",
      alias: "copilot",
      url: UPSTREAM_MCP_URL,
      oauthClient: {
        clientId: CLIENT_ID,
        ...(clientSecret !== undefined && { clientSecret }),
      },
    },
    new Date(),
  );
  const log = captureLogger();
  const pool = new UpstreamPool({
    vault: h.vault,
    log: log.logger,
    fetch: upstream.fetch,
    oauth: { db: h.t.db, vault: h.vault, publicUrl: PUBLIC_URL, now: () => h.clock.now },
  });
  onTestFinished(() => pool.close());
  const account = () => {
    const found = findAccount(h.t.db, h.t.orgId, "copilot");
    if (found === null) throw new Error("no account");
    return found;
  };
  return { h, upstream, pool, log, account, warn };
}

/** Start on Connections, follow the server's consent redirect, and finish on heel's callback. */
async function signIn({ h, upstream }: ReturnType<typeof setUp>) {
  const owner = await h.signIn(await h.enroll());
  const started = await h.fetch("/connections/sign-in", {
    as: owner,
    ...form({ csrf: owner.csrf, alias: "copilot" }),
  });
  const authorize = new URL(started.headers.get("location") ?? "");
  expect(authorize.searchParams.get("client_id")).toBe(CLIENT_ID);
  const consented = await upstream.fetch(authorize);
  const callback = new URL(consented.headers.get("location") ?? "");
  const landed = await h.fetch(callback.pathname + callback.search, { as: owner });
  return { owner, landed: landed.headers.get("location") ?? "" };
}

async function call(setup: ReturnType<typeof setUp>) {
  const account = setup.account();
  return mcpPassthrough(account, setup.pool).execute(
    {
      orgId: account.orgId,
      agentId: "agt_test",
      ownerId: account.ownerId,
      surface: "mcp",
      account: "copilot",
      provider: account.provider,
      tool: "echo_auth",
      args: {},
      items: 1,
    },
    AbortSignal.timeout(10_000),
  );
}

describe("a server that signs in only apps registered ahead of time, with the owner's own app", () => {
  it("signs in with a public client and PKCE, and never registers", async () => {
    const setup = setUp();
    const { landed } = await signIn(setup);
    expect(landed).toMatch(/connected=1/);
    expect(setup.account().status).toBe("active");
    expect(upstreamSettings(setup.account().settings)).toMatchObject({
      oauth: true,
      oauthClient: { client_id: CLIENT_ID, source: "owner" },
    });
    expect(setup.upstream.requests.some((r) => r.url.endsWith("/register"))).toBe(false);
    expect(setup.upstream.tokenAuth).toEqual(["none"]);
    expect(await call(setup)).toMatchObject({
      content: [{ text: expect.stringMatching(/^auth: Bearer/) }],
    });
  });

  it("I-02: a confidential client's secret goes only to the token endpoint, with HTTP Basic", async () => {
    const setup = setUp({
      secret: SECRET,
      authMethods: ["client_secret_basic", "client_secret_post"],
    });
    const { owner, landed } = await signIn(setup);
    expect(landed).toMatch(/connected=1/);
    expect(setup.upstream.tokenAuth).toEqual(["basic"]);

    const account = setup.account();
    // Sealed in the vault, never in settings.
    expect(JSON.stringify(account.settings)).not.toContain(SECRET);
    const sealed = sealedClientSecret(setup.h.t.db, account.id);
    expect(sealed?.toString("utf8")).not.toContain(SECRET);
    expect(setup.h.vault.clientSecret(account.id)?.reveal()).toBe(SECRET);

    // Only token requests carry it, in either place.
    const basic = Buffer.from(`${CLIENT_ID}:${SECRET}`).toString("base64");
    const carrying = setup.upstream.requests.filter(
      (r) => r.body.includes(SECRET) || r.authorization?.includes(basic) === true,
    );
    expect(carrying.length).toBeGreaterThan(0);
    for (const request of carrying) expect(request.url).toBe("https://auth.upstream.test/token");

    // Not in the page, heel's logs or what the console was told.
    const page = await (await setup.h.fetch("/connections", { as: owner })).text();
    expect(page).toContain("Your OAuth app");
    expect(page).toContain(CLIENT_ID);
    expect(page).not.toContain(SECRET);
    expect(setup.h.logs()).not.toContain(SECRET);
    expect(setup.log.output()).not.toContain(SECRET);
    expect(setup.warn.mock.calls.flat().join(" ")).not.toContain(SECRET);
  });

  it("I-02: sends the secret in the form when the server takes only that", async () => {
    const setup = setUp({ secret: SECRET, authMethods: ["client_secret_post"] });
    const { landed } = await signIn(setup);
    expect(landed).toMatch(/connected=1/);
    expect(setup.upstream.tokenAuth).toEqual(["post"]);
  });

  it("I-02: refreshes during a call with the secret", async () => {
    const setup = setUp({ secret: SECRET, authMethods: ["client_secret_basic"] });
    await signIn(setup);
    setup.upstream.expireAccessTokens();
    const result = await call(setup);
    expect(result).toMatchObject({ content: [{ text: expect.stringMatching(/^auth: Bearer/) }] });
    expect(setup.upstream.tokenAuth).toEqual(["basic", "basic"]);
    expect(setup.account().status).toBe("active");
    expect(setup.log.output()).not.toContain(SECRET);
  });

  it("keeps the owner's client when the server refuses it, and says what to check", async () => {
    // The secret heel holds isn't the one the server has.
    const setup = setUp({ secret: SECRET, connectSecret: "a-stale-secret" });
    const { owner, landed } = await signIn(setup);
    expect(landed).toMatch(/failed=/);
    expect(upstreamSettings(setup.account().settings)).toMatchObject({
      oauthClient: { client_id: CLIENT_ID, source: "owner" },
    });
    expect(setup.h.vault.clientSecret(setup.account().id)?.reveal()).toBe("a-stale-secret");
    expect(setup.h.signIns.lastFailure(setup.account().id)).toMatchObject({
      reason: "client_refused",
      retryHelps: false,
    });
    const page = await (await setup.h.fetch(landed, { as: owner })).text();
    expect(page).toContain("The server refused heel&#39;s OAuth client");
    expect(page).toContain(CALLBACK);
    expect(page).not.toContain("a-stale-secret");
  });

  it("keeps the owner's client when a call's refresh is refused, and needs a new sign-in", async () => {
    const setup = setUp({ secret: SECRET });
    await signIn(setup);
    const id = setup.account().id;
    setup.h.vault.putClientSecret(id, "a-stale-secret");
    setup.upstream.expireAccessTokens();
    await expect(call(setup)).rejects.toThrow();
    expect(setup.account().status).toBe("reconnect_required");
    expect(upstreamSettings(setup.account().settings)).toMatchObject({
      oauthClient: { client_id: CLIENT_ID, source: "owner" },
    });
  });

  it("I-02: removing the account deletes its client secret", async () => {
    const setup = setUp({ secret: SECRET });
    const id = setup.account().id;
    expect(sealedClientSecret(setup.h.t.db, id)).not.toBeNull();
    const removed = removeAccount(setup.h.t.db, setup.h.t.orgId, "copilot", new Date());
    expect(removed.ok).toBe(true);
    expect(sealedClientSecret(setup.h.t.db, id)).toBeNull();
  });

  it("never saves another client over the owner's", () => {
    const setup = setUp();
    const provider = new UpstreamOAuthProvider(
      { db: setup.h.t.db, vault: setup.h.vault, publicUrl: PUBLIC_URL, now: () => new Date() },
      setup.account().id,
    );
    expect(() => provider.saveClientInformation({ client_id: "client-9" })).toThrow(
      /owner's own OAuth client/,
    );
    // The SDK stamping the issuer on the owner's client changes nothing.
    provider.saveClientInformation({ client_id: CLIENT_ID, issuer: "https://auth.upstream.test" });
    provider.invalidateCredentials("all");
    expect(provider.clientInformation()).toEqual({ client_id: CLIENT_ID });
  });
});

describe("connecting with the owner's own client", () => {
  it("refuses it for a local server and for a provider that isn't mcp", () => {
    const h = humanPlaneHarness();
    const base = { orgId: h.t.orgId, ownerId: h.t.ownerId, oauthClient: { clientId: "x" } };
    const local = connectAccount(
      h.t.db,
      h.vault,
      {
        ...base,
        provider: "mcp",
        alias: "local",
        stdio: { command: "/bin/true", args: [], egress: [], credentialEnv: null, mounts: [] },
      },
      new Date(),
    );
    expect(local).toMatchObject({ ok: false, code: "invalid_settings" });
    const github = connectAccount(
      h.t.db,
      h.vault,
      { ...base, provider: "github", alias: "gh" },
      new Date(),
    );
    expect(github).toMatchObject({ ok: false, code: "invalid_settings" });
  });

  it("prefers HTTP Basic for the secret, and the form only when that's all the server takes", () => {
    expect(secretMethod([])).toBe("basic");
    expect(secretMethod(["client_secret_basic", "client_secret_post"])).toBe("basic");
    expect(secretMethod(["client_secret_post"])).toBe("post");
    expect(secretMethod(["none"])).toBe("basic");
  });
});
