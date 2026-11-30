import { describe, expect, it } from "vitest";
import { addAgent, renameAgent } from "../../src/gateway/agents.ts";
import { rejectRequest } from "../../src/store/agent-requests.ts";
import { findAgentByName, revokeAgent } from "../../src/store/agents.ts";
import { pause } from "../../src/store/pauses.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * heel_request_rename on the MCP agent plane: an agent asks its owner for a
 * new name. Nothing changes until the owner approves it with a passkey.
 */

describe("heel_request_rename", () => {
  const ask = { name: "mbp16-claude-code", why: "so approvals say which machine asks" };
  const rows = (h: Awaited<ReturnType<typeof mcpHarness>>) =>
    h.t.db.select().from(agentRequests).all();

  it("stores a request for the agent's owner, and the agent keeps its name", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({ name: "heel_request_rename", arguments: ask });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: "requested" });
    expect(rows(h)).toEqual([
      expect.objectContaining({
        ownerId: h.t.ownerId,
        kind: "rename",
        status: "pending",
        details: { from: "inbox-bot", to: "mbp16-claude-code" },
        why: "so approvals say which machine asks",
      }),
    ]);
    expect(findAgentByName(h.t.db, h.t.orgId, "inbox-bot")).not.toBeNull();
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16-claude-code")).toBeNull();
  });

  it("refuses at once a name that isn't valid, is its own, or another agent has", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "repo-bot" }, new Date());
    const client = await h.connect("/mcp/notes");
    for (const name of ["bad name!", "-dash", "inbox-bot", "repo-bot", "x".repeat(65)]) {
      const result = await client.callTool({ name: "heel_request_rename", arguments: { name } });
      expect(result.isError, name).toBe(true);
    }
    expect(rows(h)).toEqual([]);
  });

  it("I-76: refuses a name another agent was renamed away from, or a revoked agent had", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const now = new Date();
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "old-bot" }, now);
    renameAgent(h.t.db, { orgId: h.t.orgId, from: "old-bot", to: "new-bot" }, now);
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "gone-bot" }, now);
    revokeAgent(h.t.db, h.t.orgId, "gone-bot", now);
    const client = await h.connect("/mcp/notes");
    for (const name of ["old-bot", "gone-bot"]) {
      const result = await client.callTool({ name: "heel_request_rename", arguments: { name } });
      expect(result.structuredContent, name).toMatchObject({
        status: "refused",
        problem: `the name "${name}" is taken: another agent has it or had it`,
      });
    }
    expect(rows(h)).toEqual([]);
  });

  it("replaces its waiting rename, and shares the caps with connection requests", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool({ name: "heel_request_rename", arguments: ask });
    await client.callTool({ name: "heel_request_rename", arguments: { name: "mbp16" } });
    expect(rows(h).map((r) => [r.status, r.details])).toEqual([
      ["superseded", { from: "inbox-bot", to: "mbp16-claude-code" }],
      ["pending", { from: "inbox-bot", to: "mbp16" }],
    ]);
    for (const n of [1, 2, 3, 4]) {
      await client.callTool({
        name: "heel_request_connection",
        arguments: { service: "gmail", alias: `gmail-${n}` },
      });
    }
    // Five wait: asking for another connection is refused, and a rename still replaces its own.
    const sixth = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "gmail", alias: "gmail-5" },
    });
    expect(sixth.structuredContent).toMatchObject({ status: "refused" });
    const again = await client.callTool({ name: "heel_request_rename", arguments: ask });
    expect(again.structuredContent).toMatchObject({ status: "requested" });
  });

  it("can't flood its owner by asking again and again", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    for (let i = 0; i < 10; i++) {
      const result = await client.callTool({ name: "heel_request_rename", arguments: ask });
      expect(result.structuredContent).toMatchObject({ status: "requested" });
    }
    const eleventh = await client.callTool({ name: "heel_request_rename", arguments: ask });
    expect(eleventh.structuredContent).toMatchObject({ status: "refused" });
  });

  it("keeps its why to one line of plain text", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool({
      name: "heel_request_rename",
      arguments: { ...ask, why: `machine‮enihcam‬\nname ${"x".repeat(300)}` },
    });
    const [row] = rows(h);
    expect(row?.why).toBe(`machine enihcam name ${"x".repeat(300)}`.slice(0, 200));
  });

  it("refuses while the agent is paused", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    pause(h.t.db, h.t.orgId, { scope: "global", target: "" }, h.t.ownerId, new Date());
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({ name: "heel_request_rename", arguments: ask });
    expect(result.structuredContent).toMatchObject({ status: "paused" });
    expect(rows(h)).toEqual([]);
  });

  it("I-03: a revoked agent can't ask", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    revokeAgent(h.t.db, h.t.orgId, "inbox-bot", new Date());
    await expect(client.callTool({ name: "heel_request_rename", arguments: ask })).rejects.toThrow(
      /token_refused/,
    );
    expect(rows(h)).toEqual([]);
  });

  it("heel_accounts lists the waiting rename, and a wait answers once the owner decides it", async () => {
    const h = await mcpHarness({
      owner: READS_ALLOWED,
      approvalWait: { windowMs: () => 5_000, pollMs: 10, beatMs: 30 },
    });
    const client = await h.connect("/mcp/notes");
    await client.callTool({ name: "heel_request_rename", arguments: ask });
    const listed = await client.callTool({ name: "heel_accounts", arguments: {} });
    expect(listed.structuredContent).toMatchObject({
      waiting: { connections: [], rename: { name: "mbp16-claude-code" } },
    });
    const waiting = client.callTool({ name: "heel_accounts", arguments: { wait: true } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const [row] = rows(h);
    if (row === undefined) throw new Error("no request stored");
    rejectRequest(h.t.db, row, h.t.ownerId, new Date());
    const answer = (await waiting).structuredContent as Record<string, Record<string, unknown>>;
    expect(answer["wait"]).toMatchObject({ outcome: "changed" });
    expect(answer["waiting"]).not.toHaveProperty("rename");
  });
});
