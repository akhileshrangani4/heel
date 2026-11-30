import { and, asc, desc, eq } from "drizzle-orm";
import type { HeelQuery } from "./db.ts";
import {
  type DeliveryStatus,
  type NotifyChannel,
  notificationDeliveries,
} from "./schema/notifications.ts";

/**
 * What a person may see of their own notifications: where each went and what
 * became of it. Never the target (a push endpoint or an address) and never
 * anyone else's rows: other approvers' devices are theirs.
 */

export interface DeliveryView {
  channel: NotifyChannel;
  /** The device's name for a web push; null for email, Slack and devices saved before names. */
  label: string | null;
  status: DeliveryStatus;
  attempts: number;
  /** A short code or status, never message content. */
  lastError: string | null;
  createdAt: Date;
  sentAt: Date | null;
}

/** What a delivery tells someone about. */
export type DeliverySubject =
  | { approvalId: string }
  | { proposalId: string }
  | { requestId: string };

const VIEW = {
  channel: notificationDeliveries.channel,
  label: notificationDeliveries.label,
  status: notificationDeliveries.status,
  attempts: notificationDeliveries.attempts,
  lastError: notificationDeliveries.lastError,
  createdAt: notificationDeliveries.createdAt,
  sentAt: notificationDeliveries.sentAt,
};

function subjectMatch(subject: DeliverySubject) {
  if ("approvalId" in subject) return eq(notificationDeliveries.approvalId, subject.approvalId);
  if ("proposalId" in subject) return eq(notificationDeliveries.proposalId, subject.proposalId);
  return eq(notificationDeliveries.requestId, subject.requestId);
}

/** One person's deliveries about a call approval, connection request or rule proposal. */
export function deliveriesFor(
  db: HeelQuery,
  orgId: string,
  subject: DeliverySubject,
  userId: string,
): DeliveryView[] {
  return db
    .select(VIEW)
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.orgId, orgId),
        eq(notificationDeliveries.userId, userId),
        subjectMatch(subject),
      ),
    )
    .orderBy(asc(notificationDeliveries.createdAt), asc(notificationDeliveries.channel))
    .all();
}

/**
 * The newest delivery to each of these push endpoints, for one person. Matched
 * on the person too, so an endpoint a browser once gave someone else shows
 * nothing of theirs. Keyed by endpoint for the caller, which already has them.
 */
export function lastPushDeliveries(
  db: HeelQuery,
  orgId: string,
  userId: string,
  endpoints: readonly string[],
): Map<string, DeliveryView> {
  const last = new Map<string, DeliveryView>();
  for (const endpoint of endpoints) {
    const row = db
      .select(VIEW)
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.orgId, orgId),
          eq(notificationDeliveries.userId, userId),
          eq(notificationDeliveries.channel, "web_push"),
          eq(notificationDeliveries.target, endpoint),
        ),
      )
      .orderBy(desc(notificationDeliveries.createdAt))
      .limit(1)
      .get();
    if (row !== undefined) last.set(endpoint, row);
  }
  return last;
}
