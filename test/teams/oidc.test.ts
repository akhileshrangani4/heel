import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  OidcClient,
  type OidcClientOptions,
  type OidcErrorCode,
  type OidcFailure,
  type OidcIdentity,
  type OidcSettings,
  SIGN_IN_TTL_MS,
} from "../../src/teams/oidc.ts";
import { Secret } from "../../src/vault/secret.ts";
import { MockIssuer } from "../helpers/oidc-issuer.ts";
import { ROLES } from "./oidc-helpers.ts";

function settingsFor(issuer: MockIssuer, overrides: Partial<OidcSettings> = {}): OidcSettings {
  return {
    issuer: issuer.url,
    clientId: "heel-test",
    redirectUri: new URL("https://heel.example.com/auth/oidc/callback"),
    scopes: ["openid", "profile", "email"],
    groupsClaim: "groups",
    roles: ROLES,
    clientSecret: null,
    ...overrides,
  };
}

async function discover(settings: OidcSettings, options?: OidcClientOptions): Promise<OidcClient> {
  const discovered = await OidcClient.discover(settings, options);
  if (!discovered.ok) throw new Error(`expected discovery to succeed: ${discovered.message}`);
  return discovered.client;
}

async function identityOf(
  completed: Promise<{ ok: true; identity: OidcIdentity } | OidcFailure>,
): Promise<OidcIdentity> {
  const result = await completed;
  if (!result.ok) throw new Error(`expected the sign-in to succeed: ${result.code}`);
  return result.identity;
}

async function expectOidcError(
  promise: Promise<{ ok: true } | OidcFailure>,
  code: OidcErrorCode,
): Promise<OidcFailure> {
  const result = await promise;
  expect(result).toMatchObject({ ok: false, code });
  return result as OidcFailure;
}

describe("OIDC client against a mock issuer", () => {
  let issuer: MockIssuer;

  beforeEach(async () => {
    issuer = await MockIssuer.start();
  });
  afterEach(async () => {
    await issuer.close();
  });

  it("PKCE is used: the authorization request carries an S256 challenge of the stored verifier", async () => {
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const params = authorizationUrl.searchParams;

    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(
      `${issuer.url.origin}/authorize`,
    );
    expect(params.get("response_type")).toBe("code");
    expect(params.get("client_id")).toBe("heel-test");
    expect(params.get("redirect_uri")).toBe("https://heel.example.com/auth/oidc/callback");
    expect(params.get("scope")).toBe("openid profile email");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toBe(
      createHash("sha256").update(pending.codeVerifier).digest("base64url"),
    );
    expect(params.get("state")).toBe(pending.state);
    expect(params.get("nonce")).toBe(pending.nonce);
    // The verifier itself never leaves heel in the front channel.
    expect(authorizationUrl.href).not.toContain(pending.codeVerifier);
  });

  it("each sign-in gets a fresh verifier, state and nonce", async () => {
    const client = await discover(settingsFor(issuer));
    const first = (await client.beginSignIn()).pending;
    const second = (await client.beginSignIn()).pending;
    expect(second.codeVerifier).not.toBe(first.codeVerifier);
    expect(second.state).not.toBe(first.state);
    expect(second.nonce).not.toBe(first.nonce);
  });

  it("completes a sign-in, sending the PKCE verifier to the token endpoint, and maps groups to a role", async () => {
    issuer.idTokenClaims = {
      groups: ["heel-admins", "engineering"],
      preferred_username: "alice",
      email: "alice@example.com",
      email_verified: true,
    };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();

    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );

    expect(identity).toEqual({
      issuer: issuer.url.origin,
      subject: "user-123",
      name: "alice",
      email: "alice@example.com",
      groups: ["heel-admins", "engineering"],
      role: "admin",
    });
    expect(issuer.tokenRequests).toHaveLength(1);
    expect(issuer.tokenRequests[0]?.form.get("code_verifier")).toBe(pending.codeVerifier);
    // A public client sends its id in the body and no client secret.
    expect(issuer.tokenRequests[0]?.form.get("client_id")).toBe("heel-test");
    expect(issuer.tokenRequests[0]?.authorization).toBeUndefined();
  });

  it("PKCE is validated: the issuer refuses a verifier that doesn't match the challenge", async () => {
    issuer.idTokenClaims = { groups: ["heel-admins"] };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const callback = issuer.authorize(authorizationUrl);

    const tampered = { ...pending, codeVerifier: `${pending.codeVerifier.slice(0, -1)}x` };
    await expectOidcError(client.completeSignIn(callback, tampered), "token_exchange_failed");
  });

  it("refuses an issuer that doesn't advertise S256 PKCE", async () => {
    await issuer.close();
    issuer = await MockIssuer.start({ codeChallengeMethods: ["plain"] });
    await expectOidcError(OidcClient.discover(settingsFor(issuer)), "pkce_unsupported");
    await issuer.close();
    issuer = await MockIssuer.start({ codeChallengeMethods: null });
    await expectOidcError(OidcClient.discover(settingsFor(issuer)), "pkce_unsupported");
  });

  it("reports an unreachable issuer as a discovery failure", async () => {
    const url = issuer.url;
    await issuer.close();
    await expectOidcError(
      OidcClient.discover({ ...settingsFor(issuer), issuer: url }),
      "discovery_failed",
    );
    issuer = await MockIssuer.start();
  });

  it("rejects a callback whose state doesn't match, before any token request", async () => {
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const callback = issuer.authorize(authorizationUrl);
    callback.searchParams.set("state", "forged");

    await expectOidcError(client.completeSignIn(callback, pending), "response_invalid");
    expect(issuer.tokenRequests).toHaveLength(0);
  });

  it("rejects a callback for another sign-in's pending state", async () => {
    const client = await discover(settingsFor(issuer));
    const first = await client.beginSignIn();
    const second = await client.beginSignIn();
    await expectOidcError(
      client.completeSignIn(issuer.authorize(first.authorizationUrl), second.pending),
      "response_invalid",
    );
  });

  const badTokens: Array<[string, (issuer: MockIssuer) => void]> = [
    ["a wrong nonce", (i) => (i.idTokenOverrides = { nonce: "replayed" })],
    ["no nonce", (i) => (i.idTokenOverrides = { nonce: undefined })],
    ["another audience", (i) => (i.idTokenOverrides = { aud: "some-other-client" })],
    ["another issuer", (i) => (i.idTokenOverrides = { iss: "https://evil.example.com" })],
    [
      "an expired token",
      (i) => {
        const past = Math.floor(Date.now() / 1_000) - 3_600;
        i.idTokenOverrides = { iat: past - 300, exp: past };
      },
    ],
    ["a signature from a key outside the JWKS", (i) => (i.signWithForeignKey = true)],
  ];

  for (const [label, tamper] of badTokens) {
    it(`rejects an ID token with ${label}`, async () => {
      issuer.idTokenClaims = { groups: ["heel-admins"] };
      tamper(issuer);
      const client = await discover(settingsFor(issuer));
      const { authorizationUrl, pending } = await client.beginSignIn();
      await expectOidcError(
        client.completeSignIn(issuer.authorize(authorizationUrl), pending),
        "response_invalid",
      );
    });
  }

  it("reports an IdP error redirect (the person declined)", async () => {
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const error = await expectOidcError(
      client.completeSignIn(issuer.deny(authorizationUrl), pending),
      "idp_error",
    );
    expect(error.message).toContain("access_denied");
  });

  it("refuses a pending sign-in older than its TTL without contacting the IdP", async () => {
    let now = new Date("2026-11-13T12:00:00Z");
    const client = await discover(settingsFor(issuer), { now: () => now });
    const { authorizationUrl, pending } = await client.beginSignIn();
    expect(pending.expiresAt.getTime()).toBe(now.getTime() + SIGN_IN_TTL_MS);
    const callback = issuer.authorize(authorizationUrl);

    now = new Date(pending.expiresAt.getTime());
    await expectOidcError(client.completeSignIn(callback, pending), "sign_in_expired");
    expect(issuer.tokenRequests).toHaveLength(0);
  });

  it("a code can't be redeemed twice", async () => {
    issuer.idTokenClaims = { groups: ["engineering"] };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const callback = issuer.authorize(authorizationUrl);
    await identityOf(client.completeSignIn(callback, pending));
    await expectOidcError(client.completeSignIn(callback, pending), "token_exchange_failed");
  });

  it("roles come from groups: a member group grants member", async () => {
    issuer.idTokenClaims = { groups: ["support"] };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );
    expect(identity.role).toBe("member");
  });

  it("roles come from groups: no mapped group grants no role", async () => {
    issuer.idTokenClaims = { groups: ["marketing"] };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );
    expect(identity.groups).toEqual(["marketing"]);
    expect(identity.role).toBeNull();
  });

  it("reads groups from userinfo when the ID token omits them", async () => {
    issuer.userinfoClaims = { groups: ["engineering"] };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );
    expect(identity.groups).toEqual(["engineering"]);
    expect(identity.role).toBe("member");
  });

  it("with groups in neither the ID token nor userinfo, grants no role", async () => {
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );
    expect(identity.groups).toEqual([]);
    expect(identity.role).toBeNull();
  });

  it("refuses a groups claim that isn't a list of names", async () => {
    issuer.idTokenClaims = { groups: { admin: true } };
    const client = await discover(settingsFor(issuer));
    const { authorizationUrl, pending } = await client.beginSignIn();
    await expectOidcError(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
      "groups_malformed",
    );
  });

  it("follows a configured nested groups claim", async () => {
    issuer.idTokenClaims = { realm_access: { roles: ["heel-admins"] } };
    const client = await discover(settingsFor(issuer, { groupsClaim: "realm_access.roles" }));
    const { authorizationUrl, pending } = await client.beginSignIn();
    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );
    expect(identity.role).toBe("admin");
  });

  it("a confidential client authenticates to the token endpoint with HTTP Basic", async () => {
    await issuer.close();
    issuer = await MockIssuer.start({ clientSecret: "s3cret/with:chars" });
    issuer.idTokenClaims = { groups: ["engineering"] };
    const client = await discover(
      settingsFor(issuer, { clientSecret: new Secret("s3cret/with:chars") }),
    );
    const { authorizationUrl, pending } = await client.beginSignIn();
    const identity = await identityOf(
      client.completeSignIn(issuer.authorize(authorizationUrl), pending),
    );
    expect(identity.role).toBe("member");
    expect(issuer.tokenRequests[0]?.authorization).toMatch(/^Basic /);
    // PKCE is still sent by a confidential client.
    expect(issuer.tokenRequests[0]?.form.get("code_verifier")).toBe(pending.codeVerifier);

    const wrong = await discover(
      settingsFor(issuer, { clientSecret: new Secret("not-the-secret") }),
    );
    const second = await wrong.beginSignIn();
    await expectOidcError(
      wrong.completeSignIn(issuer.authorize(second.authorizationUrl), second.pending),
      "token_exchange_failed",
    );
  });
});
