import { describe, expect, it } from "vitest";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/** #395: heel_propose_rules tells the agent when a rule names a tool its MCP account doesn't have. */

/** A rule object as an agent sends it; `then` is the rules file's own key. */
const ruleOf = (match: Record<string, unknown>) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  ({ match, then: "allow" });

const propose = (match: Record<string, unknown>) => ({
  name: "heel_propose_rules",
  arguments: { rules: [{ rule: ruleOf(match), why: "to tidy up notes" }] },
});

describe("heel_propose_rules and MCP tool names", () => {
  it("warns about a tool the account's server doesn't list, with the name it does", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.listTools();
    const result = await client.callTool(propose({ account: "notes", tool: "delete-note" }));
    expect(result.structuredContent).toMatchObject({
      status: "proposed",
      warnings: [
        'rule 1: notes has no tool "delete-note", so this rule never matches. Did you mean "delete_note"?',
      ],
    });
  });

  it("says nothing when the tool is there, or before heel has listed the server's tools", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const unlisted = await client.callTool(propose({ account: "notes", tool: "delete-note" }));
    expect(unlisted.structuredContent).not.toHaveProperty("warnings");
    await client.listTools();
    const right = await client.callTool(propose({ account: "notes", tool: "delete_note" }));
    expect(right.structuredContent).toMatchObject({ status: "proposed" });
    expect(right.structuredContent).not.toHaveProperty("warnings");
  });
});
