import { describe, expect, it } from "vitest";
import { noticeText, RETRY_DELAYS_MS } from "../../src/notify/message.ts";
import { deliveriesFor } from "../../src/store/deliveries.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import { setUserEmail } from "../../src/store/notifications.ts";
import { approvalHarness, pendingId, SEND } from "../helpers/approvals.ts";
import { oneRule } from "../helpers/pipeline.ts";
import {
  ASK_SENDS,
  FIRST_RETRY_MS,
  fakeSender,
  notifierFor,
  ownerWithRequest,
  PHONE,
} from "./notifier-setup.ts";

/**
 * Approval notifications (spec: Notifications, D4d): who gets one, what it
 * says, and what happens when a channel fails. Senders are fakes; the
 * outbox, approvals and subscriptions are the real SQLite stores.
 */

describe("approval notifications", () => {
  it("reach the account's owner on every configured channel, once each", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const push = fakeSender("web_push");
    const email = fakeSender("email");
    const slack = fakeSender("slack");
    const notifier = notifierFor(h, [push, email, slack]);

    notifier.approvalRequested(approvalId);
    await notifier.drain();

    expect(push.sent.map((s) => s.target)).toEqual([
      {
        channel: "web_push",
        subscription: { endpoint: PHONE, keys: { p256dh: "p256dh-key", auth: "auth-secret" } },
      },
    ]);
    expect(email.sent.map((s) => s.target)).toEqual([
      { channel: "email", email: "owner@example.com" },
    ]);
    expect(slack.sent.map((s) => s.target)).toEqual([
      { channel: "slack", email: "owner@example.com" },
    ]);
    expect(
      deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId).map((d) => d.status),
    ).toEqual(["sent", "sent", "sent"]);

    // Queuing the same request again adds nothing (I-51 already keeps the pipeline from asking).
    notifier.approvalRequested(approvalId);
    await notifier.drain();
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)).toHaveLength(3);
    expect(push.sent).toHaveLength(1);
  });

  it("I-56: say what, where and who, with the agent's reason on push only, and link to the page, never the call's contents", async () => {
    const { h, approvalId } = await ownerWithRequest("Tell the vendor the numbers are in");
    const email = fakeSender("email");
    const notifier = notifierFor(h, [email]);

    notifier.approvalRequested(approvalId);
    await notifier.drain();

    const notice = email.sent[0]?.notice;
    expect(notice).toEqual({
      kind: "approval",
      agent: "inbox-bot",
      action: "email.send",
      tool: "send",
      method: null,
      account: "gmail-work",
      reason: "Tell the vendor the numbers are in",
      url: `https://heel.example.com/approvals/${approvalId}`,
      tag: `approval:${approvalId}`,
    });
    if (notice === undefined) throw new Error("a notice was sent");
    expect(noticeText(notice, "words")).toEqual({
      title: "Send an email from gmail-work?",
      body: "inbox-bot: Tell the vendor the numbers are in",
    });
    // Slack and email only say a reason was given.
    expect(noticeText(notice).body).toBe("inbox-bot gave a reason. Open heel to read it.");
    // The arguments (the recipient, the subject) appear nowhere in what was sent.
    // (The approval id is random and can itself contain "Q3", so it's taken out first.)
    expect(JSON.stringify([email.sent, noticeText(notice)]).replaceAll(approvalId, "")).not.toMatch(
      /bob@vendor\.com|Q3/,
    );
  });

  it("send an org ask to the admins, not to the account's owner", async () => {
    const h = approvalHarness({ org: oneRule("{ action: email.send }", "ask"), owner: ASK_SENDS });
    const admin = h.addUser("ada", "admin");
    setUserEmail(h.t.db, h.t.orgId, "ada", "ada@example.com");
    setUserEmail(h.t.db, h.t.orgId, LOCAL_OWNER_NAME, "owner@example.com");
    const approvalId = pendingId(await h.call({ args: SEND }));
    const email = fakeSender("email");
    const notifier = notifierFor(h, [email]);

    notifier.approvalRequested(approvalId);
    await notifier.drain();

    // The local owner is an admin too, so both admins hear about it.
    expect(email.sent.map((s) => s.target).sort()).toEqual(
      [
        { channel: "email", email: "ada@example.com" },
        { channel: "email", email: "owner@example.com" },
      ].sort(),
    );
    expect(admin.role).toBe("admin");
  });

  it("retry a failing channel with backoff, then give up; the request stays pending", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const email = fakeSender("email", () => ({ kind: "retry", reason: "responseCode 451" }));
    const notifier = notifierFor(h, [email]);

    notifier.approvalRequested(approvalId);
    await notifier.drain();
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)[0]).toMatchObject({
      status: "pending",
      attempts: 1,
      lastError: "responseCode 451",
    });

    // Nothing is due until the first delay passes.
    h.clock.advance(FIRST_RETRY_MS - 1);
    await notifier.drain();
    expect(email.sent).toHaveLength(1);

    for (const delay of RETRY_DELAYS_MS) {
      h.clock.advance(delay);
      await notifier.drain();
    }
    expect(email.sent).toHaveLength(RETRY_DELAYS_MS.length + 1);
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)[0]).toMatchObject({
      status: "failed",
      attempts: RETRY_DELAYS_MS.length + 1,
    });
    expect(h.status(approvalId)).toBe("pending");
  });

  it("stop sending once the request is decided", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const email = fakeSender("email", () => ({ kind: "retry", reason: "timeout" }));
    const notifier = notifierFor(h, [email]);
    notifier.approvalRequested(approvalId);
    await notifier.drain();

    h.decide(approvalId, "deny");
    h.clock.advance(FIRST_RETRY_MS);
    await notifier.drain();

    expect(email.sent).toHaveLength(1);
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)[0]).toMatchObject({
      status: "dropped",
      lastError: "request_settled",
    });
  });
});
