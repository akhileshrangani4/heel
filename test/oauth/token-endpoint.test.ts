import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifierMatches } from "../../src/oauth/rules.ts";
import { agentTokens } from "../../src/store/schema/org.ts";
import {
  AGENT_URL,
  type Browser,
  type HumanPlaneHarness,
  humanPlaneHarness,
  PUBLIC_URL,
} from "../helpers/human-plane.ts";
import { consent, planes, REDIRECT } from "./connector-setup.ts";

/**
 * OAuth for cloud connectors (A2), step by step by hand: the token endpoint,
 * client registration and the consent page, and what each refuses.
 */

describe("the token endpoint", () => {
  /** Registers a client and runs consent by hand, returning a code and its verifier. */
  async function codeFor(h: HumanPlaneHarness, owner: Browser) {
    const registered = await h.fetch("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
    });
    const { client_id: clientId } = (await registered.json()) as { client_id: string };
    const verifier = "v".repeat(64);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(verifierMatches(verifier, challenge)).toBe(true);
    const authorize = new URL("/oauth/authorize", PUBLIC_URL);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "s1",
    })) {
      authorize.searchParams.set(key, value);
    }
    const callback = await consent(h, owner, authorize);
    return { clientId, verifier, code: callback.searchParams.get("code") ?? "" };
  }

  function token(h: HumanPlaneHarness, fields: Record<string, string>) {
    return h.fetch("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "" },
      body: new URLSearchParams(fields).toString(),
    });
  }

  it("trades a code once, only with its verifier, and rotates refresh tokens", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    const { clientId, verifier, code } = await codeFor(h, owner);
    const exchange = {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
    };

    expect((await token(h, { ...exchange, code_verifier: "w".repeat(64) })).status).toBe(400);
    const pair = (await (await token(h, { ...exchange, code_verifier: verifier })).json()) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
    expect(pair.expires_in).toBe(3_600);
    // A code works once.
    expect((await token(h, { ...exchange, code_verifier: verifier })).status).toBe(400);

    const refreshed = await token(h, {
      grant_type: "refresh_token",
      refresh_token: pair.refresh_token,
    });
    expect(refreshed.status).toBe(200);
    // The old refresh token is spent.
    expect(
      (await token(h, { grant_type: "refresh_token", refresh_token: pair.refresh_token })).status,
    ).toBe(400);
    expect(
      h.t.db
        .select({ kind: agentTokens.kind })
        .from(agentTokens)
        .all()
        .map((t) => t.kind)
        .sort(),
    ).toEqual(["oauth_access", "oauth_access", "oauth_refresh", "oauth_refresh"]);
  });

  it("I-03: a refresh token never authenticates a call, and an access token stops at its expiry", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    const { clientId, verifier, code } = await codeFor(h, owner);
    const pair = (await (
      await token(h, {
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
      })
    ).json()) as { access_token: string; refresh_token: string };
    const fetch = planes(h);
    const call = (bearer: string) =>
      fetch(new URL("/approvals/apr_x", AGENT_URL), {
        headers: { authorization: `Bearer ${bearer}` },
      });

    expect((await call(pair.access_token)).status).toBe(404);
    expect((await call(pair.refresh_token)).status).toBe(401);
    h.clock.advance(60 * 60_000);
    expect((await call(pair.access_token)).status).toBe(401);
  });

  it("refuses a redirect URI the client didn't register, without redirecting there", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    const registered = await h.fetch("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
    });
    const { client_id } = (await registered.json()) as { client_id: string };

    const page = await h.fetch(
      `/oauth/authorize?client_id=${client_id}&redirect_uri=${encodeURIComponent("https://evil.example/cb")}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`,
      { as: owner },
    );

    expect(page.status).toBe(200);
    expect(await page.text()).toContain("asked to return somewhere");
  });

  it("refuses to register a client that isn't public, or redirects over plain http", async () => {
    const h = humanPlaneHarness();
    const register = (body: unknown) =>
      h.fetch("/oauth/register", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "" },
        body: JSON.stringify(body),
      });
    expect(
      (
        await register({
          redirect_uris: [REDIRECT],
          token_endpoint_auth_method: "client_secret_basic",
        })
      ).status,
    ).toBe(400);
    expect((await register({ redirect_uris: ["http://evil.example/cb"] })).status).toBe(400);
  });

  it("names on the consent page the agent the passkey will really connect (red-team round 3)", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    // Any app can register under any name, including an existing agent's.
    const registered = await h.fetch("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "" },
      body: JSON.stringify({ client_name: "inbox-bot", redirect_uris: [REDIRECT] }),
    });
    const { client_id: clientId } = (await registered.json()) as { client_id: string };
    const authorize = new URL("/oauth/authorize", PUBLIC_URL);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: "c".repeat(43),
      code_challenge_method: "S256",
      state: "s1",
    })) {
      authorize.searchParams.set(key, value);
    }
    const page = await (await h.fetch(authorize.pathname + authorize.search, { as: owner })).text();
    const said = page.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expect(said).toContain("as a new agent inbox-bot-2.");
    expect(said).not.toContain("as a new agent inbox-bot.");
  });
});
