import { describe, expect, it } from "vitest";
import { checkTunnel } from "../../src/cli/tunnel-check.ts";
import { createAgentApp } from "../../src/gateway/app.ts";
import { captureLogger } from "../helpers/log.ts";
import { testStore } from "../helpers/store.ts";

/**
 * #384: heel status's tunnel check against heel's real agent plane, served in
 * process, so a change to what the agent plane answers can't make an exposed
 * hostname read as "doesn't reach heel".
 */

const LISTEN = {
  agent: { host: "127.0.0.1", port: 7300 },
  human: { host: "127.0.0.1", port: 7301 },
};

/** The approval hostname answers the tunnel's 404; every agent hostname goes to `app`. */
function through(app: ReturnType<typeof createAgentApp>) {
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (new URL(url).hostname === "heel.example.com") return new Response("", { status: 404 });
    return app.request(url, init);
  };
}

describe("heel status against heel's own agent plane (#384)", () => {
  it("reads agent_public_url's 401 without a token as reaching heel", async () => {
    const { db } = testStore();
    const app = createAgentApp({
      db,
      log: captureLogger().logger,
      oauth: {
        agentPublicUrl: new URL("https://heel-agents.example.com"),
        authorizationServer: new URL("https://heel.example.com"),
      },
    });
    expect((await app.request("https://heel-agents.example.com/mcp")).status).toBe(401);
    const status = await checkTunnel(
      {
        publicUrl: new URL("https://heel.example.com"),
        agentPublicUrl: new URL("https://heel-agents.example.com"),
        listen: LISTEN,
      },
      through(app),
    );
    expect(status.rows).toContainEqual(["Agent URL", "https://heel-agents.example.com/mcp"]);
    expect(status.problems).toEqual([]);
  });

  it("reads the 403 for a name heel no longer serves as still reaching heel", async () => {
    const { db } = testStore();
    // Restarted without agent_public_url, while a tunnel still routes the old name to it.
    const app = createAgentApp({ db, log: captureLogger().logger });
    expect((await app.request("https://heel-agents.example.com/mcp")).status).toBe(403);
    const status = await checkTunnel(
      { publicUrl: new URL("https://heel.example.com"), agentPublicUrl: null, listen: LISTEN },
      through(app),
    );
    expect(status.problems).toHaveLength(1);
    expect(status.problems[0]).toContain(
      "heel-agents.example.com still reaches heel's agent plane",
    );
  });
});
