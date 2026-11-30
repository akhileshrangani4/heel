import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { addAgent, renameAgent } from "../../src/gateway/agents.ts";
import { requestRename } from "../../src/requests/rename.ts";
import { findRequest } from "../../src/store/agent-requests.ts";
import { findAgentByName, revokeAgent } from "../../src/store/agents.ts";
import { reserveCount } from "../../src/store/counts.ts";
import { countEvents } from "../../src/store/schema/controls.ts";
import { attribute, type Browser, humanPlaneHarness, PUBLIC_URL } from "../helpers/human-plane.ts";

/**
 * Rename requests on the approval page: the agent picked the name, so its
 * owner approves it with a passkey bound to the request and both names.
 */

const RULES =
  "rules:\n  - match: { agent: inbox-bot }\n    then: ask\n" +
  "  - match: { agent: { matches: 'mbp.*' } }\n    then: allow\n";

function setUp(options: Parameters<typeof humanPlaneHarness>[0] = {}) {
  const h = humanPlaneHarness({ owner: RULES, ...options });
  const ask = (to: string) => {
    const asked = requestRename(
      h.t.db,
      {
        orgId: h.t.orgId,
        ownerId: h.t.ownerId,
        agentId: h.agent.agentId,
        agentName: h.agent.agentName,
      },
      { name: to, why: "so approvals say which machine asks" },
      h.clock.now,
    );
    if (!asked.ok) throw new Error(asked.message);
    return asked.requestId;
  };
  return { h, ask, id: ask("mbp16") };
}

type Harness = ReturnType<typeof humanPlaneHarness>;

const challenge = (h: Harness, as: Browser, requestId: string, hash: string) =>
  h.fetch("/requests/challenge", {
    as,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId, hash }),
  });

async function confirm(h: Harness, as: Browser, started: Response) {
  const { challengeId, options } = (await started.json()) as {
    challengeId: string;
    options: never;
  };
  return h.fetch("/requests/confirm", {
    as,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      challengeId,
      response: as.authenticator.assert(options, PUBLIC_URL.origin),
    }),
  });
}

describe("rename requests on the approval page", () => {
  it("leads with the ask, then the rules that stop and start naming the agent", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const list = await (await h.fetch("/approvals", { as: owner })).text();
    expect(list).toContain("inbox-bot wants to be called <mark>mbp16</mark>");
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(page).toMatch(
      /inbox-bot<\/code><\/span> wants to be called <span class="ap-code"><code>mbp16<\/code>/,
    );
    expect(page).toMatch(
      /1 rule names <span class="ap-code"><code>inbox-bot<\/code><\/span> and will stop applying/,
    );
    expect(page).toMatch(
      /1 rule names <span class="ap-code"><code>mbp16<\/code><\/span> and will start applying/,
    );
    expect(page).toContain("rule 1 (");
    expect(page).toContain("rule 2 (");
    expect(page).toContain("so approvals say which machine asks");
    expect(page).toContain("data-hash");
  });

  it("I-56: renames only with a passkey, from the stored names, and stops its scripts", async () => {
    const stopped: string[] = [];
    let agentId = "";
    const { h, id } = setUp({
      background: {
        approvalDecided: () => {},
        list: () => [
          {
            id: "scr_1",
            agentId,
            agentName: "",
            status: "running",
            approvalId: null,
            calls: 0,
            startedAt: new Date(),
          },
        ],
        stop: (script) => {
          stopped.push(script);
          return true;
        },
        waitsOn: () => false,
        stopWaitingOn: () => {},
      },
    });
    agentId = h.agent.agentId;
    reserveCount(h.t.db, {
      orgId: h.t.orgId,
      agentId,
      runId: null,
      facts: { agent: "inbox-bot", account: "gmail" },
      items: 1,
      at: h.clock.now,
    });
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")).toBeNull();

    const done = await h.ceremony(
      owner,
      { url: "/requests/challenge", body: { requestId: id, hash: attribute(page, "data-hash") } },
      "/requests/confirm",
    );
    expect(done.status).toBe(200);
    expect(await done.json()).toEqual({ ok: true, next: `/requests/${id}?approved` });
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")?.id).toBe(agentId);
    expect(findRequest(h.t.db, h.t.orgId, id)).toMatchObject({
      status: "approved",
      decidedBy: h.t.ownerId,
    });
    expect(stopped).toEqual(["scr_1"]);
    const event = h.t.db.select().from(countEvents).where(eq(countEvents.agentId, agentId)).get();
    expect(event?.fields).toMatchObject({ agent: "mbp16" });
    const after = await (await h.fetch(`/requests/${id}?approved`, { as: owner })).text();
    expect(after).toMatch(
      /inbox-bot<\/code><\/span> is now <span class="ap-code"><code>mbp16<\/code>/,
    );
  });

  it("I-56: a passkey signed for one rename can't approve another", async () => {
    const { h, ask, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    const hash = attribute(page, "data-hash");
    // Signed for mbp16; the agent then asks for another name, which replaces it.
    const started = await challenge(h, owner, id, hash);
    expect(started.status).toBe(200);
    const other = ask("mbp-other");
    expect((await confirm(h, owner, started)).status).toBe(409);
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")).toBeNull();
    // The new request's own hash differs, so the old one can't start it either.
    expect((await challenge(h, owner, other, hash)).status).toBe(409);
    expect(findAgentByName(h.t.db, h.t.orgId, "inbox-bot")).not.toBeNull();
  });

  it("checks again on confirm: a name taken since gets a 409 and the request still waits", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    const started = await challenge(h, owner, id, attribute(page, "data-hash"));
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: "mbp16" }, h.clock.now);
    const refused = await confirm(h, owner, started);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      ok: false,
      message: "The name mbp16 is taken: another agent has it or had it.",
    });
    expect(findRequest(h.t.db, h.t.orgId, id)).toMatchObject({ status: "pending" });
    const now = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(now).toContain("The name mbp16 is taken");
    expect(now).not.toContain("data-hash");
  });

  it("won't rename an agent its owner renamed or revoked since it asked", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    const hash = attribute(page, "data-hash");
    renameAgent(h.t.db, { orgId: h.t.orgId, from: "inbox-bot", to: "laptop" }, h.clock.now);
    const renamed = await challenge(h, owner, id, hash);
    expect(renamed.status).toBe(409);
    expect(await renamed.json()).toMatchObject({ message: expect.stringContaining("laptop now") });
    revokeAgent(h.t.db, h.t.orgId, "laptop", h.clock.now);
    expect((await challenge(h, owner, id, hash)).status).toBe(409);
    expect(findAgentByName(h.t.db, h.t.orgId, "mbp16")).toBeNull();
  });

  it("I-57: shows both names whole, however long", async () => {
    const h = humanPlaneHarness({ owner: RULES });
    const from = `${"a".repeat(60)}-old`;
    const to = `${"b".repeat(60)}-new`;
    addAgent(h.t.db, { orgId: h.t.orgId, ownerId: h.t.ownerId, name: from }, h.clock.now);
    const agentId = findAgentByName(h.t.db, h.t.orgId, from)?.id ?? "";
    const asked = requestRename(
      h.t.db,
      { orgId: h.t.orgId, ownerId: h.t.ownerId, agentId, agentName: from },
      { name: to },
      h.clock.now,
    );
    if (!asked.ok) throw new Error(asked.message);
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${asked.requestId}`, { as: owner })).text();
    expect(page).toContain(`<code id="from-${asked.requestId}">${from}</code>`);
    expect(page).toContain(`<code id="to-${asked.requestId}">${to}</code>`);
  });

  it("someone else can't see or approve it; rejecting renames nothing", async () => {
    const { h, id } = setUp();
    const owner = await h.signIn(await h.enroll());
    const page = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    h.addUser("sam", "admin");
    const sam = await h.signIn(await h.enroll("sam"));
    expect((await h.fetch(`/requests/${id}`, { as: sam })).status).toBe(404);
    expect((await challenge(h, sam, id, attribute(page, "data-hash"))).status).toBe(404);
    const rejected = await h.fetch(`/requests/${id}/reject`, {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: owner.csrf }).toString(),
    });
    expect(rejected.status).toBe(303);
    expect(findRequest(h.t.db, h.t.orgId, id)).toMatchObject({ status: "rejected" });
    expect(findAgentByName(h.t.db, h.t.orgId, "inbox-bot")).not.toBeNull();
    const closed = await (await h.fetch(`/requests/${id}`, { as: owner })).text();
    expect(closed).toContain("Rejected");
    expect(closed).toContain("mbp16");
  });
});
