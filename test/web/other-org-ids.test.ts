import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { requestConnection } from "../../src/requests/connection.ts";
import { pause } from "../../src/store/pauses.ts";
import { accounts } from "../../src/store/schema/org.ts";
import { agentRequests } from "../../src/store/schema/proposals.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";
import { addAccount, addOtherOrg } from "../helpers/store.ts";

/**
 * One heel can hold several orgs. A row in this org that names another
 * org's person, agent or account (by a bug, or a crafted id) must not show
 * that org's names or statuses on this org's pages.
 */

function setUp() {
  const h = humanPlaneHarness({ upstreamOAuth: { fetch: async () => new Response("{}") } });
  const other = addOtherOrg(h.t.db);
  return { h, other };
}

/** A connection request in this org, from the other org's agent. */
function requestFrom(h: ReturnType<typeof humanPlaneHarness>, agentId: string): string {
  const asked = requestConnection(
    h.t.db,
    { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId },
    { service: "gmail", alias: "inbox-new", why: "so I can triage your mail" },
    h.clock.now,
  );
  if (!asked.ok) throw new Error(asked.problem);
  return asked.requestId;
}

describe("ids from another org", () => {
  it("a request page doesn't name another org's agent, and treats it as gone", async () => {
    const { h, other } = setUp();
    const owner = await h.signIn(await h.enroll());
    const id = requestFrom(h, other.agentId);

    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();

    expect(page).not.toContain(other.agentName);
    expect(page).toContain("The agent that asked has been revoked.");
  });

  it("a request page doesn't read another org's account status", async () => {
    const { h, other } = setUp();
    const owner = await h.signIn(await h.enroll());
    const id = requestFrom(h, h.agent.agentId);
    const theirs = addAccount(
      { db: h.t.db, orgId: other.orgId, ownerId: other.userId },
      "org-b-mail",
      "gmail",
    );
    h.t.db
      .update(accounts)
      .set({ status: "reconnect_required" })
      .where(eq(accounts.id, theirs))
      .run();
    h.t.db
      .update(agentRequests)
      .set({ status: "approved", accountId: theirs, decidedAt: h.clock.now })
      .where(eq(agentRequests.id, id))
      .run();

    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();

    // The sign-in form shows only for this org's account that needs one.
    expect(page).not.toContain('action="/connections/sign-in"');
  });

  it("Home's waiting list doesn't name another org's agent", async () => {
    const { h, other } = setUp();
    const owner = await h.signIn(await h.enroll());
    requestFrom(h, other.agentId);

    const home = await (await h.fetch("/", { as: owner })).text();

    expect(home).toContain("/requests/");
    expect(home).not.toContain(other.agentName);
  });

  it("the pause page doesn't name another org's agent or person", async () => {
    const { h, other } = setUp();
    const owner = await h.signIn(await h.enroll());
    pause(h.t.db, h.t.orgId, { scope: "agent", target: other.agentId }, other.userId, h.clock.now);
    pause(h.t.db, h.t.orgId, { scope: "owner", target: other.userId }, h.t.ownerId, h.clock.now);

    const page = await (await h.fetch("/pause", { as: owner })).text();

    expect(page).not.toContain(other.agentName);
    expect(page).not.toContain(other.userName);
    // It shows the ids it can't name, as it does for an agent or person since removed.
    expect(page).toContain(other.agentId);
    expect(page).toContain(other.userId);
  });
});
