import { describe, expect, it } from "vitest";
import { approvals } from "../../src/store/schema/approvals.ts";
import { parkedScripts } from "../../src/store/schema/scripts.ts";
import { pendingId, SEND } from "../helpers/approvals.ts";
import { humanPlaneHarness } from "../helpers/human-plane.ts";

import { ASK_SENDS, decide, setUp } from "./approvals-helpers.ts";

describe("the approval page", () => {
  it("stops a script parked at the call, without a passkey, so the agent can't resume it", async () => {
    const { h, owner, approvalId } = await setUp();
    const row = h.t.db.select().from(approvals).get();
    if (row === undefined) throw new Error("no approval");
    h.t.db
      .update(approvals)
      .set({ script: { code: "import gmail_work", truncated: false, before: [] } })
      .run();
    h.t.db
      .insert(parkedScripts)
      .values({
        id: "pks_test",
        orgId: row.orgId,
        agentId: row.agentId,
        approvalId,
        runId: null,
        reason: null,
        calls: [],
        code: "import gmail_work",
        modulesHash: "x",
        snapshot: Buffer.from("sealed"),
        createdAt: new Date(),
        expiresAt: row.expiresAt,
      })
      .run();
    // The page shows the step as part of a longer task, with one decision: no stop control,
    // and no "script" in its words.
    const page = await (await h.fetch(`/approvals/${approvalId}`, { as: owner })).text();
    expect(page).toContain("Part of a longer task");
    expect(page).not.toContain("stop-script");
    expect(page).not.toMatch(/>[^<]*\bscript\b[^<]*</i);
    // Someone who may not decide the request can't stop its script.
    h.addUser("sam", "member");
    const sam = await h.signIn(await h.enroll("sam"));
    const refused = await h.fetch(`/approvals/${approvalId}/stop-script`, {
      as: sam,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: sam.csrf }).toString(),
    });
    expect(refused.status).toBe(404);
    expect(h.t.db.select().from(parkedScripts).all()).toHaveLength(1);

    const stopped = await h.fetch(`/approvals/${approvalId}/stop-script`, {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: owner.csrf }).toString(),
    });
    // The route stays for now (the page no longer links to it).
    expect(stopped.status).toBe(303);
    expect(h.t.db.select().from(parkedScripts).all()).toEqual([]);
    // The approval itself is untouched: it's still waiting for a decision.
    expect(h.status(approvalId)).toBe("pending");
  });

  it("says approving starts a background script again, and the Agents page lists and stops it (C6)", async () => {
    const decided: string[] = [];
    const stopped: string[] = [];
    const h = humanPlaneHarness({
      owner: ASK_SENDS,
      background: {
        approvalDecided: (id) => decided.push(id),
        list: () => [
          {
            id: "scr_test",
            agentId: "agt",
            agentName: "inbox-bot",
            status: "parked",
            approvalId: null,
            calls: 2,
            startedAt: new Date(),
          },
        ],
        stop: (id) => {
          stopped.push(id);
          return true;
        },
        waitsOn: () => true,
        stopWaitingOn: () => {},
      },
    });
    const owner = await h.signIn(await h.enroll());
    const approvalId = pendingId(await h.call({ args: SEND }));
    const row = h.t.db.select().from(approvals).get();
    if (row === undefined) throw new Error("no approval");
    h.t.db
      .update(approvals)
      .set({ script: { code: "x", truncated: false, before: [] } })
      .run();
    h.t.db
      .insert(parkedScripts)
      .values({
        id: "pks_bg",
        orgId: row.orgId,
        agentId: row.agentId,
        approvalId,
        runId: null,
        reason: null,
        calls: [],
        code: "x",
        modulesHash: "x",
        snapshot: Buffer.from("sealed"),
        createdAt: new Date(),
        expiresAt: row.expiresAt,
      })
      .run();
    const page = await (await h.fetch(`/approvals/${approvalId}`, { as: owner })).text();
    const pendingNote =
      "Approve to retry this step. Later steps may ask again. Deny ends the task.";
    expect(page).toContain(pendingNote);
    expect(page).toContain("Your passkey confirms this decision.");

    const callHash = h.audit().find((r) => r.approvalId === approvalId)?.callHash ?? "";
    const done = await decide(h, owner, approvalId, { callHash, intent: "approve" });
    expect(await done.json()).toMatchObject({
      message: "Approved. The task can resume at this step.",
    });
    expect(decided).toEqual([approvalId]);
    // Once approved, the page is the outcome in a word and a line; what happens next is in Details.
    const afterPage = await (await h.fetch(`/approvals/${approvalId}`, { as: owner })).text();
    expect(afterPage).toMatch(
      /<h1 class="ap-title"><span class="ap-outcome"[^>]*>[\s\S]*?Approved<\/span/,
    );
    expect(afterPage).not.toContain(pendingNote);
    expect(afterPage).toContain(
      "Valid once if the task retries the same call before expiry and this rule still asks.",
    );

    const agentsPage = await (await h.fetch("/agents", { as: owner })).text();
    expect(agentsPage).toContain("Running scripts");
    expect(agentsPage).toContain("waiting for approval");
    const stop = await h.fetch("/agents/scripts/scr_test/stop", {
      as: owner,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrf: owner.csrf }).toString(),
    });
    expect(stop.status).toBe(303);
    expect(stopped).toEqual(["scr_test"]);
  });
});
