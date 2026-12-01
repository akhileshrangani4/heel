import type { Client } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { UpstreamSignIns } from "../../src/definitions/mcp/upstream-sign-ins.ts";
import { FIRST_SIGN_IN_WAIT_MS } from "../../src/gateway/mcp/first-sign-in.ts";
import { newId } from "../../src/store/ids.ts";
import { auditLog } from "../../src/store/schema/audit.ts";
import { accounts, users } from "../../src/store/schema/org.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { shareAccount } from "../../src/store/sharing.ts";
import { connectRequested, mcpHarness } from "../helpers/mcp.ts";
import { RULES, wait } from "./wait-setup.ts";

/**
 * An account an agent asked for that its owner approved but hasn't signed in
 * to yet (issues #393 and #394): it reads `sign_in_needed`, not
 * `reconnect_required`, and `heel_accounts` with `wait: true` waits on its
 * first sign-in like it waits on a request.
 */

const CONNECTIONS_URL = "https://heel.example/connections";

interface Answer {
  wait?: { outcome: string; message: string };
  accounts: {
    alias: string;
    status: string;
    signInAt?: string;
    signInFailed?: { reason: string; retryHelps: boolean };
    next?: string;
  }[];
  waiting: { connections: unknown[]; signIns: { alias: string; service: string; until: string }[] };
}
const answerOf = (result: unknown) => (result as { structuredContent: Answer }).structuredContent;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A harness whose agent asked for Granola, a remote MCP server that signs in, now approved. */
async function approved(windowMs: number) {
  const signIns = new UpstreamSignIns();
  const h = await mcpHarness({
    owner: RULES,
    approvalWait: wait(windowMs),
    connectionsUrl: CONNECTIONS_URL,
    signIns,
  });
  const client = await h.connect("/mcp/notes");
  await client.callTool({
    name: "heel_request_connection",
    arguments: {
      service: "mcp",
      alias: "granola",
      url: "https://mcp.granola.example/mcp",
      oauth: true,
      why: "meeting notes",
    },
  });
  connectRequested(h, "granola");
  const account = h.t.db.select().from(accounts).where(eq(accounts.alias, "granola")).get();
  if (account === undefined) throw new Error("no granola account");
  return { h, client, signIns, accountId: account.id };
}

function callWaiting(client: Client) {
  const state = { answered: false };
  const answer = client
    .callTool({ name: "heel_accounts", arguments: { wait: true } })
    .then((result) => {
      state.answered = true;
      return answerOf(result);
    });
  return { state, answer };
}

const granola = (answer: Answer) => answer.accounts.find((a) => a.alias === "granola");

describe("an account approved but not signed in to yet", () => {
  it("reads sign_in_needed, says where to sign in, and waits as a sign-in", async () => {
    const { client } = await approved(0);
    const answer = answerOf(await client.callTool({ name: "heel_accounts", arguments: {} }));
    expect(granola(answer)).toEqual({
      alias: "granola",
      service: "mcp",
      status: "sign_in_needed",
      signInAt: CONNECTIONS_URL,
    });
    expect(answer.waiting.signIns).toEqual([
      { alias: "granola", service: "mcp", until: expect.any(String) },
    ]);
  });

  it("is denied until its owner signs in, and the denial says to sign in", async () => {
    const { h } = await approved(0);
    const client = await h.connect("/mcp/granola");
    const result = await client.callTool({ name: "anything", arguments: {} });
    expect(result.structuredContent).toMatchObject({
      status: "denied",
      reason: "sign_in_needed",
      message: expect.stringMatching(/hasn't signed in to it yet/),
    });
  });

  it("holds wait: true until the owner signs in, then answers changed", async () => {
    const { h, client } = await approved(5_000);
    const { state, answer } = callWaiting(client);
    await sleep(200);
    expect(state.answered).toBe(false);
    // As storing the sign-in's tokens does.
    h.t.db.update(accounts).set({ status: "active" }).where(eq(accounts.alias, "granola")).run();
    const result = await answer;
    expect(result.wait).toMatchObject({ outcome: "changed" });
    expect(granola(result)).toMatchObject({ status: "active" });
    expect(result.waiting.signIns).toEqual([]);
  });

  it("answers changed with the reason when a sign-in fails, and keeps waiting while retrying can help", async () => {
    const { client, signIns, accountId } = await approved(5_000);
    const first = callWaiting(client);
    await sleep(200);
    expect(first.state.answered).toBe(false);
    signIns.failed(accountId, { reason: "cancelled", retryHelps: true });
    const result = await first.answer;
    expect(result.wait).toMatchObject({ outcome: "changed" });
    expect(granola(result)).toMatchObject({
      status: "sign_in_needed",
      signInFailed: { reason: "cancelled", retryHelps: true },
    });
    expect(result.waiting.signIns.map((s) => s.alias)).toEqual(["granola"]);

    // The owner tries again and it fails the same way: still a change.
    const second = callWaiting(client);
    await sleep(200);
    expect(second.state.answered).toBe(false);
    signIns.failed(accountId, { reason: "cancelled", retryHelps: true });
    expect((await second.answer).wait).toMatchObject({ outcome: "changed" });
  });

  it("stops waiting on a sign-in that failed a check retrying won't fix", async () => {
    const { client, signIns, accountId } = await approved(5_000);
    const { state, answer } = callWaiting(client);
    await sleep(200);
    expect(state.answered).toBe(false);
    signIns.failed(accountId, { reason: "IssuerMismatchError", retryHelps: false });
    const result = await answer;
    expect(result.wait).toMatchObject({ outcome: "changed" });
    expect(granola(result)).toMatchObject({
      signInFailed: { reason: "IssuerMismatchError", retryHelps: false },
    });
    expect(result.waiting.signIns).toEqual([]);
    const again = answerOf(
      await client.callTool({ name: "heel_accounts", arguments: { wait: true } }),
    );
    expect(again.wait).toMatchObject({ outcome: "nothing_waiting" });
  });

  it("stops waiting once the owner has had an hour to sign in", async () => {
    const { h, client } = await approved(5_000);
    h.t.db
      .update(agentRequests)
      .set({ decidedAt: new Date(Date.now() - FIRST_SIGN_IN_WAIT_MS - 1_000) })
      .run();
    const result = answerOf(
      await client.callTool({ name: "heel_accounts", arguments: { wait: true } }),
    );
    expect(result.wait).toMatchObject({ outcome: "nothing_waiting" });
    expect(granola(result)).toMatchObject({ status: "sign_in_needed" });
  });

  it("names no sign-in page for one shared with its owner: their Connections page doesn't list it", async () => {
    const h = await mcpHarness({ owner: RULES, connectionsUrl: CONNECTIONS_URL });
    const now = new Date();
    const bea = newId("user");
    h.t.db
      .insert(users)
      .values({ id: bea, orgId: h.t.orgId, name: "bea", role: "member", createdAt: now })
      .run();
    h.t.db
      .insert(accounts)
      .values({
        id: newId("account"),
        orgId: h.t.orgId,
        ownerId: bea,
        alias: "bea-calendar",
        provider: "google-calendar",
        settings: {},
        status: "sign_in_needed",
        createdAt: now,
      })
      .run();
    shareAccount(h.t.db, h.t.orgId, "bea-calendar", { kind: "user", name: "owner" }, now);
    const client = await h.connect("/mcp/notes");
    const answer = answerOf(await client.callTool({ name: "heel_accounts", arguments: {} }));
    expect(answer.accounts.find((a) => a.alias === "bea-calendar")).toEqual({
      alias: "bea-calendar",
      service: "google-calendar",
      status: "sign_in_needed",
    });
  });
});

describe("the next note on a key the agent asked for", () => {
  it("is dropped once a call by the agent on that account has run", async () => {
    const h = await mcpHarness({ owner: RULES });
    const client = await h.connect("/mcp/notes");
    await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "github", alias: "github", why: "issues" },
    });
    connectRequested(h, "github");
    const listed = async () =>
      answerOf(await client.callTool({ name: "heel_accounts", arguments: {} })).accounts.find(
        (a) => a.alias === "github",
      );
    expect((await listed())?.next).toMatch(/^When a call on github first works/);
    // Still there on a second look: nothing has run yet.
    expect((await listed())?.next).toMatch(/^When a call on github first works/);

    const request = h.t.db.select().from(agentRequests).get();
    if (request === undefined) throw new Error("no request");
    const call = {
      orgId: h.t.orgId,
      agentId: request.agentId,
      ownerId: h.t.ownerId,
      surface: "mcp" as const,
      provider: "github",
      tool: "list_issues",
      args: {},
      callHash: "hash",
      at: new Date(),
    };
    // Another agent's call, and a denied one, don't count.
    h.t.db
      .insert(auditLog)
      .values([
        {
          ...call,
          agentId: "agent_other",
          account: "github",
          kind: "allow",
          rule: { name: null, file: "owner", line: 1 },
        },
        { ...call, account: "github", kind: "deny", reason: "no_rule" },
      ])
      .run();
    expect((await listed())?.next).toMatch(/^When a call on github first works/);

    h.t.db
      .insert(auditLog)
      .values({
        ...call,
        account: "github",
        kind: "allow",
        rule: { name: null, file: "owner", line: 1 },
      })
      .run();
    expect(await listed()).not.toHaveProperty("next");
  });
});
