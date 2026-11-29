import { describe, expect, it } from "vitest";
import { SqliteApprovalStore } from "../../src/store/approvals.ts";
import { decideApproval } from "../../src/store/decide-approval.ts";
import { pause, SqlitePauseStore } from "../../src/store/pauses.ts";
import { approvals } from "../../src/store/schema/approvals.ts";
import { auditLog } from "../../src/store/schema/audit.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * The MCP agent plane (D5a), end to end with a real MCP client: what
 * happens to an agent's calls.
 */

/** The structured decision on a non-allowed result. */
function decisionOf(result: unknown): Record<string, unknown> {
  return (result as { structuredContent: Record<string, unknown> }).structuredContent;
}

describe("calling tools", () => {
  it("runs an allowed call upstream and returns its result", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    const result = await client.callTool({ name: "search_notes", arguments: { query: "q3" } });

    expect(result).toMatchObject({ content: [{ type: "text", text: "ran search_notes" }] });
    expect(result.isError).toBeFalsy();
    expect(h.upstream.calls).toEqual([{ name: "search_notes", arguments: { query: "q3" } }]);
  });

  it("I-10: denies a call no rule matches, as a tool error the model can read; nothing runs", async () => {
    const h = await mcpHarness({ owner: "rules: []\n" });
    const client = await h.connect("/mcp?tools=direct");

    const result = await client.callTool({ name: "notes__search_notes", arguments: {} });

    expect(result.isError).toBe(true);
    expect(decisionOf(result)).toMatchObject({
      status: "denied",
      reason: "no_rule_matched",
      rule: null,
    });
    expect(JSON.parse((result.content as { text: string }[])[0]?.text ?? "")).toEqual(
      decisionOf(result),
    );
    expect(h.upstream.calls).toEqual([]);
  });

  it("I-20: a passthrough tool is never kind: read, so a read rule doesn't allow it", async () => {
    const h = await mcpHarness({ owner: "rules:\n  - match: { kind: read }\n    then: allow\n" });
    const client = await h.connect("/mcp/notes");

    const result = await client.callTool({ name: "search_notes", arguments: {} });

    expect(decisionOf(result)).toMatchObject({ status: "denied", reason: "no_rule_matched" });
    expect(h.upstream.calls).toEqual([]);
  });

  it("denies a tool the upstream doesn't list now, even one a rule names", async () => {
    const h = await mcpHarness({
      owner: "rules:\n  - match: { tool: drop_all }\n    then: allow\n",
    });
    const client = await h.connect("/mcp/notes");

    const result = await client.callTool({ name: "drop_all", arguments: {} });

    expect(decisionOf(result)).toMatchObject({ status: "denied", reason: "unsupported" });
    expect(h.upstream.calls).toEqual([]);
  });

  it("I-50, I-53: an ask returns pending at once; heel_status reads it; the identical re-send runs once approved", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    const first = await client.callTool({ name: "delete_note", arguments: { id: "n1" } });
    const pending = decisionOf(first);
    expect(pending).toMatchObject({ status: "pending", check: "heel_status" });
    expect(h.notified).toEqual([pending["approvalId"]]);
    expect(h.upstream.calls).toEqual([]);

    const status = await client.callTool({
      name: "heel_status",
      arguments: { approval_id: pending["approvalId"] },
    });
    expect(status.structuredContent).toEqual({
      approvalId: pending["approvalId"],
      status: "pending",
    });

    const row = h.t.db.select().from(approvals).get();
    if (row === undefined) throw new Error("no approval row");
    decideApproval(h.t.db, new SqliteApprovalStore(), new SqlitePauseStore(), {
      approver: { orgId: h.t.orgId, userId: h.t.ownerId, role: "admin" },
      approvalId: row.id,
      callHash: row.callHash,
      intent: "approve",
      standing: null,
      now: new Date(),
    });

    const rerun = await client.callTool({ name: "delete_note", arguments: { id: "n1" } });
    expect(rerun.isError).toBeFalsy();
    expect(h.upstream.calls).toEqual([{ name: "delete_note", arguments: { id: "n1" } }]);
  });

  it("I-60: a paused agent gets paused, and nothing reaches the upstream", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    pause(h.t.db, h.t.orgId, { scope: "global", target: "" }, h.t.ownerId, new Date());
    const client = await h.connect("/mcp/notes");

    const result = await client.callTool({ name: "search_notes", arguments: {} });

    expect(decisionOf(result)).toMatchObject({ status: "paused", scope: "global" });
    expect(h.upstream.calls).toEqual([]);
  });

  it("I-02: sends the account's credential upstream as a bearer, and never returns it to the agent", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED, upstreamToken: "upstream-test-token" });
    const client = await h.connect("/mcp/notes");

    const result = await client.callTool({ name: "echo_auth", arguments: {} });

    // The upstream received it…
    expect(h.upstream.calls).toHaveLength(1);
    // …but the agent only sees it redacted.
    expect(JSON.stringify(result)).not.toContain("upstream-test-token");
    expect(result).toMatchObject({
      content: [{ text: "auth: Bearer [redacted by heel]" }],
    });
  });

  it("carries the run id from _meta['heel/runId']", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    await client.callTool({
      name: "search_notes",
      arguments: {},
      _meta: { "heel/runId": "run-42" },
    });

    expect(h.t.db.select().from(auditLog).all()).toMatchObject([
      { kind: "allow", runId: "run-42" },
    ]);
  });

  it("offers heel_reason on every account tool, but not on heel_status", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    const { tools } = await client.listTools();

    for (const tool of tools.filter((t) => !t.name.startsWith("heel_"))) {
      expect(tool.inputSchema.properties).toHaveProperty("heel_reason");
      expect(tool.inputSchema.required ?? []).not.toContain("heel_reason");
    }
    expect(tools.find((t) => t.name === "heel_status")?.inputSchema.properties).not.toHaveProperty(
      "heel_reason",
    );
  });

  it("takes heel_reason out of the arguments: the upstream and the audit never see it", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    await client.callTool({
      name: "search_notes",
      arguments: { query: "q3", heel_reason: "Finding the Q3 notes you asked for" },
    });

    expect(h.upstream.calls).toEqual([{ name: "search_notes", arguments: { query: "q3" } }]);
    expect(JSON.stringify(h.t.db.select().from(auditLog).all())).not.toContain("Q3 notes");
  });

  it("stores the first reason on the request; a re-send with new words joins it and runs once approved", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    const first = await client.callTool({
      name: "delete_note",
      arguments: { id: "n1", heel_reason: "  Removing the duplicate note  " },
    });
    const again = await client.callTool({
      name: "delete_note",
      arguments: { id: "n1", heel_reason: "Cleaning up, as you asked" },
    });
    expect(decisionOf(again)["approvalId"]).toBe(decisionOf(first)["approvalId"]);
    expect(h.notified).toHaveLength(1);

    const rows = h.t.db.select().from(approvals).all();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    if (row === undefined) throw new Error("no approval row");
    expect(row.reason).toBe("Removing the duplicate note");
    expect(JSON.stringify(row.call)).not.toContain("heel_reason");

    decideApproval(h.t.db, new SqliteApprovalStore(), new SqlitePauseStore(), {
      approver: { orgId: h.t.orgId, userId: h.t.ownerId, role: "admin" },
      approvalId: row.id,
      callHash: row.callHash,
      intent: "approve",
      standing: null,
      now: new Date(),
    });
    const rerun = await client.callTool({
      name: "delete_note",
      arguments: { id: "n1", heel_reason: "Yet another wording" },
    });
    expect(rerun.isError).toBeFalsy();
    expect(h.upstream.calls).toEqual([{ name: "delete_note", arguments: { id: "n1" } }]);
  });

  it("records the client the agent connected with on its request", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    await client.callTool({ name: "delete_note", arguments: { id: "n1" } });

    expect(h.t.db.select().from(approvals).get()?.client).toBe("test-agent");
  });

  it("answers an unknown direct tool name with a protocol error", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp?tools=direct");

    await expect(client.callTool({ name: "no-separator", arguments: {} })).rejects.toThrow(
      /Unknown tool/,
    );
  });
});
