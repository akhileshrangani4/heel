import { describe, expect, it } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import { type ApprovalItem, type ProposalItem, withProposals } from "../../src/cli/tui-state.ts";
import { rejectProposal } from "../../src/proposals/decide.ts";
import { findProposal } from "../../src/proposals/rules.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import { fakeSender, NOW, PUBLIC_URL, setUp } from "./agent-requests-setup.ts";

/**
 * Rule proposals reach their owner (roadmap 2.1): a notification on every
 * channel, and a line in `heel status` and `heel tui`. The outbox and the
 * proposal store are real; senders are fakes.
 */

describe("rule proposal notifications", () => {
  it("reach the owner on every channel with how many rules and the agent's reason, never the rules or their whys", async () => {
    const { agentId, propose, notifierWith, deliveries } = setUp();
    const push = fakeSender("web_push");
    const email = fakeSender("email");
    const notifier = notifierWith([push.sender, email.sender]);

    const id = propose("read-repos", "read-issues");
    notifier.ruleProposed(id);
    await notifier.drain();

    expect(push.sent.map((s) => s.target.channel)).toEqual(["web_push"]);
    expect(email.sent.map((s) => s.notice)).toEqual([
      {
        kind: "proposal",
        agent: "repo-bot",
        rules: 2,
        hide: 0,
        workdirs: 0,
        reason: "so I can review your repos",
        url: `https://heel.example.com/proposals/${id}`,
        // The agent's next proposal replaces this one, so it shares the tag.
        tag: `proposal:${agentId}`,
      },
    ]);
    expect(JSON.stringify([push.sent, email.sent])).not.toMatch(/secret-looking|read-repos/);
    expect(deliveries(id).map((d) => [d.status, d.approvalId])).toEqual([
      ["sent", null],
      ["sent", null],
    ]);

    // Queuing the same proposal again adds nothing.
    notifier.ruleProposed(id);
    await notifier.drain();
    expect(deliveries(id)).toHaveLength(2);
  });

  it("stop once the proposal is decided or replaced", async () => {
    const { t, propose, notifierWith, deliveries } = setUp();
    const email = fakeSender("email");
    const notifier = notifierWith([email.sender]);

    // Replaced by the agent's next proposal before the first send.
    const first = propose("read-repos");
    const second = propose("read-repos", "read-issues");
    notifier.ruleProposed(first);
    await notifier.drain();
    expect(email.sent).toHaveLength(0);
    expect(deliveries(first).map((d) => [d.status, d.lastError])).toEqual([
      ["dropped", "request_settled"],
    ]);

    // Rejected before the send.
    const row = findProposal(t.db, t.orgId, second);
    if (row === null) throw new Error("the proposal is stored");
    rejectProposal(t.db, row, t.ownerId, NOW);
    notifier.ruleProposed(second);
    await notifier.drain();
    expect(email.sent).toHaveLength(0);
  });
});

describe("pending proposals in heel status and heel tui", () => {
  it("are listed through the admin socket with a link to their page", async () => {
    const { t, propose } = setUp();
    const id = propose("read-repos");
    const handle = createAdminHandler({
      db: t.db,
      orgId: t.orgId,
      vault: null,
      version: "test",
      publicUrl: PUBLIC_URL,
      now: () => NOW,
    });

    expect(await handle({ method: "proposals.list" })).toEqual({
      ok: true,
      result: [
        {
          id,
          agent: "repo-bot",
          owner: LOCAL_OWNER_NAME,
          rules: 1,
          hide: 0,
          workdirs: 0,
          summary: "repo-bot proposes a new rule for owner's rules",
          reason: "so I can review your repos",
          createdAt: NOW.toISOString(),
          expiresAt: expect.any(String),
          url: `https://heel.example.com/proposals/${id}`,
        },
      ],
    });
  });

  it("join the TUI's Requests list as waiting items, newest first", () => {
    const approval: ApprovalItem = {
      id: "apr_1",
      agent: "inbox-bot",
      account: "gmail-work",
      status: "pending",
      summary: "inbox-bot wants to send an email",
      reason: null,
      createdAt: "2026-11-19T11:00:00.000Z",
      expiresAt: "2026-11-20T11:00:00.000Z",
      url: "https://heel.example.com/approvals/apr_1",
    };
    const proposal: ProposalItem = {
      id: "rpr_1",
      agent: "repo-bot",
      owner: "avi",
      rules: 2,
      summary: "repo-bot proposes 2 new rules for avi's rules",
      reason: null,
      createdAt: "2026-11-19T12:00:00.000Z",
      expiresAt: "2026-11-26T12:00:00.000Z",
      url: "https://heel.example.com/proposals/rpr_1",
    };

    expect(withProposals([approval], [proposal]).map((i) => [i.id, i.status, i.account])).toEqual([
      ["rpr_1", "pending", "avi's rules"],
      ["apr_1", "pending", "gmail-work"],
    ]);
  });
});
