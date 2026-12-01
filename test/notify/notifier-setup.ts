import type { ChannelSender, DeliveryTarget, SendOutcome } from "../../src/notify/channels.ts";
import type { Notice } from "../../src/notify/message.ts";
import { RETRY_DELAYS_MS } from "../../src/notify/message.ts";
import { Notifier } from "../../src/notify/notifier.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import { setUserEmail } from "../../src/store/notifications.ts";
import { savePushSubscription } from "../../src/store/push-devices.ts";
import type { NotifyChannel } from "../../src/store/schema/notifications.ts";
import { type ApprovalHarness, approvalHarness, pendingId, SEND } from "../helpers/approvals.ts";
import { captureLogger } from "../helpers/log.ts";
import { oneRule } from "../helpers/pipeline.ts";

/**
 * Fake senders, a notifier, and an owner with a request waiting: the setup
 * the approval notification tests share.
 */

export const PUBLIC_URL = new URL("https://heel.example.com");

export const ASK_SENDS = oneRule("{ action: email.send }", "ask");

export const PHONE = "https://push.example.com/send/phone-1";

export const FIRST_RETRY_MS = RETRY_DELAYS_MS[0] ?? 0;

/** A sender that records what it was asked to send and answers with `outcome`. */
export function fakeSender(
  channel: NotifyChannel,
  outcome: () => SendOutcome = () => ({ kind: "sent" }),
): ChannelSender & { sent: { target: DeliveryTarget; notice: Notice }[] } {
  const sent: { target: DeliveryTarget; notice: Notice }[] = [];
  return {
    channel,
    sent,
    send: async (target, notice) => {
      sent.push({ target, notice });
      return outcome();
    },
  };
}

export function notifierFor(
  h: ApprovalHarness,
  senders: ChannelSender[],
  log = captureLogger().logger,
): Notifier {
  return new Notifier({
    db: h.t.db,
    orgId: h.t.orgId,
    log,
    publicUrl: PUBLIC_URL,
    senders,
    now: () => h.clock.now,
  });
}

/** The owner with an email and one phone subscribed, and a pending send waiting on them. */
export async function ownerWithRequest(
  reason?: string,
): Promise<{ h: ApprovalHarness; approvalId: string }> {
  const h = approvalHarness({ owner: ASK_SENDS });
  setUserEmail(h.t.db, h.t.orgId, LOCAL_OWNER_NAME, "owner@example.com");
  savePushSubscription(h.t.db, {
    orgId: h.t.orgId,
    userId: h.t.ownerId,
    endpoint: PHONE,
    p256dh: "p256dh-key",
    auth: "auth-secret",
    now: h.clock.now,
  });
  const approvalId = pendingId(
    await h.call({ args: SEND, ...(reason !== undefined && { reason }) }),
  );
  return { h, approvalId };
}
