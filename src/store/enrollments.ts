import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { newId } from "./ids.ts";
import { enrollments, users } from "./schema/org.ts";

export interface NewEnrollment {
  orgId: string;
  userId: string;
  /** SHA-256 of the link token; the token itself is never stored. */
  tokenHash: string;
  now: Date;
  expiresAt: Date;
  notBefore: Date | null;
}

/**
 * Stores an enrollment link. Expired links, and any earlier link for the
 * same user, are removed first: a new link replaces the old one.
 */
export function saveEnrollment(db: HeelDb, input: NewEnrollment): void {
  db.transaction((tx) => {
    tx.delete(enrollments)
      .where(
        or(
          lt(enrollments.expiresAt, input.now),
          and(eq(enrollments.orgId, input.orgId), eq(enrollments.userId, input.userId)),
        ),
      )
      .run();
    tx.insert(enrollments)
      .values({
        id: newId("enrollment"),
        orgId: input.orgId,
        userId: input.userId,
        tokenHash: input.tokenHash,
        createdAt: input.now,
        expiresAt: input.expiresAt,
        notBefore: input.notBefore,
      })
      .run();
  });
}

export interface OpenEnrollment {
  id: string;
  orgId: string;
  userId: string;
  userName: string;
  expiresAt: Date;
  /** A recovery link that doesn't work yet: when it will. Null once it works. */
  waitingUntil: Date | null;
}

/**
 * The unused, unexpired enrollment with this token hash, for a person who
 * isn't disabled; null otherwise. A recovery link that doesn't work yet is
 * returned with `waitingUntil` set.
 * Any org's: the link's token is how heel learns the org.
 */
export function findOpenEnrollment(
  db: HeelDb,
  tokenHash: string,
  now: Date,
): OpenEnrollment | null {
  const row = db
    .select({
      id: enrollments.id,
      orgId: enrollments.orgId,
      userId: enrollments.userId,
      userName: users.name,
      expiresAt: enrollments.expiresAt,
      notBefore: enrollments.notBefore,
      disabledAt: users.disabledAt,
    })
    .from(enrollments)
    .innerJoin(users, eq(users.id, enrollments.userId))
    .where(and(eq(enrollments.tokenHash, tokenHash), isNull(enrollments.usedAt)))
    .get();
  if (row === undefined || row.disabledAt !== null) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    userName: row.userName,
    expiresAt: row.expiresAt,
    waitingUntil: notYet(row.notBefore, now),
  };
}

/** `notBefore` while it is still in the future; null once the link works. */
function notYet(notBefore: Date | null, now: Date): Date | null {
  if (notBefore === null || notBefore.getTime() <= now.getTime()) return null;
  return notBefore;
}

/** A recovery link someone made that hasn't been used or cancelled, for the approval page. */
export interface PendingRecovery {
  id: string;
  userId: string;
  userName: string;
  createdAt: Date;
  activeFrom: Date;
}

export function pendingRecoveries(db: HeelDb, orgId: string, now: Date): PendingRecovery[] {
  return db
    .select({
      id: enrollments.id,
      userId: enrollments.userId,
      userName: users.name,
      createdAt: enrollments.createdAt,
      activeFrom: enrollments.notBefore,
      expiresAt: enrollments.expiresAt,
    })
    .from(enrollments)
    .innerJoin(users, eq(users.id, enrollments.userId))
    .where(and(eq(enrollments.orgId, orgId), isNull(enrollments.usedAt)))
    .all()
    .flatMap((row) => {
      if (row.activeFrom === null || row.expiresAt.getTime() <= now.getTime()) return [];
      return [{ ...row, activeFrom: row.activeFrom }];
    });
}

/** Cancels an unused enrollment link. True when one was cancelled. */
export function cancelEnrollment(db: HeelDb, orgId: string, id: string): boolean {
  return (
    db
      .delete(enrollments)
      .where(and(eq(enrollments.orgId, orgId), eq(enrollments.id, id), isNull(enrollments.usedAt)))
      .run().changes === 1
  );
}
