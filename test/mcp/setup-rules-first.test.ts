import { describe, expect, it } from "vitest";
import { setupPrompt } from "../../src/gateway/mcp/setup-prompt.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * Setup asks about rules before connections (#257): the agent proposes every
 * rule in one call, naming accounts it hasn't asked for yet, then requests
 * the connections.
 */

const APPROVALS = "https://heel.example.com/approvals";

type Answer = {
  waiting: { connections: { alias: string }[]; ruleProposals: { proposalId: string }[] };
};

describe("setup: rules before connections", () => {
  it("accepts rules for an account that isn't connected yet, then the request for it", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED, approvalsUrl: APPROVALS });
    const client = await h.connect("/mcp/notes");
    // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
    const rule = { match: { account: "github", tool: "merge_pull_request" }, then: "deny" };
    const proposed = await client.callTool({
      name: "heel_propose_rules",
      arguments: { rules: [{ rule, why: "you merge PRs yourself" }] },
    });
    expect(proposed.isError).toBeFalsy();
    const proposal = proposed.structuredContent as Record<string, unknown>;
    expect(proposal["approveAt"]).toBe(
      `https://heel.example.com/proposals/${proposal["proposalId"]}`,
    );
    const requested = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "github", alias: "github", why: "to review PRs" },
    });
    expect(requested.isError).toBeFalsy();
    const answer = (await client.callTool({ name: "heel_accounts", arguments: {} }))
      .structuredContent as Answer;
    expect(answer.waiting.ruleProposals.map((p) => p.proposalId)).toEqual([proposal["proposalId"]]);
    expect(answer.waiting.connections.map((c) => c.alias)).toEqual(["github"]);
  });

  it("has the prompt ask about rules first, in one proposal, before any connection", () => {
    const text = setupPrompt(null);
    const rules = text.indexOf("in one heel_propose_rules call");
    expect(rules).toBeGreaterThan(text.indexOf("reads run on their own, everything else asks me"));
    expect(rules).toBeLessThan(text.indexOf("call heel_request_connection"));
    // It names each service's writes, since the agent can't list actions before connecting.
    for (const action of ["merge_pull_request", "post_message", "create_event", "refund"]) {
      expect(text).toContain(action);
    }
    expect(text).toContain("say which starter rule decides each service");
    expect(text).not.toContain("If none are needed, say so");
  });
});
