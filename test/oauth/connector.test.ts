import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { agents } from "../../src/store/schema/org.ts";
import { AGENT_URL, humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";
import { consent, planes, REDIRECT } from "./connector-setup.ts";

/**
 * OAuth for cloud connectors (A2), driven by the MCP SDK's own OAuth client
 * the way Claude, ChatGPT or Grok would: discovery from the agent plane's
 * 401, dynamic registration, PKCE, the person connecting with a passkey on
 * heel's page, the code exchange, and then authenticated MCP calls.
 */

/** An OAuth client provider that keeps everything in memory and records where it was sent. */
function memoryProvider(): OAuthClientProvider & { authorizationUrl: URL | null } {
  let client: unknown;
  let tokens: unknown;
  let verifier = "";
  return {
    authorizationUrl: null,
    get redirectUrl() {
      return REDIRECT;
    },
    get clientMetadata() {
      return {
        client_name: "Claude",
        redirect_uris: [REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      };
    },
    clientInformation: () => client as never,
    saveClientInformation: (info) => {
      client = info;
    },
    tokens: () => tokens as never,
    saveTokens: (saved) => {
      tokens = saved;
    },
    redirectToAuthorization(url) {
      this.authorizationUrl = url;
    },
    saveCodeVerifier: (saved) => {
      verifier = saved;
    },
    codeVerifier: () => verifier,
  };
}

describe("connecting a cloud agent with OAuth", () => {
  it("runs the MCP SDK's OAuth flow end to end: register, consent with a passkey, exchange, call", async () => {
    const h = humanPlaneHarness();
    const owner = await h.signIn(await h.enroll());
    const fetch = planes(h);
    const provider = memoryProvider();
    const mcpUrl = new URL("/mcp?tools=direct", AGENT_URL);

    // 1. The first connect is refused and sends the person to heel's consent page.
    const first = new StreamableHTTPClientTransport(mcpUrl, { fetch, authProvider: provider });
    await expect(new Client({ name: "claude", version: "1" }).connect(first)).rejects.toThrow(
      UnauthorizedError,
    );
    const authorizationUrl = provider.authorizationUrl;
    if (authorizationUrl === null) throw new Error("the client was never sent to authorize");
    expect(authorizationUrl.origin).toBe(PUBLIC_URL.origin);

    // 2. They connect with a passkey; heel sends the app back with a code.
    const callback = await consent(h, owner, authorizationUrl);
    expect(callback.origin + callback.pathname).toBe(REDIRECT);
    await first.finishAuth(callback.searchParams);

    // 3. The app reconnects with its token and lists tools as the new agent.
    const client = new Client({ name: "claude", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, { fetch, authProvider: provider }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("heel_status");
    expect(h.t.db.select({ name: agents.name }).from(agents).all()).toContainEqual({
      name: "claude",
    });
  });

  it("names the authorization server in every 401 and in the protected-resource metadata", async () => {
    const h = humanPlaneHarness();
    const fetch = planes(h);

    const refused = await fetch(new URL("/mcp?tools=direct", AGENT_URL), { method: "POST" });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://agents.heel.example.com/.well-known/oauth-protected-resource"',
    );

    const metadata = await (
      await fetch(new URL("/.well-known/oauth-protected-resource/mcp", AGENT_URL))
    ).json();
    expect(metadata).toMatchObject({
      resource: "https://agents.heel.example.com/mcp",
      authorization_servers: [PUBLIC_URL.origin],
    });
    const server = await (
      await fetch(new URL("/.well-known/oauth-authorization-server", PUBLIC_URL))
    ).json();
    expect(server).toMatchObject({ code_challenge_methods_supported: ["S256"] });
  });
});
