import { describe, expect, it } from "vitest";
import { auditLog } from "../../src/store/schema/audit.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * The MCP agent plane (D5a), end to end with a real MCP client: what an
 * agent sees listed.
 */

describe("listing tools", () => {
  it("lists one account's tools under their own names, without output schemas, plus heel_status", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual([
      "search_notes",
      "delete_note",
      "echo_auth",
      "heel_status",
      "heel_accounts",
      "heel_history",
      "heel_propose_rules",
      "heel_request_connection",
      "heel_request_rename",
    ]);
    expect(tools.find((tool) => tool.name === "search_notes")).not.toHaveProperty("outputSchema");
    // The upstream's own heel_status is dropped; the one listed is heel's.
    expect(tools.find((tool) => tool.name === "heel_status")?.description).toMatch(
      /approval request/,
    );
  });

  it("lists every account's tools prefixed on /mcp?tools=direct", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp?tools=direct");

    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual([
      "notes__search_notes",
      "notes__delete_note",
      "notes__echo_auth",
      "heel_status",
      "heel_accounts",
      "heel_history",
      "heel_propose_rules",
      "heel_request_connection",
      "heel_request_rename",
    ]);
  });

  it("I-74: two accounts on the same kind of server are separate namespaces, and a call names one", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED, moreAccounts: ["archive"] });

    const direct = await (await h.connect("/mcp?tools=direct")).listTools();
    expect(direct.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["notes__search_notes", "archive__search_notes"]),
    );
    const onlyNotes = await (await h.connect("/mcp/notes")).listTools();
    expect(onlyNotes.tools.map((tool) => tool.name)).not.toContain("archive__search_notes");

    const client = await h.connect("/mcp?tools=direct");
    await client.callTool({ name: "archive__search_notes", arguments: {} });
    expect(h.t.db.select().from(auditLog).all()).toMatchObject([{ account: "archive" }]);
  });

  it("keeps bare /mcp for code mode, which needs the sandbox", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const response = await h.request("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${h.token}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(response.status).toBe(501);
    expect(await response.json()).toMatchObject({ message: expect.stringMatching(/tools=direct/) });
  });

  it("I-03: refuses a missing or unknown heel token before anything else", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    await expect(h.connect("/mcp/notes", { token: "not-a-heel-token" })).rejects.toThrow();
    expect((await h.request("/mcp/notes", { method: "POST" })).status).toBe(401);
    expect(h.upstream.calls).toEqual([]);
  });

  it("reads another owner's account, or one that doesn't exist, as unknown", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const response = await h.request("/mcp/someone-elses", {
      method: "POST",
      headers: { authorization: `Bearer ${h.token}` },
    });
    expect(response.status).toBe(404);
  });
});
