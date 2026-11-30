import { expect } from "vitest";
import { UpstreamPool } from "../../src/definitions/mcp/upstream.ts";
import { definitionRegistry } from "../../src/definitions/registry.ts";
import { createAgentApp } from "../../src/gateway/app.ts";
import { createMcpSurface } from "../../src/gateway/mcp/server.ts";
import { createPipeline } from "../../src/gateway/pipeline/pipeline.ts";
import { SqliteApprovalStore } from "../../src/store/approvals.ts";
import { SqlitePauseStore } from "../../src/store/pauses.ts";
import {
  AGENT_URL,
  type Browser,
  type HumanPlaneHarness,
  PUBLIC_URL,
} from "../helpers/human-plane.ts";
import { captureLogger } from "../helpers/log.ts";
import { compileRules } from "../helpers/pipeline.ts";

/** heel's two planes and the person's consent, for the cloud connector tests. */

export const REDIRECT = "https://connector.example.com/oauth/callback";

/** heel's two planes, reached by host: agents.heel.example.com and heel.example.com. */
export function planes(h: HumanPlaneHarness) {
  const { logger } = captureLogger();
  const upstream = new UpstreamPool({ vault: null, log: logger });
  const pipeline = createPipeline({
    db: h.t.db,
    rules: { set: compileRules({ owner: "rules: []\n" }) },
    definitions: definitionRegistry({ upstream, gmail: null }),
    pauses: new SqlitePauseStore(),
    approvals: new SqliteApprovalStore(),
    log: logger,
    alerts: { raise: () => {} },
    watch: false,
  });
  const agentApp = createAgentApp({
    db: h.t.db,
    log: logger,
    // The human plane issues tokens on the harness clock; the agent plane must check them on it.
    now: () => h.clock.now,
    mcp: createMcpSurface({
      db: h.t.db,
      pipeline,
      definitions: definitionRegistry({ upstream, gmail: null }),
      log: logger,
      version: "test",
    }),
    oauth: { agentPublicUrl: AGENT_URL, authorizationServer: PUBLIC_URL },
  });
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const host = new URL(request.url).host;
    if (host === AGENT_URL.host) return agentApp.fetch(request);
    if (host === PUBLIC_URL.host) return h.app.fetch(request);
    throw new Error(`no route to ${host}`);
  };
}

/** The name the consent page's field starts with, or undefined when it shows none (a known client). */
export function plannedName(page: string): string | undefined {
  return /id="connect-agent-name" name="agentName" value="([^"]*)"/.exec(page)?.[1];
}

/** What the person does in the browser: open the authorize URL, connect with a passkey. */
export async function consent(h: HumanPlaneHarness, owner: Browser, url: URL): Promise<URL> {
  const page = await (await h.fetch(url.pathname + url.search, { as: owner })).text();
  expect(page).toContain("Connect Claude?");
  const agentName = plannedName(page);
  const q = url.searchParams;
  const done = await h.ceremony(
    owner,
    {
      url: "/oauth/authorize/challenge",
      body: {
        clientId: q.get("client_id"),
        redirectUri: q.get("redirect_uri"),
        codeChallenge: q.get("code_challenge"),
        state: q.get("state") ?? "",
        resource: q.get("resource") ?? AGENT_URL.toString(),
        ...(agentName !== undefined && { agentName }),
      },
    },
    "/oauth/authorize/confirm",
  );
  expect(done.status).toBe(200);
  return new URL(((await done.json()) as { next: string }).next);
}
