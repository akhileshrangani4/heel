import { describe, expect, it } from "vitest";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * When a connection request and the agent's waiting rule proposal name the
 * same account, both answers point at the request's page, where one passkey
 * approves both (#257). The agent sends its owner that one link.
 */

const APPROVALS = "https://heel.example.com/approvals";
// biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
const NO_MERGE = { match: { account: "gh-new", tool: "merge_pull_request" }, then: "deny" };

async function client() {
  const h = await mcpHarness({ owner: READS_ALLOWED, approvalsUrl: APPROVALS });
  const c = await h.connect("/mcp/notes");
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await c.callTool({ name, arguments: args });
    expect(result.isError).toBeFalsy();
    return result.structuredContent as Record<string, unknown>;
  };
  return {
    propose: () => call("heel_propose_rules", { rules: [{ rule: NO_MERGE, why: "you merge" }] }),
    request: () => call("heel_request_connection", { service: "github", alias: "gh-new" }),
  };
}

describe("one link for a connection and the rules that name it", () => {
  it("rules first: the request's answer points at its page, which shows the rules too", async () => {
    const agent = await client();
    const proposal = await agent.propose();
    expect(proposal["approveAt"]).toBe(
      `https://heel.example.com/proposals/${proposal["proposalId"]}`,
    );
    const request = await agent.request();
    expect(request["approveAt"]).toBe(`https://heel.example.com/requests/${request["requestId"]}`);
    expect(request["withRules"]).toBe(proposal["proposalId"]);
    // The agent plane can't see whether heel can write the owner's rules file, so the
    // answer promises the combined approval only where heel can add the rules.
    expect(request["message"]).toContain("when heel can add them there");
    expect(request["message"]).not.toContain("adds every rule");
  });

  it("connection first: the proposal's answer points at the request's page", async () => {
    const agent = await client();
    const request = await agent.request();
    expect(request["withRules"]).toBeUndefined();
    const proposal = await agent.propose();
    expect(proposal["approveAt"]).toBe(`https://heel.example.com/requests/${request["requestId"]}`);
    expect(proposal["withConnection"]).toBe(request["requestId"]);
    expect(proposal["message"]).toContain("when heel can add these there");
  });
});
