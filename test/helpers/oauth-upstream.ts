import { createHash, randomBytes } from "node:crypto";
import type { Icon } from "@modelcontextprotocol/client";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { type Oidc, oidcIdToken } from "./oauth-upstream-oidc.ts";

export type { Oidc } from "./oauth-upstream-oidc.ts";

/**
 * A remote MCP server that wants OAuth sign-in, with its own authorization
 * server, for testing heel as an OAuth client (D5c). Two hosts behind one
 * `fetch`:
 *
 * - https://auth.upstream.test: metadata, registration, authorize (which
 *   approves at once and redirects back, as if the person clicked "Allow"),
 *   and a token endpoint that checks PKCE and rotates refresh tokens;
 * - https://mcp.upstream.test/mcp: an MCP server that answers 401 without a
 *   valid access token, with `echo_auth` echoing the Authorization header.
 *
 * `iss` makes the authorization server behave like Railway's: its metadata
 * advertises RFC 9207's `authorization_response_iss_parameter_supported`
 * and its redirect back carries `iss`, the issuer (or another value, to
 * play a mix-up). `null` leaves `iss` off a redirect that should carry it.
 *
 * `registers: false` plays a server like GitHub's, with no registration
 * endpoint. `preRegistered` is an app its owner registered there ahead of
 * time; with a `secret`, its token requests must carry it (HTTP Basic or the
 * form). `authMethods` is what the metadata lists for the token endpoint.
 * Every request is kept in `requests`, so a test can see where a secret went.
 * `behaviour.oidc` makes the authorization server offer OpenID Connect like
 * Granola's and Railway's: it lists `openid` and `email`, and the resource
 * lists its own scopes. See `Oidc` for what it can be told to do.
 */

/** The authorization server's issuer: another host than the MCP server, like Railway's. */
export const UPSTREAM_AUTH_ISSUER = "https://auth.upstream.test";

export const UPSTREAM_MCP_URL = "https://mcp.upstream.test/mcp";
const AUTH = UPSTREAM_AUTH_ISSUER;

export interface PreRegisteredClient {
  clientId: string;
  redirectUris: string[];
  secret?: string;
}

/** One request the fake saw: where it went, its Authorization header and its body. */
export interface SeenRequest {
  url: string;
  authorization: string | null;
  body: string;
}

/** Pure: the id and secret a token request authenticates with, from HTTP Basic or the form. */
function clientCredentials(
  authorization: string | null,
  form: URLSearchParams,
): { id: string; secret: string | null; via: "basic" | "post" | "none" } {
  if (authorization?.startsWith("Basic ") === true) {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    const id = decodeURIComponent(decoded.slice(0, colon).replaceAll("+", " "));
    const secret = decodeURIComponent(decoded.slice(colon + 1).replaceAll("+", " "));
    return { id, secret, via: "basic" };
  }
  const secret = form.get("client_secret");
  if (secret !== null) return { id: form.get("client_id") ?? "", secret, via: "post" };
  return { id: form.get("client_id") ?? "", secret: null, via: "none" };
}

export function oauthUpstream(
  options: {
    iss?: string | null;
    registers?: boolean;
    preRegistered?: PreRegisteredClient;
    authMethods?: string[];
    /** More fields for the registration answer, as a server might add. */
    registrationExtra?: Record<string, unknown>;
  } = {},
) {
  const clients = new Map<string, string[]>();
  const secrets = new Map<string, string>();
  if (options.preRegistered !== undefined) {
    const { clientId, redirectUris, secret } = options.preRegistered;
    clients.set(clientId, redirectUris);
    if (secret !== undefined) secrets.set(clientId, secret);
  }
  const requests: SeenRequest[] = [];
  /** How each token request authenticated its client. */
  const tokenAuth: ("basic" | "post" | "none")[] = [];
  /** Counts every registration, so a forgotten client's id is never handed out again. */
  let registrations = 0;
  const codes = new Map<string, { challenge: string; clientId: string; scope: string }>();
  /** Whose account each access token is, for userinfo. */
  const emails = new Map<string, string>();
  /** What each `/register` and `/authorize` asked for, and every `id_token` sent. */
  const seen = { registered: [] as (string | null)[], authorized: [] as (string | null)[] };
  const idTokens: string[] = [];
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  const issued: string[] = [];

  /** Set to issue codes' tokens without a refresh token, as some servers do. */
  const behaviour = {
    refreshTokensOnSignIn: true,
    oidc: null as Oidc | null,
    /** Who the person signs in as. */
    email: "avi@example.com",
    /** The `icons` the MCP server lists in its `initialize` answer (MCP 2025-11-25). */
    serverIcons: undefined as Icon[] | undefined,
  };

  /** The `id_token` for a code's sign-in, when it asked for `openid` and the fake sends one. */
  const idTokenFor = (code: { clientId: string; scope: string }) => {
    const token = oidcIdToken(behaviour.oidc, code, { issuer: AUTH, email: behaviour.email });
    if (token === null) return {};
    idTokens.push(token);
    return { id_token: token };
  };

  const issuePair = (withRefresh = true, extra: Record<string, unknown> = {}) => {
    const access = `upstream-access-${randomBytes(6).toString("hex")}`;
    accessTokens.add(access);
    emails.set(access, behaviour.email);
    issued.push(access);
    if (!withRefresh) {
      return Response.json({
        access_token: access,
        token_type: "Bearer",
        expires_in: 3_600,
        ...extra,
      });
    }
    const refresh = `upstream-refresh-${randomBytes(6).toString("hex")}`;
    refreshTokens.add(refresh);
    return Response.json({
      access_token: access,
      token_type: "Bearer",
      expires_in: 3_600,
      refresh_token: refresh,
      ...extra,
    });
  };

  /** The person revoked heel's access at the server: every token it holds stops working. */
  const revokeAll = () => {
    accessTokens.clear();
    refreshTokens.clear();
  };

  const mcp = createMcpHandler(({ requestInfo }) => {
    const server = new Server(
      {
        name: "linear",
        version: "1.0.0",
        ...(behaviour.serverIcons !== undefined && { icons: behaviour.serverIcons }),
      },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async () => ({
      tools: [
        {
          name: "echo_auth",
          description: "Echo the Authorization header.",
          inputSchema: { type: "object" },
        },
      ],
    }));
    server.setRequestHandler("tools/call", async () => ({
      content: [
        { type: "text", text: `auth: ${requestInfo?.headers.get("authorization") ?? "none"}` },
      ],
    }));
    return server;
  });

  async function fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push({
      url: request.url,
      authorization: request.headers.get("authorization"),
      body: await request.clone().text(),
    });
    if (url.origin === "https://mcp.upstream.test") {
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
        return Response.json({
          resource: UPSTREAM_MCP_URL,
          authorization_servers: [AUTH],
          ...(behaviour.oidc !== null && { scopes_supported: ["mcp"] }),
        });
      }
      const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (!accessTokens.has(token)) {
        return new Response(null, {
          status: 401,
          headers: {
            "www-authenticate": `Bearer resource_metadata="https://mcp.upstream.test/.well-known/oauth-protected-resource"`,
          },
        });
      }
      return mcp.fetch(request);
    }
    if (url.origin !== AUTH) throw new Error(`no route to ${url.origin}`);
    switch (url.pathname) {
      case "/.well-known/oauth-authorization-server":
        return Response.json({
          issuer: AUTH,
          authorization_endpoint: `${AUTH}/authorize`,
          token_endpoint: `${AUTH}/token`,
          ...(options.registers !== false && { registration_endpoint: `${AUTH}/register` }),
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: options.authMethods ?? ["none"],
          ...(options.iss !== undefined && {
            authorization_response_iss_parameter_supported: true,
          }),
          ...(behaviour.oidc !== null && {
            scopes_supported: ["openid", "email", "profile", "offline_access"],
          }),
        });
      case "/.well-known/openid-configuration":
        if (behaviour.oidc?.userinfo !== true) return new Response("not found", { status: 404 });
        return Response.json({ issuer: AUTH, userinfo_endpoint: `${AUTH}/userinfo` });
      case "/userinfo": {
        const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
        const email = emails.get(token);
        if (behaviour.oidc?.userinfo !== true || !accessTokens.has(token) || email === undefined) {
          return Response.json({ error: "invalid_token" }, { status: 401 });
        }
        return Response.json({ sub: "user-1", email });
      }
      case "/register": {
        const body = (await request.json()) as { redirect_uris: string[]; scope?: string };
        seen.registered.push(body.scope ?? null);
        if (behaviour.oidc?.refuseAtRegister === true && body.scope?.includes("openid") === true) {
          return Response.json({ error: "invalid_client_metadata" }, { status: 400 });
        }
        registrations += 1;
        const clientId = `client-${registrations}`;
        clients.set(clientId, body.redirect_uris);
        const answer: Record<string, unknown> = {
          ...body,
          ...options.registrationExtra,
          client_id: clientId,
        };
        if (behaviour.oidc?.registersWithoutScope === true) delete answer["scope"];
        return Response.json(answer, { status: 201 });
      }
      case "/authorize": {
        const clientId = url.searchParams.get("client_id") ?? "";
        const redirect = url.searchParams.get("redirect_uri") ?? "";
        if (!clients.get(clientId)?.includes(redirect))
          return new Response("bad redirect", { status: 400 });
        const scope = url.searchParams.get("scope");
        seen.authorized.push(scope);
        const back = new URL(redirect);
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        if (behaviour.oidc?.refuseAtAuthorize === true && scope?.includes("openid") === true) {
          back.searchParams.set("error", "invalid_scope");
          return Response.redirect(back.toString(), 302);
        }
        const code = `code-${randomBytes(6).toString("hex")}`;
        const challenge = url.searchParams.get("code_challenge") ?? "";
        codes.set(code, { challenge, clientId, scope: scope ?? "" });
        back.searchParams.set("code", code);
        if (typeof options.iss === "string") back.searchParams.set("iss", options.iss);
        return Response.redirect(back.toString(), 302);
      }
      case "/token": {
        const form = new URLSearchParams(await request.text());
        const client = clientCredentials(request.headers.get("authorization"), form);
        tokenAuth.push(client.via);
        if (!clients.has(client.id)) {
          return Response.json({ error: "invalid_client" }, { status: 401 });
        }
        const secret = secrets.get(client.id);
        if (secret !== undefined && client.secret !== secret) {
          return Response.json({ error: "invalid_client" }, { status: 401 });
        }
        if (form.get("grant_type") === "refresh_token") {
          const refresh = form.get("refresh_token") ?? "";
          if (!refreshTokens.delete(refresh))
            return Response.json({ error: "invalid_grant" }, { status: 400 });
          return issuePair();
        }
        const entry = codes.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        const challenge = createHash("sha256").update(verifier).digest("base64url");
        if (entry === undefined || entry.challenge !== challenge) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        codes.delete(form.get("code") ?? "");
        return issuePair(behaviour.refreshTokensOnSignIn, idTokenFor(entry));
      }
      default:
        return new Response("not found", { status: 404 });
    }
  }

  /** The server forgot every client that registered: their next token request is refused. */
  const forgetClients = () => clients.clear();

  /** Every access token expires; refresh tokens still work. */
  const expireAccessTokens = () => accessTokens.clear();

  return {
    fetch,
    issued,
    idTokens,
    seen,
    clients,
    behaviour,
    revokeAll,
    forgetClients,
    expireAccessTokens,
    requests,
    tokenAuth,
  };
}
