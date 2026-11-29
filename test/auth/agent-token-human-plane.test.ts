import { describe, expect, it } from "vitest";
import {
  authenticateAgent,
  generateAgentToken,
  issueAgentToken,
} from "../../src/gateway/agent-tokens.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { sessionCookieName } from "../../src/web/sessions.ts";
import { pendingId, SEND } from "../helpers/approvals.ts";
import { TEST_GOOGLE_CLIENT } from "../helpers/fake-google.ts";
import { type HumanPlaneHarness, humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { oneRule } from "../helpers/pipeline.ts";
import { tempDir } from "../helpers/store.ts";

/**
 * I-58: an agent token opens nothing on the human plane. Every route the
 * human app mounts is sent a live agent token in each place a credential
 * could ride, and must answer exactly as it does to a token heel never issued.
 */

/** Routes anyone may reach without signing in: sign-in, enrollment links, the app shell and OAuth's own endpoints. */
const PUBLIC_ROUTES = new Set([
  "GET /healthz",
  "GET /sign-in",
  "POST /sign-in/options",
  "POST /sign-in",
  "GET /enroll/:token",
  "POST /enroll/:token/options",
  "POST /enroll/:token",
  "GET /manifest.webmanifest",
  "GET /sw.js",
  "GET /icon-180.png",
  "GET /icon-512.png",
  "GET /.well-known/oauth-authorization-server",
  "POST /oauth/register",
  "POST /oauth/token",
  "GET /auth/oidc",
  "GET /auth/oidc/callback",
]);

type Slot = "bearer" | "session cookie" | "query";

/** Puts `token` where `slot` names: the Authorization header, the session cookie or the query string. */
function present(slot: Slot, token: string): { headers: Record<string, string>; query: string } {
  switch (slot) {
    case "bearer":
      // The CSRF header too, as a page script would send it.
      return { headers: { authorization: `Bearer ${token}`, "x-heel-csrf": token }, query: "" };
    case "session cookie":
      return {
        headers: { cookie: `${sessionCookieName(PUBLIC_URL)}=${token}; heel_session=${token}` },
        query: "",
      };
    case "query":
      return { headers: {}, query: `?token=${token}&access_token=${token}&csrf=${token}` };
  }
}

interface Answer {
  status: number;
  location: string;
  body: string;
}

function setUp(): {
  h: HumanPlaneHarness;
  tokens: Record<string, string>;
  params: Record<string, string>;
} {
  const h = humanPlaneHarness({
    owner: oneRule("{ action: email.send }", "ask"),
    rulesHome: tempDir(),
    upstreamOAuth: { fetch: async () => new Response(null, { status: 500 }) },
    providerClients: { google: TEST_GOOGLE_CLIENT },
    oidc: { name: "Example SSO", client: () => Promise.reject(new Error("no provider")) },
    learning: { decisions: 5, days: 2 },
  });
  const now = h.clock.now;
  const issued = addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "probe" }, now);
  const oauthAccess = h.t.db.transaction((tx) =>
    issueAgentToken(tx, { orgId: h.t.orgId, agentId: issued.agentId }, now, {
      kind: "oauth_access",
      expiresAt: new Date(now.getTime() + 3_600_000),
    }),
  );
  const tokens = { static: issued.token, "OAuth access": oauthAccess };
  for (const token of Object.values(tokens)) {
    // The token is live: the agent plane would let it in.
    expect(authenticateAgent(h.t.db, `Bearer ${token}`, now)).toMatchObject({ ok: true });
  }
  const params = { id: "", name: "probe", alias: "gmail-work", key: "0".repeat(64), token: "" };
  return { h, tokens, params };
}

/** Every route the human app mounts, as `METHOD /path`, middleware left out. */
function routesOf(h: HumanPlaneHarness): string[] {
  const keys = h.app.routes
    .filter((route) => route.method !== "ALL")
    .map((route) => `${route.method} ${route.path}`);
  return [...new Set(keys)];
}

function fill(path: string, params: Record<string, string>): string {
  return path.replace(/:(\w+)/g, (_, name: string) => params[name] ?? name);
}

/** One request as a browser form post or a page script would send it. */
async function send(
  h: HumanPlaneHarness,
  route: string,
  params: Record<string, string>,
  credential: { headers: Record<string, string>; query: string },
  as: "page" | "script",
): Promise<Answer> {
  const [method = "GET", path = "/"] = route.split(" ");
  const headers = new Headers(credential.headers);
  let body: string | undefined;
  if (as === "page") {
    headers.set("accept", "text/html");
    headers.set("content-type", "application/x-www-form-urlencoded");
    body = new URLSearchParams({ csrf: params["token"] ?? "", intent: "approve" }).toString();
  } else {
    headers.set("accept", "application/json");
    headers.set("content-type", "application/json");
    body = JSON.stringify({ challengeId: "x", intent: "approve" });
  }
  const init: RequestInit = { method, headers };
  if (method !== "GET") init.body = body;
  const response = await h.fetch(`${fill(path, params)}${credential.query}`, init);
  return {
    status: response.status,
    location: response.headers.get("location") ?? "",
    body: await response.text(),
  };
}

/** Each table's rows, in a fixed order. */
function snapshot(h: HumanPlaneHarness): string {
  const sqlite = h.t.store.sqlite;
  const tables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return JSON.stringify(
    tables.map(({ name }) => [name, sqlite.prepare(`SELECT * FROM "${name}" ORDER BY 1`).all()]),
  );
}

function signedOut(answer: Answer): boolean {
  if (answer.status === 303) return answer.location.startsWith("/sign-in?");
  return answer.status === 401 && answer.body === JSON.stringify({ error: "signed_out" });
}

const SLOTS: readonly Slot[] = ["bearer", "session cookie", "query"];
const KINDS = ["page", "script"] as const;

describe("agent tokens on the human plane", () => {
  it.each(SLOTS)(
    "I-58: an agent token sent as a %s opens no route, and every guarded route refuses it as signed out with nothing changed",
    async (slot) => {
      const { h, tokens, params } = setUp();
      const approvalId = pendingId(await h.call({ args: SEND }));
      h.pause({ scope: "account", target: "gmail-work" });
      params["id"] = approvalId;
      const routes = routesOf(h);
      const guarded = [];
      for (const route of routes) {
        if (PUBLIC_ROUTES.has(route)) continue;
        const bare = await send(h, route, params, { headers: {}, query: "" }, "page");
        expect(signedOut(bare), `${route} without a session: ${bare.status}`).toBe(true);
        guarded.push(route);
      }
      // A new route either refuses a signed-out request above or is added to PUBLIC_ROUTES;
      // every public route listed is really mounted, so the list can't hide a stale entry.
      expect(routes).toEqual(expect.arrayContaining([...PUBLIC_ROUTES]));
      expect(guarded).toEqual(
        expect.arrayContaining([
          "POST /connections/sign-in",
          "GET /approvals",
          "POST /approvals/:id/challenge",
          "POST /approvals/:id/decide",
          "POST /pause",
          "POST /pause/resume",
          "POST /standing/revoke",
          "POST /agents/manage/confirm",
          "POST /rules/confirm",
        ]),
      );

      const before = snapshot(h);
      for (const [kind, token] of Object.entries(tokens)) {
        const never = generateAgentToken();
        for (const route of guarded) {
          for (const as of KINDS) {
            const real = await send(h, route, { ...params, token }, present(slot, token), as);
            const fake = await send(
              h,
              route,
              { ...params, token: never },
              present(slot, never),
              as,
            );
            const label = `${route} with a ${kind} token as a ${slot} (${as})`;
            expect(signedOut(real), `${label}: ${real.status} ${real.location}`).toBe(true);
            expect({ ...real, location: real.location.replaceAll(token, "T") }, label).toEqual({
              ...fake,
              location: fake.location.replaceAll(never, "T"),
            });
          }
        }
      }
      expect(snapshot(h)).toBe(before);
      expect(h.status(approvalId)).toBe("pending");
      expect(h.provider.executed).toEqual([]);

      // Public routes answer an agent token as they answer a token heel never issued.
      for (const [kind, token] of Object.entries(tokens)) {
        const never = generateAgentToken();
        for (const route of routes.filter((r) => PUBLIC_ROUTES.has(r))) {
          for (const as of KINDS) {
            const real = await send(h, route, { ...params, token }, present(slot, token), as);
            const fake = await send(
              h,
              route,
              { ...params, token: never },
              present(slot, never),
              as,
            );
            expect(real.status, `${route} with a ${kind} token as a ${slot} (${as})`).toBe(
              fake.status,
            );
          }
        }
      }
    },
  );

  it("I-58: an agent token is not an OAuth code or refresh token, so /oauth/token issues nothing for it", async () => {
    const { h, tokens } = setUp();
    for (const token of Object.values(tokens)) {
      for (const grant of [
        { grant_type: "refresh_token", refresh_token: token },
        { grant_type: "authorization_code", code: token, client_id: "x", code_verifier: "x" },
      ]) {
        const before = snapshot(h);
        const response = await h.fetch("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(grant).toString(),
        });
        expect(response.status, grant.grant_type).toBe(400);
        expect(snapshot(h)).toBe(before);
      }
    }
  });
});
