import { describe, expect, it } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import type { AdminRequest } from "../../src/admin/protocol.ts";
import { authenticateAgent } from "../../src/gateway/agent-tokens.ts";
import { testStore } from "../helpers/store.ts";

/** `agent.rename` on the admin socket, behind `heel agent rename`. */

function setup() {
  const t = testStore();
  const stopped: string[] = [];
  const handle = createAdminHandler({
    db: t.db,
    orgId: t.orgId,
    vault: null,
    version: "test",
    publicUrl: new URL("https://heel.example.com"),
    backgroundScripts: { list: () => [], stopAgent: (agentId) => stopped.push(agentId) },
  });
  const call = (request: AdminRequest) => handle(request);
  return { t, stopped, call };
}

describe("agent.rename", () => {
  it("renames; the token still works and names the agent by its new name", async () => {
    const { t, stopped, call } = setup();
    const added = await call({ method: "agent.add", params: { name: "claude-code-heel" } });
    if (!added.ok) throw new Error(added.error.message);
    const { token, agentId } = added.result as { token: string; agentId: string };
    const renamed = await call({
      method: "agent.rename",
      params: { name: "claude-code-heel", to: "mbp16" },
    });
    expect(renamed).toEqual({ ok: true, result: { name: "claude-code-heel", to: "mbp16" } });
    expect(authenticateAgent(t.db, `Bearer ${token}`)).toMatchObject({
      ok: true,
      agent: { agentId, agentName: "mbp16" },
    });
    // Its background scripts hold the old name, so they stop.
    expect(stopped).toEqual([agentId]);
  });

  it("answers a taken, malformed or missing name with a typed error", async () => {
    const { call } = setup();
    await call({ method: "agent.add", params: { name: "a" } });
    await call({ method: "agent.add", params: { name: "b" } });
    expect(await call({ method: "agent.rename", params: { name: "a", to: "b" } })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(
      await call({ method: "agent.rename", params: { name: "a", to: "no spaces" } }),
    ).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(
      await call({ method: "agent.rename", params: { name: "nobody", to: "c" } }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});
