import { describe, expect, it } from "vitest";
import { createAdminHandler } from "../../src/admin/handlers.ts";
import { RETRY_DELAYS_MS } from "../../src/notify/message.ts";
import { deliveriesFor } from "../../src/store/deliveries.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import { findPushSubscription, removePushSubscription } from "../../src/store/notifications.ts";
import { approvalHarness, pendingId, SEND } from "../helpers/approvals.ts";
import { captureLogger } from "../helpers/log.ts";
import {
  ASK_SENDS,
  FIRST_RETRY_MS,
  fakeSender,
  notifierFor,
  ownerWithRequest,
  PHONE,
  PUBLIC_URL,
} from "./notifier-setup.ts";

/**
 * Approval notifications (spec: Notifications, D4d): what heel records and
 * logs for each delivery, where deliveries go, and how they are wired to the
 * pipeline. Senders are fakes; the outbox, approvals and subscriptions are
 * the real SQLite stores.
 */

/** The log lines a captured logger wrote with this message. */
function linesSaying(output: string, msg: string): Record<string, unknown>[] {
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line["msg"] === msg);
}

describe("approval notifications", () => {
  it("forget a push subscription the push service says is gone", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const push = fakeSender("web_push", () => ({ kind: "gone", reason: "statusCode 410" }));
    const notifier = notifierFor(h, [push]);

    notifier.approvalRequested(approvalId);
    await notifier.drain();

    expect(findPushSubscription(h.t.db, PHONE)).toBeNull();
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)[0]).toMatchObject({
      status: "dropped",
      lastError: "statusCode 410",
    });
  });

  it("log every delivery they drop, with why, and never where it was going", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const log = captureLogger();
    const retry = () => ({ kind: "retry", reason: "timeout" }) as const;
    const first = notifierFor(
      h,
      [fakeSender("web_push", retry), fakeSender("email", retry), fakeSender("slack", retry)],
      log.logger,
    );
    first.approvalRequested(approvalId);
    await first.drain();

    // Before the retries: the phone is turned off, and heel restarts without Slack.
    removePushSubscription(h.t.db, PHONE);
    const second = notifierFor(
      h,
      [fakeSender("web_push", retry), fakeSender("email", retry)],
      log.logger,
    );
    h.clock.advance(FIRST_RETRY_MS);
    await second.drain();
    // Then the owner denies it before email's next try.
    h.decide(approvalId, "deny");
    h.clock.advance(RETRY_DELAYS_MS[1] ?? 0);
    await second.drain();

    const dropped = linesSaying(log.output(), "notification dropped");
    expect(
      dropped.map((line) => [line["level"], line["channel"], line["reason"], line["approvalId"]]),
    ).toEqual(
      expect.arrayContaining([
        [40, "web_push", "subscription_removed", approvalId],
        [40, "slack", "channel_off", approvalId],
        [40, "email", "request_settled", approvalId],
      ]),
    );
    expect(dropped).toHaveLength(3);
    expect(
      deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId).map((d) => d.status),
    ).toEqual(["dropped", "dropped", "dropped"]);
    expect(log.output()).not.toMatch(/push\.example\.com|owner@example\.com|p256dh|auth-secret/);
  });

  it("log a sent delivery, and a gone one as dropped", async () => {
    const { h, approvalId } = await ownerWithRequest("a reason that stays out of the log");
    const log = captureLogger();
    const notifier = notifierFor(
      h,
      [
        fakeSender("web_push", () => ({ kind: "gone", reason: "statusCode 410" })),
        fakeSender("email"),
      ],
      log.logger,
    );
    notifier.approvalRequested(approvalId);
    await notifier.drain();

    expect(
      linesSaying(log.output(), "notification sent").map((line) => [
        line["level"],
        line["channel"],
      ]),
    ).toEqual([[30, "email"]]);
    expect(linesSaying(log.output(), "notification dropped").map((line) => line["reason"])).toEqual(
      ["statusCode 410"],
    );
    expect(log.output()).not.toMatch(/push\.example\.com|owner@example\.com|stays out|Send an/);
  });

  it("queue nothing for a channel heel isn't configured for, or a person with no address", async () => {
    const h = approvalHarness({ owner: ASK_SENDS });
    const approvalId = pendingId(await h.call({ args: SEND }));
    const notifier = notifierFor(h, [fakeSender("email"), fakeSender("web_push")]);

    notifier.approvalRequested(approvalId);
    await notifier.drain();

    // No email set and no device subscribed: the request waits on the page alone.
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)).toEqual([]);
  });

  it("are wired to the pipeline's new requests, and a repeat notifies no one again (I-51)", async () => {
    const { h } = await ownerWithRequest();
    const email = fakeSender("email");
    const notifier = notifierFor(h, [email]);
    for (const id of h.notified) notifier.approvalRequested(id);
    await h.call({ args: SEND });
    await notifier.drain();

    // The harness records each onApprovalRequested call: one, for the first ask.
    expect(h.notified).toHaveLength(1);
    expect(email.sent).toHaveLength(1);
  });
});

describe("heel user email", () => {
  it("sets and clears where a person's notifications go", async () => {
    const h = approvalHarness();
    const handle = createAdminHandler({
      db: h.t.db,
      orgId: h.t.orgId,
      vault: null,
      version: "test",
      publicUrl: PUBLIC_URL,
      now: () => h.clock.now,
    });

    expect(
      await handle({
        method: "user.email",
        params: { name: LOCAL_OWNER_NAME, email: "o@example.com" },
      }),
    ).toMatchObject({ ok: true, result: { email: "o@example.com" } });
    expect(
      await handle({ method: "user.email", params: { name: "nobody", email: "x@example.com" } }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(
      await handle({ method: "user.email", params: { name: LOCAL_OWNER_NAME, email: null } }),
    ).toMatchObject({ ok: true, result: { email: null } });
  });
});
