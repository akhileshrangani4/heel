import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { hashAgentToken } from "../../src/gateway/agent-tokens.ts";
import { addAgent, renameAgent } from "../../src/gateway/agents.ts";
import { agentForClient, plannedAgentForClient, registerClient } from "../../src/oauth/clients.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { AgentError, findAgentByName, revokeAgent } from "../../src/store/agents.ts";
import { reserveCount } from "../../src/store/counts.ts";
import { countEvents } from "../../src/store/schema/controls.ts";
import { agentTokens } from "../../src/store/schema/org.ts";
import { ruleProposals } from "../../src/store/schema/proposals.ts";
import { testStore } from "../helpers/store.ts";
import { ruleOf } from "../proposals/helpers.ts";

const NOW = new Date("2026-11-29T12:00:00Z");

function setup() {
  const t = testStore();
  const add = (name: string) => addAgent(t.db, { orgId: t.orgId, ownerId: t.ownerId, name }, NOW);
  const rename = (from: string, to: string) => renameAgent(t.db, { orgId: t.orgId, from, to }, NOW);
  return { t, add, rename };
}

describe("renaming an agent", () => {
  it("keeps its id and token, and finds it by the new name only", () => {
    const { t, add, rename } = setup();
    const issued = add("claude-code-heel");
    expect(rename("claude-code-heel", "mbp16")).toMatchObject({
      ok: true,
      from: "claude-code-heel",
      to: "mbp16",
    });
    expect(findAgentByName(t.db, t.orgId, "mbp16")?.id).toBe(issued.agentId);
    expect(findAgentByName(t.db, t.orgId, "claude-code-heel")).toBeNull();
    const token = t.db
      .select()
      .from(agentTokens)
      .where(eq(agentTokens.tokenHash, hashAgentToken(issued.token)))
      .get();
    expect(token?.agentId).toBe(issued.agentId);
    expect(token?.revokedAt).toBeNull();
  });

  it("refuses a bad name, the same name, a missing agent and a revoked one", () => {
    const { t, add, rename } = setup();
    add("bot");
    add("gone");
    revokeAgent(t.db, t.orgId, "gone", NOW);
    expect(rename("bot", "bad name!")).toMatchObject({ ok: false, code: "invalid_name" });
    expect(rename("bot", "bot")).toMatchObject({ ok: false, code: "invalid_name" });
    expect(rename("nobody", "x")).toMatchObject({ ok: false, code: "not_found" });
    expect(rename("gone", "back")).toMatchObject({ ok: false, code: "revoked" });
    expect(rename("bot", "gone")).toMatchObject({ ok: false, code: "name_taken" });
    expect(findAgentByName(t.db, t.orgId, "bot")).not.toBeNull();
  });

  it("lets the agent take back a name it had", () => {
    const { t, add, rename } = setup();
    const { agentId } = add("first");
    expect(rename("first", "typo")).toMatchObject({ ok: true });
    expect(rename("typo", "first")).toMatchObject({ ok: true });
    expect(findAgentByName(t.db, t.orgId, "first")?.id).toBe(agentId);
    // "typo" is now the retired one.
    expect(() => add("typo")).toThrow(AgentError);
  });

  it("I-76: a rename never frees a name for another agent", () => {
    const { t, add, rename } = setup();
    add("claude");
    add("other");
    expect(rename("claude", "mbp16")).toMatchObject({ ok: true });
    // Not for a new agent.
    expect(() => add("claude")).toThrow(/taken/);
    // Not for another agent's rename.
    expect(rename("other", "claude")).toMatchObject({ ok: false, code: "name_taken" });
    // Not for an OAuth client that calls itself "claude": it gets "claude-2".
    const registered = registerClient(t.db, {
      orgId: t.orgId,
      name: "Claude",
      redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
      now: NOW,
    });
    if (!registered.ok) throw new Error(registered.message);
    const client = registered.client;
    const who = { orgId: t.orgId, ownerId: t.ownerId, client };
    expect(plannedAgentForClient(t.db, who)).toEqual({ name: "claude-2", existing: false });
    const made = t.db.transaction((tx) =>
      agentForClient(tx, { ...who, name: "claude-2", now: NOW }),
    );
    expect(made).toMatchObject({ ok: true, name: "claude-2" });
    // The client's own agent, renamed, is still the one it reconnects as.
    expect(rename("claude-2", "laptop")).toMatchObject({ ok: true });
    expect(plannedAgentForClient(t.db, who)).toEqual({ name: "laptop", existing: true });
  });

  it("rewrites heel's pending suggestions and recent count facts to the new name", () => {
    const { t, add, rename } = setup();
    const { agentId } = add("old-bot");
    const proposed = proposeRules(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, agentId },
      {
        rules: [
          {
            rule: ruleOf({ match: { agent: "old-bot", account: "gmail" } }, "allow"),
            why: "You did.",
          },
        ],
        reason: "heel suggested this",
      },
      NOW,
      { by: "heel", before: "h" },
    );
    if (!proposed.ok) throw new Error(proposed.message);
    reserveCount(t.db, {
      orgId: t.orgId,
      agentId,
      runId: null,
      facts: { agent: "old-bot", account: "gmail" },
      items: 1,
      at: NOW,
    });
    expect(rename("old-bot", "new-bot")).toMatchObject({ ok: true });
    const row = t.db
      .select()
      .from(ruleProposals)
      .where(eq(ruleProposals.id, proposed.proposalId))
      .get();
    expect(row?.rules[0]?.rule).toEqual(
      ruleOf({ match: { agent: "new-bot", account: "gmail" } }, "allow"),
    );
    const event = t.db.select().from(countEvents).where(eq(countEvents.agentId, agentId)).get();
    expect(event?.fields).toMatchObject({ agent: "new-bot", account: "gmail" });
  });
});
