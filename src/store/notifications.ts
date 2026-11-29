import { and, asc, count, eq, isNull, lte, type SQL } from "drizzle-orm";
import { approverIds } from "./approvals.ts";
import type { HeelDb, HeelQuery } from "./db.ts";
import { newId } from "./ids.ts";
import { approvals } from "./schema/approvals.ts";
import {
  type NotifyChannel,
  notificationDeliveries,
  pushSubscriptions,
} from "./schema/notifications.ts";
import { users } from "./schema/org.ts";
import { agentRequests, ruleProposals } from "./schema/proposals.ts";

/**
 * The notification outbox, push subscriptions and people's email addresses.
 * The notifier (src/notify) reads and writes these;
 * nothing here sends anything.
 */

export type { NotifyChannel };
export type DeliveryRow = typeof notificationDeliveries.$inferSelect;
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

/** What a delivery tells someone about: a request, or a rule proposal. */
type Subject = { approvalId: string } | { proposalId: string } | { requestId: string };

/**
 * One delivery per channel and target for each person: web push to every
 * device they turned on, email and Slack to their address when they have
 * one. Disabled people get nothing. Queuing the same subject twice adds
 * nothing. Returns how many were queued.
 */
function enqueueFor(
  db: HeelDb,
  input: { orgId: string; subject: Subject; channels: ReadonlySet<NotifyChannel>; now: Date },
  userIds: Iterable<string>,
): number {
  const rows: (typeof notificationDeliveries.$inferInsert)[] = [];
  const queue = (userId: string, channel: NotifyChannel, target: string) =>
    rows.push({
      id: newId("delivery"),
      orgId: input.orgId,
      ...input.subject,
      userId,
      channel,
      target,
      status: "pending",
      nextAttemptAt: input.now,
      createdAt: input.now,
    });

  for (const userId of userIds) {
    const person = db
      .select({ email: users.email, disabledAt: users.disabledAt })
      .from(users)
      .where(and(eq(users.orgId, input.orgId), eq(users.id, userId)))
      .get();
    if (person === undefined || person.disabledAt !== null) continue;
    if (input.channels.has("web_push")) {
      for (const device of pushSubscriptionsOf(db, input.orgId, userId))
        queue(userId, "web_push", device.endpoint);
    }
    if (person.email !== null) {
      if (input.channels.has("email")) queue(userId, "email", person.email);
      if (input.channels.has("slack")) queue(userId, "slack", person.email);
    }
  }
  if (rows.length === 0) return 0;
  return db.insert(notificationDeliveries).values(rows).onConflictDoNothing().run().changes;
}

/**
 * Queues deliveries for a new request to its approvers: the account's
 * owner, or the admins for an org ask (the same people the approval page
 * lets decide). Returns how many were queued.
 */
export function enqueueApprovalNotifications(
  db: HeelDb,
  input: { orgId: string; approvalId: string; channels: ReadonlySet<NotifyChannel>; now: Date },
): number {
  const approval = db
    .select({
      orgId: approvals.orgId,
      account: approvals.account,
      origin: approvals.origin,
      // The call decides who is asked: per-repo approvers route by its repo.
      call: approvals.call,
    })
    .from(approvals)
    .where(and(eq(approvals.orgId, input.orgId), eq(approvals.id, input.approvalId)))
    .get();
  if (approval === undefined) return 0;
  return enqueueFor(
    db,
    { ...input, subject: { approvalId: input.approvalId } },
    approverIds(db, approval),
  );
}

/**
 * Queues deliveries for a new rule proposal to the one person
 * who can add it: the proposing agent's owner. Returns how many were queued.
 */
export function enqueueProposalNotifications(
  db: HeelDb,
  input: { orgId: string; proposalId: string; channels: ReadonlySet<NotifyChannel>; now: Date },
): number {
  const proposal = db
    .select({ ownerId: ruleProposals.ownerId })
    .from(ruleProposals)
    .where(and(eq(ruleProposals.orgId, input.orgId), eq(ruleProposals.id, input.proposalId)))
    .get();
  if (proposal === undefined) return 0;
  return enqueueFor(db, { ...input, subject: { proposalId: input.proposalId } }, [
    proposal.ownerId,
  ]);
}

/**
 * Queues deliveries for a new agent request (a connection) to
 * the one person who can approve it: the requesting agent's owner.
 */
export function enqueueRequestNotifications(
  db: HeelDb,
  input: { orgId: string; requestId: string; channels: ReadonlySet<NotifyChannel>; now: Date },
): number {
  const request = db
    .select({ ownerId: agentRequests.ownerId })
    .from(agentRequests)
    .where(and(eq(agentRequests.orgId, input.orgId), eq(agentRequests.id, input.requestId)))
    .get();
  if (request === undefined) return 0;
  return enqueueFor(db, { ...input, subject: { requestId: input.requestId } }, [request.ownerId]);
}

/** Due deliveries, oldest first, in every org: one worker sends them all. */
export function dueDeliveries(db: HeelQuery, now: Date, limit: number): DeliveryRow[] {
  return db
    .select()
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.status, "pending"),
        lte(notificationDeliveries.nextAttemptAt, now),
      ),
    )
    .orderBy(asc(notificationDeliveries.nextAttemptAt), asc(notificationDeliveries.createdAt))
    .limit(limit)
    .all();
}

/** What became of one attempt; see `Notifier` for how each is reached. */
export type DeliveryUpdate =
  | { status: "sent"; at: Date }
  | { status: "pending"; attempts: number; nextAttemptAt: Date; reason: string }
  | { status: "failed"; attempts: number; reason: string }
  | { status: "dropped"; reason: string };

/** Any org's: one worker sends every org's deliveries, and the id is heel's own. */
export function updateDelivery(db: HeelQuery, id: string, update: DeliveryUpdate): void {
  const set: Partial<typeof notificationDeliveries.$inferInsert> = { status: update.status };
  switch (update.status) {
    case "sent":
      set.sentAt = update.at;
      set.lastError = null;
      break;
    case "pending":
      set.attempts = update.attempts;
      set.nextAttemptAt = update.nextAttemptAt;
      set.lastError = update.reason;
      break;
    case "failed":
      set.attempts = update.attempts;
      set.lastError = update.reason;
      break;
    case "dropped":
      set.lastError = update.reason;
      break;
  }
  db.update(notificationDeliveries).set(set).where(eq(notificationDeliveries.id, id)).run();
}

/** Any org's: only tests read a request's deliveries, by its id. */
export function deliveriesFor(db: HeelQuery, approvalId: string): DeliveryRow[] {
  return db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.approvalId, approvalId))
    .orderBy(asc(notificationDeliveries.createdAt), asc(notificationDeliveries.channel))
    .all();
}

export function pushSubscriptionsOf(
  db: HeelQuery,
  orgId: string,
  userId: string,
): PushSubscriptionRow[] {
  return db
    .select()
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.orgId, orgId), eq(pushSubscriptions.userId, userId)))
    .all();
}

/** Any org's: an endpoint is unique across heel, whoever saved it. */
export function findPushSubscription(db: HeelQuery, endpoint: string): PushSubscriptionRow | null {
  return (
    db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint)).get() ??
    null
  );
}

/** How many devices anyone on this heel has turned notifications on for. */
export function countPushDevices(db: HeelQuery, orgId: string): number {
  return (
    db
      .select({ n: count() })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.orgId, orgId))
      .get()?.n ?? 0
  );
}

/** How many devices one person may have notifications on; the oldest is dropped past it. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

/**
 * Stores a device's subscription for a person. A device that subscribes
 * again replaces its keys. An endpoint that already belongs to someone else
 * isn't moved (false): taking it would silence their device. Past
 * MAX_PUSH_SUBSCRIPTIONS the person's oldest devices are dropped.
 */
export function savePushSubscription(
  db: HeelQuery,
  input: {
    orgId: string;
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    now: Date;
  },
): boolean {
  const existing = findPushSubscription(db, input.endpoint);
  if (existing !== null && existing.userId !== input.userId) return false;
  db.insert(pushSubscriptions)
    .values({
      endpoint: input.endpoint,
      orgId: input.orgId,
      userId: input.userId,
      p256dh: input.p256dh,
      auth: input.auth,
      createdAt: input.now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { p256dh: input.p256dh, auth: input.auth, createdAt: input.now },
    })
    .run();
  const mine = pushSubscriptionsOf(db, input.orgId, input.userId).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  for (const old of mine.slice(MAX_PUSH_SUBSCRIPTIONS)) {
    removePushSubscription(db, old.endpoint, input.userId);
  }
  return true;
}

/** Turns notifications off on every device of a person; how many there were. */
export function removeAllPushSubscriptions(db: HeelQuery, orgId: string, userId: string): number {
  return db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.orgId, orgId), eq(pushSubscriptions.userId, userId)))
    .run().changes;
}

/**
 * Removes a subscription; `userId` limits it to that person's own devices when given.
 * Any org's without `userId`: a push service names only the endpoint it dropped.
 */
export function removePushSubscription(db: HeelQuery, endpoint: string, userId?: string): boolean {
  const where = subscriptionMatch(endpoint, userId);
  return db.delete(pushSubscriptions).where(where).run().changes === 1;
}

function subscriptionMatch(endpoint: string, userId: string | undefined): SQL | undefined {
  if (userId === undefined) return eq(pushSubscriptions.endpoint, endpoint);
  return and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, userId));
}

/** Sets or clears where email and Slack notifications reach a person. False when no such user. */
export function setUserEmail(
  db: HeelDb,
  orgId: string,
  name: string,
  email: string | null,
): boolean {
  return (
    db
      .update(users)
      .set({ email })
      .where(and(eq(users.orgId, orgId), eq(users.name, name), isNull(users.disabledAt)))
      .run().changes === 1
  );
}
