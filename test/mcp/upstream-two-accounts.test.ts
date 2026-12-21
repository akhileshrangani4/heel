import { describe, expect, it } from "vitest";
import { upstreamSettings } from "../../src/definitions/mcp/settings.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../src/definitions/mcp/upstream-oauth.ts";
import { findAccount } from "../../src/store/directory.ts";
import { connected } from "../helpers/connect.ts";
import { type Browser, humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { oauthUpstream, UPSTREAM_MCP_URL } from "../helpers/oauth-upstream.ts";

/**
 * Two accounts on one remote MCP server, such as a work and a personal
 * Granola: each has its own name, registration, tokens and sign-in, and its
 * Manage panel says whose account it is.
 */

describe("two accounts on the same MCP server", () => {
  it("signs each in as its own person, with its own client and tokens", async () => {
    const upstream = oauthUpstream();
    upstream.behaviour.oidc = { idToken: "good" };
    const h = humanPlaneHarness({ upstreamOAuth: { fetch: upstream.fetch } });
    for (const alias of ["granola", "granola-personal"]) {
      connected(
        h.t.db,
        h.vault,
        {
          orgId: h.t.orgId,
          ownerId: h.t.ownerId,
          provider: "mcp",
          alias,
          url: UPSTREAM_MCP_URL,
          oauth: true,
        },
        new Date(),
      );
    }
    const owner = await h.signIn(await h.enroll());

    const signIn = async (as: Browser, alias: string) => {
      let response = await h.fetch("/connections/sign-in", {
        as,
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ csrf: as.csrf, alias }).toString(),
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
    };

    upstream.behaviour.email = "avi@work.example";
    expect(await signIn(owner, "granola")).toMatch(/connected=1/);
    upstream.behaviour.email = "avi@home.example";
    expect(await signIn(owner, "granola-personal")).toMatch(/connected=1/);

    const work = findAccount(h.t.db, h.t.orgId, "granola");
    const home = findAccount(h.t.db, h.t.orgId, "granola-personal");
    if (work === null || home === null) throw new Error("missing account");
    expect(work.status).toBe("active");
    expect(home.status).toBe("active");
    expect(upstreamSettings(work.settings)).toMatchObject({ signedInAs: "avi@work.example" });
    expect(upstreamSettings(home.settings)).toMatchObject({ signedInAs: "avi@home.example" });

    const clientOf = (settings: Record<string, unknown>) => {
      const upstreamOf = upstreamSettings(settings);
      if (upstreamOf?.transport !== "http") return undefined;
      return upstreamOf.oauthClient?.client_id;
    };
    expect(clientOf(work.settings)).not.toBe(clientOf(home.settings));
    const tokenOf = (id: string) => {
      const credential = h.vault.get(id);
      if (credential.type !== "oauth") throw new Error("not oauth");
      return credential.accessToken.reveal();
    };
    expect(tokenOf(work.id)).not.toBe(tokenOf(home.id));
  });
});
