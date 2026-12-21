import { describe, expect, it, onTestFinished } from "vitest";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../src/definitions/mcp/upstream-oauth.ts";
import { findAccount } from "../../src/store/directory.ts";
import { auditLog } from "../../src/store/schema/audit.ts";
import { connected } from "../helpers/connect.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { type Oidc, oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * Which account a remote MCP server sign-in belongs to (issue #460). When
 * the server's authorization server offers OpenID Connect, a sign-in also
 * asks for `openid email`, and the Manage panel says "Signed in as". Never
 * at the cost of the sign-in itself, and never to an agent.
 */

function setUp(oidc: Oidc | null) {
  const upstream = oauthUpstream();
  upstream.behaviour.oidc = oidc;
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
  connected(
    h.t.db,
    h.vault,
    {
      orgId: h.t.orgId,
      ownerId: h.t.ownerId,
      provider: "mcp",
      alias: "granola",
      url: UPSTREAM_MCP_URL,
      oauth: true,
    },
    new Date(),
  );
  return { h, upstream };
}

type Set = ReturnType<typeof setUp>;
type Owner = Awaited<ReturnType<Set["h"]["signIn"]>>;

/** The browser's part, start to finish, following every redirect between heel and the server. */
async function signIn({ h, upstream }: Set, as: Owner): Promise<string> {
  let response = await h.fetch("/connections/sign-in", {
    as,
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrf: as.csrf, alias: "granola" }).toString(),
  });
  for (let hop = 0; hop < 6; hop += 1) {
    const location = new URL(response.headers.get("location") ?? "", PUBLIC_URL);
    if (location.origin === "https://auth.upstream.test") {
      response = await upstream.fetch(location.toString());
    } else if (location.pathname === UPSTREAM_CALLBACK_PATH) {
      response = await h.fetch(location.pathname + location.search, { as });
    } else {
      return location.toString();
    }
  }
  throw new Error("the sign-in never landed back on Connections");
}

const settingsOf = (h: Set["h"]) =>
  upstreamSettings(findAccount(h.t.db, h.t.orgId, "granola")?.settings ?? {});

/** The client id heel signs in to the server as, from the account's settings. */
const clientIdOf = (h: Set["h"]) => {
  const upstream = settingsOf(h);
  if (upstream?.transport !== "http") return undefined;
  return upstream.oauthClient?.client_id;
};

async function panel(h: Set["h"], as: Owner): Promise<string> {
  const page = await (await h.fetch("/connections", { as })).text();
  const start = page.indexOf('data-alias="granola"');
  return page.slice(start, page.indexOf("</li>", start));
}

describe("which account a remote MCP server sign-in belongs to", () => {
  it("asks for openid email when the server offers them, and shows the email in Manage", async () => {
    const set = setUp({ idToken: "good" });
    const owner = await set.h.signIn(await set.h.enroll());
    expect(await signIn(set, owner)).toMatch(/connected=1/);

    expect(set.upstream.seen.registered).toEqual(["mcp openid email offline_access"]);
    expect(set.upstream.seen.authorized).toEqual(["mcp openid email offline_access"]);
    expect(settingsOf(set.h)).toMatchObject({
      signedInAs: "avi@example.com",
      signedInAt: set.h.clock.now.toISOString(),
    });
    const row = await panel(set.h, owner);
    expect(row).toContain("<dt>Signed in as</dt><dd>avi@example.com</dd>");
    expect(row).toContain(`datetime="${set.h.clock.now.toISOString()}"`);
  });

  it("I-02: keeps the email only: the id_token is never stored or logged", async () => {
    const set = setUp({ idToken: "good" });
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    const [idToken] = set.upstream.idTokens;
    if (idToken === undefined) throw new Error("no id_token was sent");
    const account = findAccount(set.h.t.db, set.h.t.orgId, "granola");
    expect(JSON.stringify(account?.settings)).not.toContain(idToken);
    expect(set.h.logs()).not.toContain(idToken);
    expect(set.h.logs()).not.toContain("avi@example.com");
    expect(JSON.stringify(set.h.t.db.select().from(auditLog).all())).not.toContain(
      "avi@example.com",
    );
  });

  it("changes nothing for a server without OpenID Connect", async () => {
    const set = setUp(null);
    const owner = await set.h.signIn(await set.h.enroll());
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(set.upstream.seen.registered).toEqual([null]);
    expect(set.upstream.seen.authorized).toEqual([null]);
    expect(settingsOf(set.h)).not.toHaveProperty("signedInAs");
    expect(await panel(set.h, owner)).not.toContain("Signed in as");
  });

  it("falls back to userinfo when the token response has no id_token", async () => {
    const set = setUp({ idToken: "none", userinfo: true });
    const owner = await set.h.signIn(await set.h.enroll());
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(settingsOf(set.h)).toMatchObject({ signedInAs: "avi@example.com" });
  });

  it("signs in, with no email, when the id_token is from another issuer", async () => {
    const set = setUp({ idToken: "wrong_issuer" });
    const owner = await set.h.signIn(await set.h.enroll());
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(findAccount(set.h.t.db, set.h.t.orgId, "granola")?.status).toBe("active");
    expect(settingsOf(set.h)).not.toHaveProperty("signedInAs");
  });

  it("signs in without identity when the server refuses the scopes at sign-in", async () => {
    const set = setUp({ idToken: "good", refuseAtAuthorize: true });
    const owner = await set.h.signIn(await set.h.enroll());
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    // Asked once with them, refused, and asked again without.
    expect(set.upstream.seen.authorized).toEqual([
      "mcp openid email offline_access",
      "mcp offline_access",
    ]);
    expect(findAccount(set.h.t.db, set.h.t.orgId, "granola")?.status).toBe("active");
    expect(settingsOf(set.h)).not.toHaveProperty("signedInAs");
  });

  it("registers without identity when the server refuses the scopes at registration", async () => {
    const set = setUp({ idToken: "good", refuseAtRegister: true });
    const owner = await set.h.signIn(await set.h.enroll());
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(set.upstream.seen.registered).toEqual([
      "mcp openid email offline_access",
      "mcp offline_access",
    ]);
    expect(set.upstream.seen.authorized).toEqual(["mcp offline_access"]);
    expect(settingsOf(set.h)).not.toHaveProperty("signedInAs");
  });

  it("registers again to learn whose account it is, when heel's registration predates identity", async () => {
    const set = setUp(null);
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    const before = clientIdOf(set.h);
    // The server starts offering OpenID Connect; heel's registration predates it.
    set.upstream.behaviour.oidc = { idToken: "good" };
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(set.upstream.seen.registered).toEqual([null, "mcp openid email offline_access"]);
    expect(set.upstream.seen.authorized.at(-1)).toBe("mcp openid email offline_access");
    expect(clientIdOf(set.h)).not.toBe(before);
    expect(settingsOf(set.h)).toMatchObject({ signedInAs: "avi@example.com" });
  });

  it("keeps the old registration, and its tokens working, when that sign-in is abandoned", async () => {
    const set = setUp(null);
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    const before = clientIdOf(set.h);
    set.upstream.behaviour.oidc = { idToken: "good" };
    // Sign in again, registered afresh, then never come back from the server's page.
    const started = await set.h.fetch("/connections/sign-in", {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: owner.csrf, alias: "granola" }).toString(),
    });
    expect(new URL(started.headers.get("location") ?? "").origin).toBe(
      "https://auth.upstream.test",
    );
    expect(set.upstream.seen.registered).toHaveLength(2);
    expect(clientIdOf(set.h)).toBe(before);

    // A call still refreshes with the client its tokens were issued to.
    set.upstream.expireAccessTokens();
    const pool = new UpstreamPool({
      vault: set.h.vault,
      log: captureLogger().logger,
      fetch: set.upstream.fetch,
      oauth: {
        db: set.h.t.db,
        vault: set.h.vault,
        publicUrl: PUBLIC_URL,
        now: () => set.h.clock.now,
      },
    });
    onTestFinished(() => pool.close());
    const account = findAccount(set.h.t.db, set.h.t.orgId, "granola");
    if (account === null) throw new Error("no account");
    const tools = await pool.listTools(account, AbortSignal.timeout(10_000));
    expect(tools.map((tool) => tool.name)).toEqual(["echo_auth"]);
    expect(findAccount(set.h.t.db, set.h.t.orgId, "granola")?.status).toBe("active");
  });

  it("shows the new email after signing in again as someone else", async () => {
    const set = setUp({ idToken: "good" });
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    set.upstream.behaviour.email = "sam@example.com";
    set.h.clock.advance(60_000);
    await signIn(set, owner);
    expect(settingsOf(set.h)).toMatchObject({
      signedInAs: "sam@example.com",
      signedInAt: set.h.clock.now.toISOString(),
    });
    expect(await panel(set.h, owner)).not.toContain("avi@example.com");
  });

  it("asks again on a client heel registered for identity when the server doesn't echo its scope", async () => {
    const set = setUp({ idToken: "good", registersWithoutScope: true });
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    set.upstream.behaviour.email = "sam@example.com";
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(set.upstream.seen.registered).toHaveLength(1);
    expect(set.upstream.seen.authorized.at(-1)).toBe("mcp openid email offline_access");
    expect(settingsOf(set.h)).toMatchObject({ signedInAs: "sam@example.com" });
  });

  it("clears the email when a new sign-in doesn't say whose it is", async () => {
    const set = setUp({ idToken: "good" });
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    set.upstream.behaviour.oidc = { idToken: "wrong_issuer" };
    expect(await signIn(set, owner)).toMatch(/connected=1/);
    expect(settingsOf(set.h)).not.toHaveProperty("signedInAs");
    expect(settingsOf(set.h)).not.toHaveProperty("signedInAt");
  });

  it("keeps the email through a sign-in started and abandoned, and through a refresh", async () => {
    const set = setUp({ idToken: "good" });
    const owner = await set.h.signIn(await set.h.enroll());
    await signIn(set, owner);
    // Started, never finished.
    await set.h.fetch("/connections/sign-in", {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: owner.csrf, alias: "granola" }).toString(),
    });
    expect(settingsOf(set.h)).toMatchObject({ signedInAs: "avi@example.com" });

    // A call refreshes the expired access token.
    const pool = new UpstreamPool({
      vault: set.h.vault,
      log: captureLogger().logger,
      fetch: set.upstream.fetch,
      oauth: {
        db: set.h.t.db,
        vault: set.h.vault,
        publicUrl: PUBLIC_URL,
        now: () => set.h.clock.now,
      },
    });
    onTestFinished(() => pool.close());
    set.upstream.expireAccessTokens();
    const account = findAccount(set.h.t.db, set.h.t.orgId, "granola");
    if (account === null) throw new Error("no account");
    expect(await pool.listTools(account, AbortSignal.timeout(10_000))).toHaveLength(1);
    expect(settingsOf(set.h)).toMatchObject({ signedInAs: "avi@example.com" });
  });
});
