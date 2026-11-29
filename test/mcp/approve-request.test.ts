import { describe, expect, it } from "vitest";
import { approveRequest } from "../../src/store/agent-requests.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { connectAccount } from "../../src/vault/connect.ts";
import { connectRequested, mcpHarness } from "../helpers/mcp.ts";
import { READS_ALLOWED } from "./agent-plane-rules.ts";

/** Approving a connection request when making its account is refused. */
describe("approveRequest", () => {
  it("rolls the claim back when connecting is refused, so the request still waits", async () => {
    const h = await mcpHarness({ owner: READS_ALLOWED });
    const client = await h.connect("/mcp/notes");
    await client.callTool({
      name: "heel_request_connection",
      arguments: { service: "gmail", alias: "gmail-work", why: "so I can triage your work mail" },
    });
    const [row] = h.t.db.select().from(agentRequests).all();
    if (row === undefined) throw new Error("no request stored");
    const accountsBefore = h.t.db.select().from(accounts).all();

    // "notes" is the harness's own account: connecting under it is refused as taken.
    const refused = approveRequest(h.t.db, row, h.t.ownerId, new Date(), () => {
      const connected = connectAccount(
        h.t.db,
        h.vault,
        { orgId: h.t.orgId, ownerId: h.t.ownerId, provider: "gmail", alias: "notes" },
        new Date(),
      );
      if (!connected.ok) return connected;
      return { ok: true, accountId: connected.account.accountId };
    });

    expect(refused).toMatchObject({ ok: false, code: "alias_taken" });
    expect(h.t.db.select().from(agentRequests).all()).toEqual([
      expect.objectContaining({
        id: row.id,
        status: "pending",
        decidedBy: null,
        decidedAt: null,
        accountId: null,
      }),
    ]);
    expect(h.t.db.select().from(accounts).all()).toEqual(accountsBefore);

    connectRequested(h, "gmail-work");
    const [approved] = h.t.db.select().from(agentRequests).all();
    expect(approved).toMatchObject({ status: "approved", decidedBy: h.t.ownerId });
    expect(approved?.accountId).not.toBeNull();
  });
});
