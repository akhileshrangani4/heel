import { afterEach, describe, expect, it, vi } from "vitest";
import { teamSignIn } from "../../src/serve/clients.ts";
import { OidcClient, type OidcDiscovery } from "../../src/teams/oidc.ts";
import { humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { MockIssuer } from "../helpers/oidc-issuer.ts";

/** What heel does when the IdP library throws instead of returning a failure. */
describe("OIDC sign-in when the IdP library throws", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the unavailable page, not a 500, when starting a sign-in throws", async () => {
    const h = humanPlaneHarness({
      oidc: { name: "Example SSO", client: () => Promise.reject(new Error("boom")) },
    });
    const response = await h.fetch("/auth/oidc");
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("reachable right now");
  });

  it("shows the unavailable page, not a 500, when finishing a sign-in throws", async () => {
    const issuer = await MockIssuer.start();
    try {
      issuer.idTokenClaims = { groups: ["engineering"], preferred_username: "Dana" };
      let calls = 0;
      const h = humanPlaneHarness({
        oidc: {
          name: "Example SSO",
          client: (): Promise<OidcDiscovery> => {
            calls += 1;
            if (calls > 1) return Promise.reject(new Error("boom"));
            return OidcClient.discover(
              {
                issuer: issuer.url,
                clientId: "heel-test",
                redirectUri: new URL("/auth/oidc/callback", PUBLIC_URL),
                scopes: ["openid", "profile", "email"],
                groupsClaim: "groups",
                roles: { admin: ["heel-admins"], member: ["engineering"] },
                clientSecret: null,
              },
              { now: () => h.clock.now },
            );
          },
        },
      });
      const started = await h.fetch("/auth/oidc");
      const cookie = (started.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const callback = issuer.authorize(new URL(started.headers.get("location") ?? ""));
      const response = await h.fetch(`${callback.pathname}${callback.search}`, {
        headers: { cookie },
      });
      expect(response.status).toBe(503);
      expect(await response.text()).toContain("reachable right now");
      expect(response.headers.get("set-cookie") ?? "").not.toContain("heel_session=");
    } finally {
      await issuer.close();
    }
  });

  it("discovers again after a discovery that rejected", async () => {
    const discover = vi
      .spyOn(OidcClient, "discover")
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ ok: false, code: "discovery_failed", message: "down" });
    const signIn = teamSignIn(
      {
        issuer: new URL("https://idp.example.com"),
        clientId: "heel-test",
        clientSecretFile: null,
        redirectUri: new URL("/auth/oidc/callback", PUBLIC_URL),
        scopes: ["openid"],
        groupsClaim: "groups",
        roles: { admin: [], member: [] },
      },
      {},
      () => new Date(),
    );
    await expect(signIn?.client()).rejects.toThrow("boom");
    expect(await signIn?.client()).toMatchObject({ ok: false, code: "discovery_failed" });
    expect(discover).toHaveBeenCalledTimes(2);
  });
});
