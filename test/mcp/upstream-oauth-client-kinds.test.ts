import { describe, expect, it } from "vitest";
import { secretMethod } from "../../src/definitions/mcp/client-auth.ts";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UpstreamOAuthProvider } from "../../src/definitions/mcp/upstream-oauth.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { connected } from "../helpers/connect.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * Which OAuth clients count as the owner's own: only one connected with
 * `--client-id`, never one a server registered, whatever its answer says.
 * The owner's own client tests are in upstream-oauth-own-client.test.ts.
 */

function form(fields: Record<string, string>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  };
}

describe("a client a server registered", () => {
  it("is never marked as the owner's, whatever the registration answer says", async () => {
    for (const source of ["owner", "x"]) {
      const upstream = oauthUpstream({ registrationExtra: { source } });
      const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
      const { accountId } = connected(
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
      const owner = await h.signIn(await h.enroll());
      const started = await h.fetch("/connections/sign-in", {
        as: owner,
        ...form({ csrf: owner.csrf, alias: "linear" }),
      });
      expect(started.headers.get("location")).toMatch(/^https:\/\/auth\.upstream\.test/);
      const settings = () => {
        const found = findAccount(h.t.db, h.t.orgId, "linear");
        if (found === null) throw new Error("no account");
        return upstreamSettings(found.settings);
      };
      expect(settings()).toMatchObject({ oauthClient: { client_id: "client-1" } });
      expect(settings()).not.toMatchObject({ oauthClient: { source: expect.anything() } });
      const provider = new UpstreamOAuthProvider(
        { db: h.t.db, vault: h.vault, publicUrl: PUBLIC_URL, now: () => new Date() },
        accountId,
      );
      provider.invalidateCredentials("client");
      expect(settings()?.transport).toBe("http");
      expect(settings()).not.toHaveProperty("oauthClient");
    }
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
