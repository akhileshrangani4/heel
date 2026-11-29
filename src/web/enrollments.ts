import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import { enrollments, passkeys, users } from "../store/schema/org.ts";
import { relyingPartyFor } from "./passkeys.ts";

/** How long a `heel user enroll` link stays valid. */
export const ENROLLMENT_TTL_MS = 15 * 60_000;
/**
 * How long a recovery link waits before it works. A local agent can run
 * `heel user enroll` on a same-user install; the wait gives the person time
 * to see the link on the approval page and cancel it.
 */
export const RECOVERY_DELAY_MS = 24 * 60 * 60_000;
/** How long a recovery link stays usable once it starts working. */
export const RECOVERY_WINDOW_MS = 24 * 60 * 60_000;

/** Pure: lower-case hex SHA-256 of an enrollment link token; only the hash is stored. */
export function hashEnrollmentToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface Enrollment {
  url: string;
  expiresAt: Date;
  /** For a recovery link, when it starts working; null when it works at once. */
  activeFrom: Date | null;
}

export class EnrollmentError extends Error {
  override readonly name = "EnrollmentError";
  readonly code: "unknown_user" | "user_disabled";

  constructor(code: "unknown_user" | "user_disabled", message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * A one-time link that adds a passkey for a user, valid 15 minutes.
 *
 * - **First passkey:** `heel user enroll <user>` over the admin socket.
 * - **Another device:** from the approval page, after the person confirms with
 *   a passkey they already have (`afterPasskey`). Works at once.
 * - **Recovery:** `heel user enroll`, or an admin on the People page, for
 *   someone who already has a passkey.
 *   It works only after `RECOVERY_DELAY_MS`, and the approval page shows it
 *   with a way to cancel, so an agent that can run `heel` can't quietly add
 *   a passkey of its own.
 *
 * No agent-plane route creates one (I-58).
 */
export function createEnrollment(
  db: HeelDb,
  input: {
    orgId: string;
    userName: string;
    publicUrl: URL;
    now: Date;
    afterPasskey?: boolean;
    /**
     * A passkey for an old address counts too (links made in the web app):
     * after `public_url` changes, nobody else may skip the day's wait by
     * making a link for someone who hasn't enrolled at the new address yet.
     */
    anyPasskeyIsRecovery?: boolean;
  },
): Enrollment {
  const user = db
    .select({ id: users.id, disabledAt: users.disabledAt })
    .from(users)
    .where(and(eq(users.orgId, input.orgId), eq(users.name, input.userName)))
    .get();
  if (user === undefined) {
    throw new EnrollmentError("unknown_user", `no user named "${input.userName}"`);
  }
  if (user.disabledAt !== null) {
    throw new EnrollmentError("user_disabled", `user "${input.userName}" is disabled`);
  }
  // On the host, only a passkey that works at this address counts: after
  // public_url changes, the old ones can't sign in here, so enrolling isn't
  // recovery. A link made in the web app counts any passkey (another person
  // makes it, so it always waits).
  const hasPasskey =
    db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(
        and(
          eq(passkeys.userId, user.id),
          input.anyPasskeyIsRecovery === true
            ? undefined
            : or(isNull(passkeys.rpId), eq(passkeys.rpId, relyingPartyFor(input.publicUrl).id)),
        ),
      )
      .get() !== undefined;
  const recovery = hasPasskey && input.afterPasskey !== true;
  const notBefore = recovery ? new Date(input.now.getTime() + RECOVERY_DELAY_MS) : null;
  const token = randomBytes(32).toString("base64url");
  const expiresAt =
    notBefore === null
      ? new Date(input.now.getTime() + ENROLLMENT_TTL_MS)
      : new Date(notBefore.getTime() + RECOVERY_WINDOW_MS);
  db.transaction((tx) => {
    tx.delete(enrollments)
      .where(or(lt(enrollments.expiresAt, input.now), eq(enrollments.userId, user.id)))
      .run();
    tx.insert(enrollments)
      .values({
        id: newId("enrollment"),
        orgId: input.orgId,
        userId: user.id,
        tokenHash: hashEnrollmentToken(token),
        createdAt: input.now,
        expiresAt,
        notBefore,
      })
      .run();
  });
  return {
    url: new URL(`/enroll/${token}`, input.publicUrl).href,
    expiresAt,
    activeFrom: notBefore,
  };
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
 * The unused, unexpired enrollment a link token names; null otherwise. A
 * recovery link that doesn't work yet is returned with `waitingUntil` set:
 * the page says when it will, and registering refuses until then.
 */
export function findEnrollment(db: HeelDb, token: string, now: Date): OpenEnrollment | null {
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
    .where(and(eq(enrollments.tokenHash, hashEnrollmentToken(token)), isNull(enrollments.usedAt)))
    .get();
  if (row === undefined || row.disabledAt !== null) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  return {
    id: row.id,
    orgId: row.orgId,
    userId: row.userId,
    userName: row.userName,
    expiresAt: row.expiresAt,
    waitingUntil:
      row.notBefore !== null && row.notBefore.getTime() > now.getTime() ? row.notBefore : null,
  };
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
    .flatMap((row) =>
      row.activeFrom === null || row.expiresAt.getTime() <= now.getTime()
        ? []
        : [{ ...row, activeFrom: row.activeFrom }],
    );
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
