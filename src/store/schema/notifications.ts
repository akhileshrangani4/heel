import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { approvals } from "./approvals.ts";
import { createdAt, sqlList } from "./columns.ts";
import { orgs, users } from "./org.ts";
import { agentRequests, ruleProposals } from "./proposals.ts";

/** Web push subscriptions from the installable approval page. */
export const pushSubscriptions = sqliteTable(
  "push_subscriptions",
  {
    endpoint: text("endpoint").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** A short device name from the browser at subscribe time, such as "iPhone Safari". */
    label: text("label"),
    /**
     * The browser's own id for itself, kept in its storage at heel's origin:
     * a browser that subscribes again replaces its row instead of adding one.
     * Null for subscriptions made before heel asked for it.
     */
    deviceId: text("device_id"),
    /**
     * The origin (public_url) the subscription was made at. Once heel moves
     * to a new address, ones made at the old origin are dropped. Null for
     * subscriptions made before heel recorded it.
     */
    origin: text("origin"),
    createdAt: createdAt(),
  },
  (t) => [
    index("push_subscriptions_user").on(t.userId),
    index("push_subscriptions_device").on(t.userId, t.deviceId),
  ],
);

export const NOTIFY_CHANNELS = ["web_push", "email", "slack"] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];

export const DELIVERY_STATUSES = ["pending", "sent", "failed", "dropped"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/**
 * The notification outbox. A new approval request gets one row per approver and channel;
 * the notifier sends due rows and retries with backoff. A failed delivery
 * never changes the request: it stays pending and listed on the page.
 *
 * - `sent`: delivered to the channel.
 * - `failed`: gave up after the last retry.
 * - `dropped`: no longer worth sending (the request was decided or expired,
 *   or the push subscription is gone).
 */
export const notificationDeliveries = sqliteTable(
  "notification_deliveries",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    /** The request this tells someone about; exactly one of this and `proposalId` is set. */
    approvalId: text("approval_id").references(() => approvals.id),
    /** The rule proposal this tells its owner about. */
    proposalId: text("proposal_id").references(() => ruleProposals.id),
    /** The agent's request (a connection) this tells its owner about. */
    requestId: text("request_id").references(() => agentRequests.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    channel: text("channel", { enum: NOTIFY_CHANNELS }).notNull(),
    /** The push endpoint or email address. */
    target: text("target").notNull(),
    /** The device's name for a web push, copied so it outlives the subscription. */
    label: text("label"),
    status: text("status", { enum: DELIVERY_STATUSES }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" }).notNull(),
    /** Why the last attempt failed: a short code or status, never message content. */
    lastError: text("last_error"),
    createdAt: createdAt(),
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("notification_deliveries_once").on(t.approvalId, t.userId, t.channel, t.target),
    uniqueIndex("notification_deliveries_proposal_once").on(
      t.proposalId,
      t.userId,
      t.channel,
      t.target,
    ),
    uniqueIndex("notification_deliveries_request_once").on(
      t.requestId,
      t.userId,
      t.channel,
      t.target,
    ),
    check(
      "notification_deliveries_subject",
      sql`("approval_id" IS NOT NULL) + ("proposal_id" IS NOT NULL) + ("request_id" IS NOT NULL) = 1`,
    ),
    index("notification_deliveries_due").on(t.status, t.nextAttemptAt),
    check("notification_deliveries_channel", sql`"channel" IN (${sqlList(NOTIFY_CHANNELS)})`),
    check("notification_deliveries_status", sql`"status" IN (${sqlList(DELIVERY_STATUSES)})`),
  ],
);
