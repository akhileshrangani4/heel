import { describe, expect, it } from "vitest";
import { KEY_HELP, KEY_SERVICES } from "../../src/requests/connection.ts";
import { closeConnectedRequests } from "../../src/store/agent-requests-connected.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { connected } from "../helpers/connect.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * heel_request_connection's key help (#256): where the owner makes a key, the
 * least it needs and the command that hands it to heel. And a request closes
 * when the owner connects the same name another way.
 */

const APPROVALS = "https://heel.example.com/approvals";

describe("heel_request_connection key help", () => {
  it("I-02: answers a key service with heel's fixed key help and the request's page, never a credential", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED, approvalsUrl: APPROVALS });
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "github", alias: "github-work", why: "to review PRs" },
    });
    expect(result.isError).toBeFalsy();
    const answer = result.structuredContent as Record<string, unknown>;
    expect(answer["approveAt"]).toBe(`https://heel.example.com/requests/${answer["requestId"]}`);
    expect(answer["keyHelp"]).toEqual({
      login: {
        command: "gh auth token | heel connect github --as github-work --credential-stdin",
        note: KEY_HELP.github.login,
      },
      url: KEY_HELP.github.url,
      permissions: KEY_HELP.github.permissions,
      command: "heel connect github --as github-work --credential-stdin",
      tradeoff: KEY_HELP.github.tradeoff,
    });
    // The agent's own words never reach the command its owner runs.
    expect(JSON.stringify(answer["keyHelp"])).not.toContain("review");
  });

  it("#390: leads GitHub with the owner's gh login and offers the fine-grained key for finer control", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "github", alias: "github" },
    });
    const answer = result.structuredContent as Record<string, unknown>;
    const help = answer["keyHelp"] as { login: { note: string }; tradeoff: string };
    expect(help.login.note).toContain("nothing to make, and heel's rules decide");
    expect(help.login.note).toContain("revoking GitHub CLI on GitHub does");
    expect(help.tradeoff).toContain("lets GitHub itself limit");
    expect(answer["message"]).toMatch(/^With keyHelp\.login \(GitHub\), offer that first/);
    expect(answer["message"]).toContain("never --show-token");

    const slack = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "slack", alias: "slack" },
    });
    const slackAnswer = slack.structuredContent as Record<string, unknown>;
    expect(slackAnswer["keyHelp"]).not.toHaveProperty("login");
    expect(slackAnswer["message"]).toMatch(/^Tell your owner where to make the key/);
    expect(slackAnswer["message"]).not.toContain("keyHelp.login");
  });

  it("gives no key help for a service people sign in to, and no page without a public URL", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "gmail", alias: "gmail-work" },
    });
    const answer = result.structuredContent as Record<string, unknown>;
    expect(answer["keyHelp"]).toBeUndefined();
    expect(answer["approveAt"]).toBeUndefined();
  });

  it("has key help for every key service, with an https page", () => {
    for (const service of KEY_SERVICES) {
      expect(new URL(KEY_HELP[service].url).protocol, service).toBe("https:");
      expect(KEY_HELP[service].permissions, service).not.toBe("");
    }
  });
});

describe("a request the owner connects another way", () => {
  async function asked(alias: string, service = "github", extra: Record<string, unknown> = {}) {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool({
      name: "heel_request_connection",
      arguments: { service, alias, ...extra },
    });
    return h;
  }
  const mcpAt = (h: Awaited<ReturnType<typeof mcpHarness>>, url: string) =>
    connected(
      h.t.db,
      h.vault,
      { orgId: h.t.orgId, ownerId: h.t.ownerId, provider: "mcp", alias: "wiki", url },
      new Date(),
    );
  const statusOf = (h: Awaited<ReturnType<typeof mcpHarness>>) =>
    h.t.db.select().from(agentRequests).all()[0];

  it("I-56: closes as connected, not approved, when the owner runs heel connect with the same name and service", async () => {
    const h = await asked("github-work");
    const account = connected(
      h.t.db,
      h.vault,
      {
        orgId: h.t.orgId,
        ownerId: h.t.ownerId,
        provider: "github",
        alias: "github-work",
        credential: { type: "static", value: "a-token" },
      },
      new Date(),
    );
    expect(statusOf(h)).toMatchObject({
      status: "connected",
      decidedBy: null,
      accountId: account.accountId,
    });
  });

  it("stays waiting when the name matches but the service doesn't", async () => {
    const h = await asked("work", "linear");
    connected(
      h.t.db,
      h.vault,
      {
        orgId: h.t.orgId,
        ownerId: h.t.ownerId,
        provider: "github",
        alias: "work",
        credential: { type: "static", value: "a-token" },
      },
      new Date(),
    );
    expect(statusOf(h)?.status).toBe("pending");
  });

  it("closes only the owner's own requests", async () => {
    const h = await asked("github-work");
    const closed = closeConnectedRequests(
      h.t.db,
      {
        orgId: h.t.orgId,
        ownerId: "someone-else",
        provider: "github",
        alias: "github-work",
        accountId: "acct_x",
        url: null,
      },
      new Date(),
    );
    expect(closed).toBe(0);
    expect(statusOf(h)?.status).toBe("pending");
  });
  it("I-56: closes an MCP request when the owner runs heel connect mcp with the same name and URL", async () => {
    const h = await asked("wiki", "mcp", { url: "https://mcp.example.com/mcp", oauth: false });
    const account = mcpAt(h, "https://mcp.example.com/mcp");
    expect(statusOf(h)).toMatchObject({
      status: "connected",
      decidedBy: null,
      accountId: account.accountId,
    });
  });

  it("keeps an MCP request waiting when the owner connects another URL under its name", async () => {
    const h = await asked("wiki", "mcp", { url: "https://mcp.example.com/mcp", oauth: false });
    mcpAt(h, "https://other.example.com/mcp");
    expect(statusOf(h)?.status).toBe("pending");
  });
});
