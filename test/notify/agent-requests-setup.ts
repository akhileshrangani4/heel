import { eq } from "drizzle-orm";
import { addAgent } from "../../src/gateway/agents.ts";
import type { ChannelSender, DeliveryTarget } from "../../src/notify/channels.ts";
import type { Notice } from "../../src/notify/message.ts";
import { Notifier } from "../../src/notify/notifier.ts";
import { proposeRules } from "../../src/proposals/rules.ts";
import { LOCAL_OWNER_NAME } from "../../src/store/install.ts";
import { setUserEmail } from "../../src/store/notifications.ts";
import { savePushSubscription } from "../../src/store/push-devices.ts";
import {
  type NotifyChannel,
  notificationDeliveries,
} from "../../src/store/schema/notifications.ts";
import { captureLogger } from "../helpers/log.ts";
import { testStore } from "../helpers/store.ts";

/**
 * An owner with a phone and an email, an agent and fake senders: the setup
 * the proposal and connection request notification tests share.
 */

export const PUBLIC_URL = new URL("https://heel.example.com");

export const PHONE = "https://push.example.com/send/phone-1";

export const NOW = new Date("2026-11-19T12:00:00Z");

/** A rule object as an agent sends it; `then` is the rules file's own key. */
const ruleOf = (name: string) =>
  // biome-ignore lint/suspicious/noThenProperty: `then` is the rules file's key.
  ({ name, match: { action: "github.read" }, then: "allow" });

export function fakeSender(channel: NotifyChannel) {
  const sent: { target: DeliveryTarget; notice: Notice }[] = [];
  const sender: ChannelSender = {
    channel,
    send: async (target, notice) => {
      sent.push({ target, notice });
      return { kind: "sent" };
    },
  };
  return { sender, sent };
}

export function setUp() {
  const t = testStore();
  const { agentId } = addAgent(t.db, { orgId: t.orgId, ownerId: t.ownerId, name: "repo-bot" }, NOW);
  setUserEmail(t.db, t.orgId, LOCAL_OWNER_NAME, "owner@example.com");
  savePushSubscription(t.db, {
    orgId: t.orgId,
    userId: t.ownerId,
    endpoint: PHONE,
    p256dh: "p256dh-key",
    auth: "auth-secret",
    now: NOW,
  });
  const who = { orgId: t.orgId, ownerId: t.ownerId, agentId };
  const propose = (...names: string[]) => {
    const outcome = proposeRules(
      t.db,
      who,
      {
        rules: names.map((name) => ({ rule: ruleOf(name), why: "secret-looking why text" })),
        reason: "so I can review your repos",
      },
      NOW,
    );
    if (!outcome.ok) throw new Error(outcome.problems.join("; "));
    return outcome.proposalId;
  };
  const notifierWith = (senders: ChannelSender[]) =>
    new Notifier({
      db: t.db,
      orgId: t.orgId,
      log: captureLogger().logger,
      publicUrl: PUBLIC_URL,
      senders,
      now: () => NOW,
    });
  const deliveries = (proposalId: string) =>
    t.db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.proposalId, proposalId))
      .all();
  return { t, agentId, propose, notifierWith, deliveries };
}
