import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  UPSTREAM_CALLBACK_PATH,
  UpstreamOAuthProvider,
} from "../../src/definitions/mcp/upstream-oauth.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connected } from "../helpers/connect.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import {
  oauthUpstream,
  UPSTREAM_AUTH_ISSUER,
  UPSTREAM_MCP_URL,
} from "../helpers/oauth-upstream.ts";

/**
 * An authorization server that says who it is on the way back (RFC 9207),
 * on another host than the MCP server, as Railway's does: mcp.railway.com
 * signs in at backboard.railway.com, whose metadata sets
 * `authorization_response_iss_parameter_supported` and whose redirect
 * carries `iss`. heel has to hand that `iss` to the check, and keep what it
 * discovered with the sign-in so the callback is held to the same server
 * (#377).
 */

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}

function setUp(iss: string | null, registers = true) {
  // The SDK warns on the console when a provider can't bind the callback to a server.
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => warn.mockRestore());
  const upstream = oauthUpstream({ iss, registers });
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
  connected(
    h.t.db,
    h.vault,
    {
      orgId: h.t.orgId,
      ownerId: h.t.ownerId,
      provider: "mcp",
      alias: "railway",
      url: UPSTREAM_MCP_URL,
      oauth: true,
    },
    new Date(),
  );
  return { h, upstream, warn };
}

/** Start on Connections, follow the server's consent redirect, and land on heel's callback. */
async function signIn({ h, upstream }: ReturnType<typeof setUp>) {
  const owner = await h.signIn(await h.enroll());
  const started = await h.fetch("/connections/sign-in", {
    as: owner,
    ...form({ csrf: owner.csrf, alias: "railway" }),
  });
  const consented = await upstream.fetch(started.headers.get("location") ?? "");
  const callback = new URL(consented.headers.get("location") ?? "");
  expect(callback.origin + callback.pathname).toBe(
    new URL(UPSTREAM_CALLBACK_PATH, PUBLIC_URL).toString(),
  );
  const landed = await h.fetch(callback.pathname + callback.search, { as: owner });
  return { owner, callback, landed: landed.headers.get("location") ?? "" };
}

describe("an authorization server that names itself on the way back (RFC 9207)", () => {
  it("signs in when the callback's iss is the issuer heel discovered", async () => {
    const setup = setUp(UPSTREAM_AUTH_ISSUER);
    const { callback, landed } = await signIn(setup);
    expect(callback.searchParams.get("iss")).toBe(UPSTREAM_AUTH_ISSUER);
    expect(landed).toMatch(/connected=1/);
    expect(setup.h.logs()).not.toContain("IssuerMismatchError");
    expect(setup.warn.mock.calls.flat().join(" ")).not.toContain("SEP-2352");
    const account = findAccount(setup.h.t.db, setup.h.t.orgId, "railway");
    expect(account?.status).toBe("active");
  });

  it("refuses a callback whose iss names another server, and says retrying won't help", async () => {
    const setup = setUp("https://evil.example");
    const { owner, landed } = await signIn(setup);
    expect(landed).toMatch(/failed=/);
    expect(setup.h.logs()).toContain("IssuerMismatchError");
    const railway = findAccount(setup.h.t.db, setup.h.t.orgId, "railway");
    expect(railway?.status).toBe("sign_in_needed");
    expect(setup.h.signIns.lastFailure(railway?.id ?? "")).toEqual({
      reason: "IssuerMismatchError",
      retryHelps: false,
      count: 1,
    });
    const page = await (await setup.h.fetch(landed, { as: owner })).text();
    expect(page).toContain("It failed a security check, so trying again won&#39;t help.");
    // Never the value the callback sent: it's the attacker's in a mix-up.
    expect(page).not.toContain("evil.example");
    // The account's page says so too, after the notice is gone, and still offers to sign in.
    const later = await (await setup.h.fetch("/connections/railway", { as: owner })).text();
    expect(later).toContain("Sign-in failed a security check, so trying again won&#39;t help.");
    expect(later).toContain(">Sign in</button>");
  });

  it("refuses a callback with no iss from a server that promised one", async () => {
    const setup = setUp(null);
    const { landed } = await signIn(setup);
    expect(landed).toMatch(/failed=/);
    expect(setup.h.logs()).toContain("IssuerMismatchError");
    expect(findAccount(setup.h.t.db, setup.h.t.orgId, "railway")?.status).toBe("sign_in_needed");
  });
});

describe("what a sign-in keeps of the authorization server it discovered", () => {
  it("keeps the server the start discovered beside the verifier, for the callback", async () => {
    const { h } = setUp(UPSTREAM_AUTH_ISSUER);
    const owner = await h.signIn(await h.enroll());
    const started = await h.fetch("/connections/sign-in", {
      as: owner,
      ...form({ csrf: owner.csrf, alias: "railway" }),
    });
    const state = new URL(started.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const pending = h.signIns.get(state, h.clock.now);
    expect(pending?.verifier).not.toBe("");
    expect(pending?.discovery?.authorizationServerMetadata?.issuer).toBe(UPSTREAM_AUTH_ISSUER);
    expect(pending?.discovery?.resourceMetadata?.resource).toBe(UPSTREAM_MCP_URL);
  });

  it("keeps nothing outside a sign-in, so a refresh discovers afresh", () => {
    const { h } = setUp(UPSTREAM_AUTH_ISSUER);
    const account = findAccount(h.t.db, h.t.orgId, "railway");
    if (account === null) throw new Error("no account");
    const deps = { db: h.t.db, vault: h.vault, publicUrl: PUBLIC_URL, now: () => h.clock.now };
    const provider = new UpstreamOAuthProvider(deps, account.id);
    provider.saveDiscoveryState({ authorizationServerUrl: UPSTREAM_AUTH_ISSUER });
    expect(provider.discoveryState()).toBeUndefined();
  });
});

describe("a server that signs in only apps it registered ahead of time, like Render's", () => {
  it("says to bring an OAuth app of the owner's own, with heel's redirect URI, or a key", async () => {
    const { h } = setUp(UPSTREAM_AUTH_ISSUER, false);
    const owner = await h.signIn(await h.enroll());
    const started = await h.fetch("/connections/sign-in", {
      as: owner,
      ...form({ csrf: owner.csrf, alias: "railway" }),
    });
    const landed = started.headers.get("location") ?? "";
    expect(landed).toMatch(/failed=/);
    const railway = findAccount(h.t.db, h.t.orgId, "railway");
    expect(h.signIns.lastFailure(railway?.id ?? "")).toEqual({
      reason: "no_client_registration",
      retryHelps: false,
      count: 1,
    });
    const page = await (await h.fetch(landed, { as: owner })).text();
    expect(page).toContain("only signs in apps registered with it");
    expect(page).toContain(new URL(UPSTREAM_CALLBACK_PATH, PUBLIC_URL).toString());
    expect(page).toContain("under OAuth app");
    expect(page).not.toContain("security check");
    // Its page says the same, with a prompt to copy for an agent that helps register one.
    const later = await (await h.fetch("/connections/railway", { as: owner })).text();
    expect(later).toContain("only signs in apps registered with it");
    expect(later).toContain('data-heel-copy="acct-agent-prompt"');
    expect(later).toContain(
      `set the redirect (callback) URL to exactly ${new URL(UPSTREAM_CALLBACK_PATH, PUBLIC_URL).toString()}`,
    );
    expect(later).toContain("Don&#39;t ask me to paste the client secret to you");
  });
});
