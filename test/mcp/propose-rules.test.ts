import { describe, expect, it } from "vitest";
import { pause } from "../../src/store/pauses.ts";
import { ruleProposals } from "../../src/store/schema/proposals.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/** heel_propose_rules on the MCP agent plane (D5a), end to end with a real MCP client. */

/** A rule object as an agent sends it; `then` is the rules file's own key. */
const ruleOf = (fields: Record<string, unknown>, decision: string) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  Object.fromEntries([...Object.entries(fields), ["then", decision]]);

describe("heel_propose_rules", () => {
  const proposal = {
    rules: [
      {
        rule: ruleOf({ name: "delete-notes", match: { tool: "delete_note" } }, "allow"),
        why: "so I can tidy duplicate notes",
      },
    ],
    reason: "Cleaning up the notes you asked about",
  };

  it("stores a proposal for the agent's owner and says nothing changes yet", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({ name: "heel_propose_rules", arguments: proposal });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: "proposed" });
    const [row] = h.t.db.select().from(ruleProposals).all();
    expect(row).toMatchObject({
      ownerId: h.t.ownerId,
      status: "pending",
      reason: "Cleaning up the notes you asked about",
    });
    expect(row?.rules[0]?.why).toBe("so I can tidy duplicate notes");
  });

  it("refuses a rule with no why, saying what to add (2.2)", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    for (const why of [undefined, "   "]) {
      const result = await client.callTool({
        name: "heel_propose_rules",
        arguments: {
          rules: [
            {
              rule: ruleOf({ match: { tool: "search_notes" } }, "allow"),
              ...(why === undefined ? {} : { why }),
            },
          ],
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.structuredContent)).toContain(
        "rules.0.why: say in one plain sentence why",
      );
    }
    expect(h.t.db.select().from(ruleProposals).all()).toEqual([]);
  });

  it("answers what's wrong with an invalid rule, and stores nothing", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp?tools=direct");
    const result = await client.callTool({
      name: "heel_propose_rules",
      arguments: { rules: [{ rule: ruleOf({ match: { tooll: "x" } }, "allow"), why: "w" }] },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.structuredContent)).toContain("tooll");
    expect(h.t.db.select().from(ruleProposals).all()).toEqual([]);
  });

  it("takes workdirs for the agent's own heel run, checking only the path's form", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const { tools } = await client.listTools();
    const schema = tools.find((tool) => tool.name === "heel_propose_rules")?.inputSchema as {
      properties: Record<string, unknown>;
    };
    expect(Object.keys(schema.properties)).toContain("workdirs");
    const result = await client.callTool({
      name: "heel_propose_rules",
      arguments: { workdirs: [{ path: "/home/me/code", why: "to run your tests" }] },
    });
    expect(result.structuredContent).toMatchObject({ status: "proposed" });
    const [row] = h.t.db.select().from(ruleProposals).all();
    expect(row?.workdirs).toEqual([{ path: "/home/me/code", why: "to run your tests" }]);
    const relative = await client.callTool({
      name: "heel_propose_rules",
      arguments: { workdirs: [{ path: "code" }] },
    });
    expect(relative.isError).toBe(true);
    expect(JSON.stringify(relative.structuredContent)).toContain("workdirs.0");
  });

  it("refuses while the agent is paused", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    pause(h.t.db, h.t.orgId, { scope: "global", target: "" }, h.t.ownerId, new Date());
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({ name: "heel_propose_rules", arguments: proposal });
    expect(result.structuredContent).toMatchObject({ status: "paused" });
    expect(h.t.db.select().from(ruleProposals).all()).toEqual([]);
  });
});
