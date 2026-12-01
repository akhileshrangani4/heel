import { and, count, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { HeelQuery } from "./db.ts";
import {
  findPushSubscription,
  pushSubscriptionsOf,
  removePushSubscription,
} from "./notifications.ts";
import { pushSubscriptions } from "./schema/notifications.ts";

/**
 * Which push subscriptions count as a device: one per browser, made at the
 * address heel has now. The notifier and the Devices list read the rows
 * through notifications.ts; this file decides which rows stay.
 */

/** How many devices one person may have notifications on; the oldest is dropped past it. */
export const MAX_PUSH_SUBSCRIPTIONS = 10;

/** A subscription made at `origin`, or before heel recorded where it was made. */
function madeAt(origin: string) {
  return or(isNull(pushSubscriptions.origin), eq(pushSubscriptions.origin, origin));
}

/** How many devices anyone on this heel has turned notifications on for at `origin`. */
export function countPushDevices(db: HeelQuery, orgId: string, origin: string): number {
  return (
    db
      .select({ n: count() })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.orgId, orgId), madeAt(origin)))
      .get()?.n ?? 0
  );
}

/**
 * Stores a device's subscription for a person. A device that subscribes
 * again replaces its keys, and a browser that sends the same `deviceId` with
 * a new endpoint replaces its earlier row instead of adding one. An endpoint
 * that already belongs to someone else isn't moved (false): taking it would
 * silence their device. Past MAX_PUSH_SUBSCRIPTIONS the person's oldest
 * devices are dropped.
 */
export function savePushSubscription(
  db: HeelQuery,
  input: {
    orgId: string;
    userId: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    /** A short device name from the browser, such as "iPhone Safari". */
    label?: string | null;
    /** The browser's own id for itself; null when it sent none. */
    deviceId?: string | null;
    /** heel's public origin the browser subscribed at. */
    origin?: string | null;
    now: Date;
  },
): boolean {
  const existing = findPushSubscription(db, input.endpoint);
  if (existing !== null && existing.userId !== input.userId) return false;
  const deviceId = input.deviceId ?? null;
  const origin = input.origin ?? null;
  if (deviceId !== null) {
    // Only this person's rows: a device id is the browser's word, not proof.
    db.delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.orgId, input.orgId),
          eq(pushSubscriptions.userId, input.userId),
          eq(pushSubscriptions.deviceId, deviceId),
          ne(pushSubscriptions.endpoint, input.endpoint),
        ),
      )
      .run();
  }
  const fields = {
    p256dh: input.p256dh,
    auth: input.auth,
    label: input.label ?? null,
    deviceId,
    origin,
    createdAt: input.now,
  };
  db.insert(pushSubscriptions)
    .values({ endpoint: input.endpoint, orgId: input.orgId, userId: input.userId, ...fields })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: fields })
    .run();
  const mine = pushSubscriptionsOf(db, input.orgId, input.userId).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
  );
  for (const old of mine.slice(MAX_PUSH_SUBSCRIPTIONS)) {
    removePushSubscription(db, old.endpoint, input.userId);
  }
  return true;
}

/**
 * Drops every subscription made at another origin than `origin`, in any org:
 * after heel moves to a new address, a browser's subscription from the old
 * one would still be notified and open the old address. Ones made before
 * heel recorded an origin stay. Returns how many were dropped.
 */
export function dropPushSubscriptionsMadeElsewhere(db: HeelQuery, origin: string): number {
  return db
    .delete(pushSubscriptions)
    .where(and(isNotNull(pushSubscriptions.origin), ne(pushSubscriptions.origin, origin)))
    .run().changes;
}
