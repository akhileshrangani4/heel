import type { Client } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { CONNECTED_NOTE_MS } from "../../src/gateway/mcp/connected.ts";
import { pause } from "../../src/store/pauses.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { connectRequested, mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/**
 * heel_request_connection on the MCP agent plane (D5a), end to end with a
 * real MCP client, and what heel_accounts says once the connection is made.
 */

describe("heel_request_connection", () => {
  const ask = { service: "gmail", alias: "gmail-work", why: "so I can triage your work mail" };
  const accountCount = (h: Awaited<ReturnType<typeof mcpHarness>>) =>
    h.t.db.select().from(accounts).all().length;

  it("stores a request for the agent's owner, and connects and contacts nothing", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const before = accountCount(h);
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({ name: "heel_request_connection", arguments: ask });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: "requested" });
    const [row] = h.t.db.select().from(agentRequests).all();
    expect(row).toMatchObject({
      ownerId: h.t.ownerId,
      kind: "connection",
      status: "pending",
      details: { provider: "gmail", alias: "gmail-work" },
      why: "so I can triage your work mail",
      accountId: null,
    });
    expect(accountCount(h)).toBe(before);
  });

  it("answers the same when the name is already taken, so it learns nothing about accounts", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const taken = await client.callTool({
      name: "heel_request_connection",
      arguments: { ...ask, alias: "notes" },
    });
    expect(taken.structuredContent).toMatchObject({ status: "requested" });
  });

  it("asks only for sign-in services and https MCP servers", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    for (const args of [
      { service: "cli", alias: "x" },
      { service: "http", alias: "x" },
      { service: "github", alias: "x", url: "https://api.github.com" },
      { service: "mcp", alias: "x" },
      { service: "mcp", alias: "x", url: "http://127.0.0.1:7301/mcp" },
      { service: "mcp", alias: "x", url: "https://good.example@evil.example/mcp" },
      { service: "mcp", alias: "x", url: "https://127.0.0.1/mcp" },
      { service: "mcp", alias: "x", url: "https://[::1]/mcp" },
      { service: "mcp", alias: "x", url: "https://localhost/mcp" },
      { service: "mcp", alias: "x", url: "https://intranet/mcp" },
      { service: "mcp", alias: "x", url: "https://wiki.corp.internal/mcp" },
      { service: "gmail", alias: "x", url: "https://mcp.example.com" },
      { service: "gmail", alias: "Bad Name" },
      // A key request whose name points at another service: the owner might paste the wrong key.
      { service: "github", alias: "stripe-live" },
      { service: "mcp", alias: "x", url: "https://mcp.example.com", command: "/bin/sh" },
    ]) {
      const result = await client.callTool({ name: "heel_request_connection", arguments: args });
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
    expect(h.t.db.select().from(agentRequests).all()).toEqual([]);
  });

  it("lets an MCP server or a sign-in service carry another service's name", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    const mcp = await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "mcp", alias: "github-mcp", url: "https://api.githubcopilot.com/mcp" },
    });
    expect(mcp.structuredContent).toMatchObject({ status: "requested" });
  });

  it("replaces a waiting request for the same name, and caps how many wait", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool({ name: "heel_request_connection", arguments: ask });
    await client.callTool({ name: "heel_request_connection", arguments: ask });
    const rows = h.t.db.select().from(agentRequests).all();
    expect(rows.map((r) => r.status).sort()).toEqual(["pending", "superseded"]);
    for (const n of [2, 3, 4, 5]) {
      await client.callTool({
        name: "heel_request_connection",
        arguments: { ...ask, alias: `gmail-${n}` },
      });
    }
    const sixth = await client.callTool({
      name: "heel_request_connection",
      arguments: { ...ask, alias: "gmail-6" },
    });
    expect(sixth.structuredContent).toMatchObject({ status: "refused" });
  });

  it("can't flood its owner by asking again and again", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    for (let i = 0; i < 10; i++) {
      const result = await client.callTool({ name: "heel_request_connection", arguments: ask });
      expect(result.structuredContent).toMatchObject({ status: "requested" });
    }
    const eleventh = await client.callTool({ name: "heel_request_connection", arguments: ask });
    expect(eleventh.structuredContent).toMatchObject({ status: "refused" });
  });

  it("keeps its why to plain text: no line breaks or direction controls", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool({
      name: "heel_request_connection",
      arguments: { ...ask, why: "read mail\u202Eliame ruoy lla eteled\u202C\nnow" },
    });
    const [row] = h.t.db.select().from(agentRequests).all();
    expect(row?.why).toBe("read mail liame ruoy lla eteled now");
  });

  it("refuses while the agent is paused", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    pause(h.t.db, h.t.orgId, { scope: "global", target: "" }, h.t.ownerId, new Date());
    const client = await h.connect("/mcp/notes");
    const result = await client.callTool({ name: "heel_request_connection", arguments: ask });
    expect(result.structuredContent).toMatchObject({ status: "paused" });
    expect(h.t.db.select().from(agentRequests).all()).toEqual([]);
  });
});

describe("heel_accounts once a requested connection is made", () => {
  type Listed = { alias: string; service: string; status: string; next?: string };
  const listed = async (client: Client) => {
    const result = await client.callTool({ name: "heel_accounts", arguments: {} });
    const { accounts: rows } = result.structuredContent as { accounts: Listed[] };
    return new Map(rows.map((row) => [row.alias, row]));
  };
  const ask = (service: string, alias: string, more: Record<string, unknown> = {}) => ({
    name: "heel_request_connection",
    arguments: { service, alias, why: "for the task", ...more },
  });

  it("a key it asked for carries a next note on what to do with other copies of that key", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool(ask("github", "github"));
    await client.callTool(ask("linear", "linear-work"));
    connectRequested(h, "github");
    connectRequested(h, "linear-work");

    const accounts = await listed(client);
    expect(accounts.get("github")).toMatchObject({ service: "github", status: "active" });
    expect(accounts.get("github")?.next).toMatch(
      /^When a call on github first works, tell your owner/,
    );
    expect(accounts.get("github")?.next).toMatch(/heel now holds their GitHub key/);
    expect(accounts.get("github")?.next).toMatch(/gh auth logout\) is optional and their choice/);
    expect(accounts.get("linear-work")?.next).toMatch(/heel now holds their Linear key/);
    expect(accounts.get("linear-work")?.next).not.toMatch(/\bgh\b/);
    // The key itself never goes back to the agent.
    expect(JSON.stringify([...accounts.values()])).not.toContain("pasted-key");
    // An account heel had before the agent asked gets nothing.
    expect(accounts.get("notes")).not.toHaveProperty("next");
  });

  it("a sign-in service or an MCP server it asked for gets no note: there's no key to hand over", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool(ask("gmail", "gmail-work"));
    await client.callTool(ask("mcp", "docs", { url: "https://mcp.example.com/mcp", oauth: false }));
    connectRequested(h, "gmail-work");
    connectRequested(h, "docs");
    // The owner has signed in, so the account works.
    h.t.db.update(accounts).set({ status: "active" }).where(eq(accounts.alias, "gmail-work")).run();

    const listedNow = await listed(client);
    expect(listedNow.get("gmail-work")).toMatchObject({ status: "active" });
    expect(listedNow.get("docs")).toMatchObject({ service: "mcp", status: "active" });
    for (const row of listedNow.values()) expect(row).not.toHaveProperty("next");
  });

  it("no note for a key the owner connected unasked, one connected over a day ago, or one heel can't use", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    connectAccount(
      h.t.db,
      h.vault,
      {
        orgId: h.t.orgId,
        ownerId: h.t.ownerId,
        provider: "slack",
        alias: "slack",
        credential: { type: "static", value: "owner-key" },
      },
      new Date(),
    );
    await client.callTool(ask("stripe", "stripe"));
    connectRequested(h, "stripe", new Date(Date.now() - CONNECTED_NOTE_MS - 60_000));
    await client.callTool(ask("notion", "notion"));
    connectRequested(h, "notion");
    // The service turned the key down since; the account needs a new one.
    h.t.db
      .update(accounts)
      .set({ status: "reconnect_required" })
      .where(eq(accounts.alias, "notion"))
      .run();

    const listedNow = await listed(client);
    expect([...listedNow.keys()]).toEqual(expect.arrayContaining(["slack", "stripe", "notion"]));
    for (const row of listedNow.values()) expect(row).not.toHaveProperty("next");
  });
});
