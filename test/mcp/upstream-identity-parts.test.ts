import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  emailFromIdToken,
  emailFromUserinfo,
  identityScope,
  registersForIdentity,
} from "../../src/definitions/mcp/upstream-identity.ts";
import { accountSettings, setAccountSettings } from "../../src/store/accounts.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { RULES } from "./wait-setup.ts";

/** The parts of learning whose account a sign-in was (issue #460) that need no sign-in. */

const ISSUER = "https://auth.upstream.test";

const jwt = (claims: Record<string, unknown>) =>
  [{ alg: "RS256" }, claims, "sig"]
    .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
    .join(".");

const discovery = (asScopes: string[] | undefined, resourceScopes: string[] | undefined) => ({
  authorizationServerUrl: ISSUER,
  authorizationServerMetadata: {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    response_types_supported: ["code"],
    ...(asScopes !== undefined && { scopes_supported: asScopes }),
  },
  resourceMetadata: {
    resource: "https://mcp.upstream.test/mcp",
    ...(resourceScopes !== undefined && { scopes_supported: resourceScopes }),
  },
});

describe("the scope a sign-in asks for", () => {
  it("adds openid email to the resource's scopes when the authorization server lists both", () => {
    const found = discovery(["openid", "email", "profile"], ["workspace:member", "support:read"]);
    expect(identityScope(found, undefined)).toBe("workspace:member support:read openid email");
  });

  it("leaves the SDK's pick when either is missing, or the resource lists no scopes", () => {
    expect(identityScope(discovery(["openid", "profile"], ["mcp"]), undefined)).toBeUndefined();
    expect(identityScope(discovery(undefined, ["mcp"]), undefined)).toBeUndefined();
    expect(identityScope(discovery(["openid", "email"], undefined), undefined)).toBeUndefined();
    expect(identityScope(discovery(["openid", "email"], []), undefined)).toBeUndefined();
  });

  it("asks for them on an existing registration only when it was registered with them", () => {
    const found = discovery(["openid", "email"], ["mcp"]);
    expect(identityScope(found, { client_id: "c", scope: "mcp offline_access" })).toBeUndefined();
    expect(identityScope(found, { client_id: "c" })).toBeUndefined();
    // No scope echoed: the client a past sign-in asked for identity with may ask again.
    expect(identityScope(found, { client_id: "c" }, "c")).toBe("mcp openid email");
    expect(identityScope(found, { client_id: "c" }, "other")).toBeUndefined();
    expect(identityScope(found, { client_id: "c", scope: "mcp openid email" })).toBe(
      "mcp openid email",
    );
  });
});

describe("the email in an id_token", () => {
  const expected = { issuer: ISSUER, clientId: "client-1" };

  it("is read from a token for heel's client from the sign-in's issuer", () => {
    expect(emailFromIdToken(jwt({ iss: ISSUER, aud: "client-1", email: "a@b.co" }), expected)).toBe(
      "a@b.co",
    );
    const listed = jwt({ iss: ISSUER, aud: ["other", "client-1"], email: "a@b.co" });
    expect(emailFromIdToken(listed, expected)).toBe("a@b.co");
  });

  it.each([
    ["another issuer", jwt({ iss: "https://evil.test", aud: "client-1", email: "a@b.co" })],
    ["another client", jwt({ iss: ISSUER, aud: "client-2", email: "a@b.co" })],
    ["no email", jwt({ iss: ISSUER, aud: "client-1" })],
    ["an email that isn't one", jwt({ iss: ISSUER, aud: "client-1", email: "nobody" })],
    ["a control character", jwt({ iss: ISSUER, aud: "client-1", email: "a@b.co\n" })],
    ["not a JWT", "not-a-jwt"],
    ["claims that aren't JSON", "a.bm90IGpzb24.c"],
  ])("is null for %s", (_label, token) => {
    expect(emailFromIdToken(token, expected)).toBeNull();
  });
});

describe("the userinfo fallback", () => {
  it("I-02: never sends the access token off the issuer's own https origin", async () => {
    const asked: string[] = [];
    const fetchFn = async (input: string | URL) => {
      asked.push(String(input));
      return Response.json({ email: "a@b.co" });
    };
    for (const endpoint of ["https://elsewhere.test/userinfo", "http://auth.upstream.test/me"]) {
      expect(await emailFromUserinfo(fetchFn, ISSUER, endpoint, "token")).toBeNull();
    }
    expect(asked).toEqual([]);
    expect(await emailFromUserinfo(fetchFn, ISSUER, `${ISSUER}/me`, "token")).toBe("a@b.co");
  });

  it("refuses an OpenID configuration that names another issuer", async () => {
    const fetchFn = async (input: string | URL) => {
      if (String(input).endsWith("/openid-configuration")) {
        return Response.json({ issuer: "https://evil.test", userinfo_endpoint: `${ISSUER}/me` });
      }
      return Response.json({ email: "a@b.co" });
    };
    expect(await emailFromUserinfo(fetchFn, ISSUER, undefined, "token")).toBeNull();
  });
});

describe("agents", () => {
  it("never see whose account a server sign-in was", async () => {
    const h = await mcpHarness({ owner: RULES });
    const notes = h.t.db.select().from(accounts).where(eq(accounts.alias, "notes")).get();
    if (notes === undefined) throw new Error("no notes account");
    setAccountSettings(h.t.db, notes.id, {
      ...accountSettings(h.t.db, notes.id),
      signedInAs: "avi@example.com",
      signedInAt: "2026-12-18T16:42:00.000Z",
    });
    const client = await h.connect("/mcp/notes");
    const answer = await client.callTool({ name: "heel_accounts", arguments: {} });
    expect(JSON.stringify(answer)).toContain('"notes"');
    expect(JSON.stringify(answer)).not.toContain("avi@example.com");
    expect(JSON.stringify(await client.listTools())).not.toContain("avi@example.com");
  });
});

describe("registering heel again to learn whose account a sign-in is", () => {
  const offers = discovery(["openid", "email", "offline_access"], ["mcp"]);
  const registers = {
    ...offers,
    authorizationServerMetadata: {
      ...offers.authorizationServerMetadata,
      registration_endpoint: `${ISSUER}/register`,
    },
  };
  const old = { client_id: "client-1", scope: "mcp offline_access" };

  it("registers again when heel's registration predates identity and the server registers clients", () => {
    expect(registersForIdentity(registers, old, undefined)).toBe(true);
  });

  it("keeps the registration it has otherwise", () => {
    // Nothing registered yet: the sign-in registers anyway.
    expect(registersForIdentity(registers, undefined, undefined)).toBe(false);
    // Already registered for identity, by its scope or by heel's own note.
    expect(
      registersForIdentity(
        registers,
        { client_id: "client-1", scope: "mcp openid email" },
        undefined,
      ),
    ).toBe(false);
    expect(registersForIdentity(registers, { client_id: "client-1" }, "client-1")).toBe(false);
    // The server registers no clients (an owner's app), or offers no identity.
    expect(registersForIdentity(offers, old, undefined)).toBe(false);
    expect(registersForIdentity(discovery(["mcp"], ["mcp"]), old, undefined)).toBe(false);
  });
});
