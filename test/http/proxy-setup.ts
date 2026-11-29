import { randomBytes } from "node:crypto";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { definitionRegistry } from "../../src/definitions/registry.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { createAgentApp } from "../../src/gateway/app.ts";
import { createPipeline } from "../../src/gateway/pipeline/pipeline.ts";
import { SqliteApprovalStore } from "../../src/store/approvals.ts";
import { SqlitePauseStore } from "../../src/store/pauses.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { KEY_BYTES } from "../../src/vault/crypto.ts";
import { Vault } from "../../src/vault/vault.ts";
import { captureLogger } from "../helpers/log.ts";
import { compileRules } from "../helpers/pipeline.ts";
import { testStore } from "../helpers/store.ts";

/** A tickets API behind the HTTP proxy, and the agent app that reaches it. */

export const OPENAPI = `openapi: 3.1.0
info: { title: Tickets, version: "1" }
paths:
  /tickets:
    get: { operationId: listTickets, x-heel-action: tickets.read, x-heel-kind: read }
    post: { operationId: createTicket, x-heel-action: tickets.create }
  /tickets/{id}:
    delete: { operationId: deleteTicket, x-heel-action: tickets.delete }
  /tickets/mine:
    get: { operationId: myTickets, x-heel-kind: read }
`;

export const TOKEN = "api-test-secret";

interface Seen {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

interface SetUpOptions {
  /** Answers instead of the default upstream. */
  respond?: (url: URL, init: RequestInit | undefined) => Response;
  auth?: string;
  baseUrl?: string;
  credential?: string;
}

function bodyText(init: RequestInit | undefined): string {
  if (init?.body === undefined) return "";
  return Buffer.from(init.body as Uint8Array).toString();
}

export function setUp(owner: string, options: SetUpOptions = {}) {
  const t = testStore();
  const vault = Vault.open(t.db, { bytes: randomBytes(KEY_BYTES), source: "test" });
  const seen: Seen[] = [];
  const upstream = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    seen.push({
      url: input.toString(),
      method: init?.method ?? "GET",
      headers,
      body: bodyText(init),
    });
    const url = new URL(input.toString());
    if (options.respond !== undefined) return options.respond(url, init);
    if (url.pathname.endsWith("/redirect")) {
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/", "set-cookie": "s=1" },
      });
    }
    return Response.json(
      { ok: true, echoed: TOKEN },
      { status: 201, headers: { "set-cookie": "s=1" } },
    );
  };
  connectAccount(
    t.db,
    vault,
    {
      orgId: t.orgId,
      ownerId: t.ownerId,
      provider: "http",
      alias: "tickets",
      credential: { type: "static", value: options.credential ?? TOKEN },
      http: {
        baseUrl: options.baseUrl ?? "https://api.example.com/v1",
        auth: options.auth ?? "bearer",
        openapi: OPENAPI,
      },
    },
    new Date(),
  );
  const { logger } = captureLogger();
  const pipeline = createPipeline({
    db: t.db,
    rules: { set: compileRules({ owner }) },
    definitions: definitionRegistry({
      upstream: new UpstreamPool({ vault: null, log: logger }),
      gmail: null,
      http: { vault, fetch: upstream },
    }),
    pauses: new SqlitePauseStore(),
    approvals: new SqliteApprovalStore(),
    log: logger,
    alerts: { raise: () => {} },
    watch: false,
  });
  const app = createAgentApp({ db: t.db, log: logger, http: { db: t.db, pipeline, log: logger } });
  const { token, agentId } = addAgent(
    t.db,
    { orgId: t.orgId, ownerId: t.ownerId, name: "inbox-bot" },
    new Date(),
  );
  const request = (path: string, init: RequestInit = {}) =>
    app.request(new URL(path, "http://localhost"), {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) },
    });
  const agent = {
    orgId: t.orgId,
    agentId,
    agentName: "inbox-bot",
    ownerId: t.ownerId,
    tokenId: "tok_1",
  };
  return { request, seen, t, pipeline, agent };
}

export const ALLOW_TICKETS = `rules:
  - match: { action: tickets.create }
    then: allow
  - match: { kind: read }
    then: allow
  - match: { action: tickets.delete }
    then: ask
`;
