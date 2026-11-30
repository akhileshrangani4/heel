import { Hono } from "hono";
import {
  agentForClient,
  agentNameProblem,
  plannedAgentForClient,
  registerClient,
} from "../../oauth/clients.ts";
import { redirectWith } from "../../oauth/rules.ts";
import {
  type Issued,
  issueCode,
  redeemCode,
  refreshTokens,
  type TokenPair,
} from "../../oauth/tokens.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  jsonBody,
  passkeyChallenge,
  passkeyFailed,
  renderPage,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
  viewerOf,
} from "../http.ts";
import { clientScript } from "../ui/client.ts";
import { connectPage } from "../ui/connect.ts";
import { chosenName, NAME_STATUS, readRequest } from "./oauth-request.ts";

/**
 * OAuth for cloud connectors. Claude, ChatGPT, Grok and other MCP hosts
 * add heel as a custom connector; MCP authorization makes heel's human plane
 * their authorization server and the agent plane the resource server.
 *
 * - `GET /.well-known/oauth-authorization-server`: metadata (RFC 8414).
 * - `POST /oauth/register`: dynamic client registration (RFC 7591).
 * - `GET /oauth/authorize`: the person signs in and sees what's asking.
 * - `POST /oauth/authorize/challenge`, `POST /oauth/authorize/confirm`: they
 *   connect with a passkey; the request's parameters ride in the signed
 *   challenge, and heel answers with a one-time code for the client.
 * - `POST /oauth/token`: code (with its PKCE verifier) or refresh token for a
 *   token pair. Access tokens last an hour; refresh tokens rotate.
 *
 * All of it answers 404 while `agent_public_url` isn't set.
 */

function metadata(issuer: URL) {
  const at = (path: string) => new URL(path, issuer).toString();
  return {
    issuer: issuer.origin,
    authorization_endpoint: at("/oauth/authorize"),
    token_endpoint: at("/oauth/token"),
    registration_endpoint: at("/oauth/register"),
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

function tokenResponse(pair: TokenPair) {
  return {
    access_token: pair.accessToken,
    token_type: "Bearer",
    expires_in: pair.expiresInSeconds,
    refresh_token: pair.refreshToken,
  };
}

export function oauthRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const agentPublicUrl = deps.agentPublicUrl;
  if (agentPublicUrl === null) return app;
  const signedIn = requireSession(deps);
  const csrf = requireCsrfHeader();

  app.get("/.well-known/oauth-authorization-server", (c) => c.json(metadata(deps.publicUrl)));

  app.post("/oauth/register", async (c) => {
    const body = await jsonBody(c);
    const method = stringField(body, "token_endpoint_auth_method") ?? "none";
    const uris = body?.["redirect_uris"];
    if (method !== "none") {
      return c.json(
        {
          error: "invalid_client_metadata",
          error_description: "heel only registers public clients",
        },
        400,
      );
    }
    if (!Array.isArray(uris) || !uris.every((uri) => typeof uri === "string")) {
      return c.json(
        { error: "invalid_redirect_uri", error_description: "redirect_uris must be a list" },
        400,
      );
    }
    const registered = registerClient(deps.db, {
      orgId: deps.orgId,
      name: stringField(body, "client_name") ?? "MCP client",
      redirectUris: uris,
      now: deps.now(),
    });
    if (!registered.ok) {
      return c.json({ error: registered.code, error_description: registered.message }, 400);
    }
    const { client } = registered;
    deps.log.info({ clientId: client.id, name: client.name }, "OAuth client registered");
    return c.json(
      {
        client_id: client.id,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1_000),
      },
      201,
    );
  });

  app.get("/oauth/authorize", signedIn, (c) => {
    const session = c.get("session");
    const read = readRequest(deps, agentPublicUrl, c.req.query());
    const page = (body: Parameters<typeof connectPage>[0]) =>
      renderPage(c, {
        title: "Connect an app",
        viewer: viewerOf(session),
        focus: true,
        body: connectPage(body),
        script: clientScript(session.csrfToken),
      });
    if (!read.ok) return page({ kind: "invalid", message: read.message });
    const { client, request } = read;
    const planned = plannedAgentForClient(deps.db, {
      orgId: deps.orgId,
      ownerId: session.userId,
      client,
    });
    if (planned === null) {
      return page({
        kind: "invalid",
        message: "heel couldn't find a free agent name for this app.",
      });
    }
    return page({
      kind: "ask",
      clientName: client.name,
      redirectHost: new URL(request.redirectUri).host,
      agentName: planned.name,
      newAgent: !planned.existing,
      request,
      declineHref: redirectWith(request.redirectUri, {
        error: "access_denied",
        ...(request.state !== "" && { state: request.state }),
      }),
    });
  });

  app.post("/oauth/authorize/challenge", signedIn, csrf, async (c) => {
    const body = await jsonBody(c);
    const read = readRequest(deps, agentPublicUrl, {
      client_id: stringField(body, "clientId"),
      redirect_uri: stringField(body, "redirectUri"),
      code_challenge: stringField(body, "codeChallenge"),
      code_challenge_method: "S256",
      state: stringField(body, "state"),
      resource: stringField(body, "resource"),
    });
    if (!read.ok) return c.json({ ok: false, message: read.message }, 400);
    const planned = plannedAgentForClient(deps.db, {
      orgId: deps.orgId,
      ownerId: c.get("session").userId,
      client: read.client,
    });
    if (planned === null) {
      return c.json(
        { ok: false, message: "heel couldn't find a free agent name for this app." },
        409,
      );
    }
    const agentName = chosenName(planned, stringField(body, "agentName"));
    if (!planned.existing) {
      const problem = agentNameProblem(deps.db, deps.orgId, agentName);
      if (problem !== null) {
        return c.json({ ok: false, message: problem.message }, NAME_STATUS[problem.code]);
      }
    }
    // The name rides in the signed challenge, so the agent gets exactly the name the passkey approved.
    return passkeyChallenge(c, deps, "connect", { ...read.request, agentName });
  });

  app.post("/oauth/authorize/confirm", signedIn, csrf, async (c) => {
    const session = c.get("session");
    const now = deps.now();
    const binding = await verifiedBinding(c, deps, "connect", now);
    if (binding === null) return passkeyFailed(c);
    // What is being connected comes from the signed challenge, never from this body.
    const read = readRequest(deps, agentPublicUrl, {
      client_id: binding["clientId"],
      redirect_uri: binding["redirectUri"],
      code_challenge: binding["codeChallenge"],
      code_challenge_method: "S256",
      state: binding["state"],
      resource: binding["resource"],
    });
    if (!read.ok) return c.json({ ok: false, message: read.message }, 400);
    const { client, request } = read;
    const boundName = binding["agentName"];
    if (boundName === undefined) {
      return c.json(
        { ok: false, message: "This page is out of date. Reload it and try again." },
        400,
      );
    }
    const connected = deps.db.transaction(
      (tx) => {
        const agent = agentForClient(tx, {
          orgId: deps.orgId,
          ownerId: session.userId,
          client,
          name: boundName,
          now,
        });
        if (!agent.ok) return agent;
        const issuedCode = issueCode(tx, {
          orgId: deps.orgId,
          clientId: client.id,
          agentId: agent.agentId,
          redirectUri: request.redirectUri,
          codeChallenge: request.codeChallenge,
          now,
        });
        return { ok: true as const, code: issuedCode, agentName: agent.name };
      },
      { behavior: "immediate" },
    );
    if (!connected.ok) {
      return c.json({ ok: false, message: connected.message }, NAME_STATUS[connected.code]);
    }
    const { code, agentName } = connected;
    deps.log.info({ clientId: client.id, agent: agentName, by: session.userId }, "app connected");
    return c.json({
      ok: true,
      message: `Connected as ${agentName}. Returning to the app…`,
      next: redirectWith(request.redirectUri, {
        code,
        ...(request.state !== "" && { state: request.state }),
      }),
    });
  });

  app.post("/oauth/token", async (c) => {
    const form = await c.req.parseBody();
    const field = (name: string) => stringField(form, name) ?? "";
    const now = deps.now();
    c.header("cache-control", "no-store");
    let issued: Issued;
    switch (field("grant_type")) {
      case "authorization_code":
        issued = redeemCode(deps.db, {
          orgId: deps.orgId,
          clientId: field("client_id"),
          code: field("code"),
          redirectUri: field("redirect_uri"),
          verifier: field("code_verifier"),
          now,
        });
        break;
      case "refresh_token":
        issued = refreshTokens(deps.db, {
          orgId: deps.orgId,
          refreshToken: field("refresh_token"),
          now,
        });
        break;
      default:
        return c.json({ error: "unsupported_grant_type" }, 400);
    }
    if (!issued.ok) {
      return c.json({ error: issued.code, error_description: issued.message }, 400);
    }
    return c.json(tokenResponse(issued.pair));
  });

  return app;
}
