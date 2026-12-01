import { describe, expect, it } from "vitest";
import { RETRY_DELAYS_MS } from "../../src/notify/message.ts";
import { deliveriesFor, lastPushDeliveries } from "../../src/store/deliveries.ts";
import { findPushSubscription } from "../../src/store/notifications.ts";
import { savePushSubscription } from "../../src/store/push-devices.ts";
import { deliveryOutcome } from "../../src/web/ui/delivery-lines.ts";
import { captureLogger } from "../helpers/log.ts";
import { fakeSender, notifierFor, ownerWithRequest, PHONE } from "./notifier-setup.ts";

/**
 * What heel keeps so a person can see whether a notification reached them
 * (#259): the device's name on each delivery, only their own rows, and a log
 * line when heel gives up.
 */

function linesSaying(output: string, msg: string): Record<string, unknown>[] {
  return output
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((line) => line["msg"] === msg);
}

describe("delivery status", () => {
  it("keeps the device's name on the delivery after the push service says it's gone", async () => {
    const { h, approvalId } = await ownerWithRequest();
    savePushSubscription(h.t.db, {
      orgId: h.t.orgId,
      userId: h.t.ownerId,
      endpoint: PHONE,
      p256dh: "p256dh-key",
      auth: "auth-secret",
      label: "iPhone Safari",
      now: h.clock.now,
    });
    const notifier = notifierFor(h, [
      fakeSender("web_push", () => ({ kind: "gone", reason: "statusCode 410" })),
    ]);
    notifier.approvalRequested(approvalId);
    await notifier.drain();

    expect(findPushSubscription(h.t.db, PHONE)).toBeNull();
    const [delivery] = deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId);
    expect(delivery).toMatchObject({ channel: "web_push", label: "iPhone Safari" });
    expect(delivery).not.toHaveProperty("target");
    expect(delivery && deliveryOutcome(delivery)).toBe("device_off");
  });

  it("shows a person only their own deliveries", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const sam = h.addUser("sam", "admin").userId;
    const notifier = notifierFor(h, [fakeSender("web_push"), fakeSender("email")]);
    notifier.approvalRequested(approvalId);
    await notifier.drain();

    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, h.t.ownerId)).toHaveLength(2);
    expect(deliveriesFor(h.t.db, h.t.orgId, { approvalId }, sam)).toEqual([]);
    expect(lastPushDeliveries(h.t.db, h.t.orgId, sam, [PHONE]).size).toBe(0);
    expect(lastPushDeliveries(h.t.db, h.t.orgId, h.t.ownerId, [PHONE]).get(PHONE)).toMatchObject({
      status: "sent",
    });
  });

  it("logs the last failure when it gives up, never the target", async () => {
    const { h, approvalId } = await ownerWithRequest();
    const log = captureLogger();
    const notifier = notifierFor(
      h,
      [fakeSender("email", () => ({ kind: "retry", reason: "responseCode 451" }))],
      log.logger,
    );
    notifier.approvalRequested(approvalId);
    await notifier.drain();
    for (const delay of RETRY_DELAYS_MS) {
      h.clock.advance(delay);
      await notifier.drain();
    }

    const [gaveUp, ...more] = linesSaying(log.output(), "notification not delivered; giving up");
    expect(more).toEqual([]);
    expect(gaveUp).toMatchObject({
      channel: "email",
      approvalId,
      reason: "responseCode 451",
      attempts: RETRY_DELAYS_MS.length + 1,
    });
    expect(log.output()).not.toMatch(/owner@example\.com/);
  });

  it("reads every reason the notifier and channels write", () => {
    const dropped = (lastError: string) =>
      deliveryOutcome({ status: "dropped", attempts: 0, lastError });
    expect(dropped("request_settled")).toBe("settled");
    expect(dropped("channel_off")).toBe("channel_off");
    expect(dropped("subscription_removed")).toBe("device_off");
    expect(dropped("statusCode 404")).toBe("device_off");
    expect(dropped("statusCode 410")).toBe("device_off");
    expect(dropped("users_not_found")).toBe("no_slack_user");
    expect(dropped("something new")).toBe("not_delivered");
    expect(deliveryOutcome({ status: "pending", attempts: 0, lastError: null })).toBe("sending");
    expect(deliveryOutcome({ status: "pending", attempts: 2, lastError: "timeout" })).toBe(
      "retrying",
    );
  });
});
