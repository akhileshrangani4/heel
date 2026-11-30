import { and, eq, isNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueAgentToken } from "../../src/gateway/agent-tokens.ts";
import { addAgent } from "../../src/gateway/agents.ts";
import { DEFAULT_APPROVAL_WAIT } from "../../src/gateway/mcp/wait.ts";
import { refreshTokens } from "../../src/oauth/tokens.ts";
import { setTokenClientName } from "../../src/store/agent-tokens.ts";
import { agentTokens } from "../../src/store/schema/org.ts";
import { mcpHarness } from "../helpers/mcp.ts";
import { testStore } from "../helpers/store.ts";
import { RULES } from "./wait-setup.ts";

/**
 * Issue #260: heel keeps the MCP client's name, which sets the approval hold
 * (four minutes for Claude Code) and the "via Claude Code" label, when the
 * client speaks revision 2026-07-28 and when its OAuth token is refreshed.
 */

describe("the client's name on new-revision requests and token refresh (#260)", () => {
  it("records the name a 2026-07-28 request carries, and holds its first call for four minutes", async () => {
    const held: number[] = [];
    const h = await mcpHarness({
      owner: RULES,
      approvalWait: {
        windowMs: (clientName) => {
          held.push(DEFAULT_APPROVAL_WAIT.windowMs(clientName));
          return 30;
        },
        pollMs: 10,
        beatMs: 30,
      },
    });
    // The call is the first request heel sees from this client: no initialize, no discover.
    const response = await h.request("/mcp/notes", {
      method: "POST",
      headers: {
        authorization: `Bearer ${h.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "tools/call",
        "mcp-name": "delete_note",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "delete_note",
          arguments: { id: "n1" },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "claude-code", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    const text = await response.text();
    expect(response.status, text).toBe(200);
    expect(text).toContain("pending");
    expect(held).toEqual([240_000]);
    const names = h.t.db.select({ clientName: agentTokens.clientName }).from(agentTokens).all();
    expect(names).toEqual([{ clientName: "claude-code" }]);
  });

  it("a refreshed OAuth pair keeps the name the agent last connected with", () => {
    const t = testStore();
    const { agentId } = addAgent(
      t.db,
      { orgId: t.orgId, ownerId: t.ownerId, name: "claude" },
      new Date(),
    );
    const owner = { orgId: t.orgId, agentId };
    const now = new Date();
    const refreshToken = t.db.transaction((tx) => {
      issueAgentToken(tx, owner, now, { kind: "oauth_access" });
      return issueAgentToken(tx, owner, now, {
        kind: "oauth_refresh",
        expiresAt: new Date(now.getTime() + 60_000),
      });
    });
    const access = t.db
      .select({ id: agentTokens.id })
      .from(agentTokens)
      .where(eq(agentTokens.kind, "oauth_access"))
      .get();
    setTokenClientName(t.db, access?.id ?? "", "claude-code");

    const refreshed = refreshTokens(t.db, { orgId: t.orgId, refreshToken, now: new Date() });
    expect(refreshed.ok).toBe(true);
    // Live OAuth tokens: the old access token, named by hand above, and the new pair.
    const live = t.db
      .select({ kind: agentTokens.kind, clientName: agentTokens.clientName })
      .from(agentTokens)
      .where(and(ne(agentTokens.kind, "static"), isNull(agentTokens.revokedAt)))
      .all()
      .sort((a, b) => a.kind.localeCompare(b.kind));
    expect(live).toEqual([
      { kind: "oauth_access", clientName: "claude-code" },
      { kind: "oauth_access", clientName: "claude-code" },
      { kind: "oauth_refresh", clientName: "claude-code" },
    ]);
  });
});
