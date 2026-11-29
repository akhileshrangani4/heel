import { and, eq, gt, isNull } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { type UserRole, users } from "./schema/org.ts";
import { type SessionMethod, sessions } from "./schema/sign-in.ts";

export type { SessionMethod };

/** A live session and the person it signs in. */
export interface LiveSession {
  orgId: string;
  userId: string;
  userName: string;
  role: UserRole;
  method: SessionMethod;
  csrfToken: string;
  expiresAt: Date;
}

export interface NewSession {
  /** SHA-256 of the cookie value; the cookie itself is never stored. */
  id: string;
  orgId: string;
  userId: string;
  method: SessionMethod;
  csrfToken: string;
  now: Date;
  expiresAt: Date;
}

export function saveSession(db: HeelDb, input: NewSession): void {
  db.insert(sessions)
    .values({
      id: input.id,
      orgId: input.orgId,
      userId: input.userId,
      method: input.method,
      csrfToken: input.csrfToken,
      createdAt: input.now,
      expiresAt: input.expiresAt,
    })
    .run();
}

/**
 * The session with this id; null when it is unknown, ended, expired or its user is disabled.
 * Any org's: the session cookie is how heel learns the org.
 */
export function findLiveSession(db: HeelDb, id: string, now: Date): LiveSession | null {
  const row = db
    .select({
      orgId: sessions.orgId,
      userId: sessions.userId,
      userName: users.name,
      role: users.role,
      method: sessions.method,
      csrfToken: sessions.csrfToken,
      expiresAt: sessions.expiresAt,
      disabledAt: users.disabledAt,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), isNull(sessions.endedAt), gt(sessions.expiresAt, now)))
    .get();
  if (row === undefined || row.disabledAt !== null) return null;
  const { disabledAt: _disabled, ...session } = row;
  return session;
}

/**
 * Ends the session with this id. Ending an unknown or ended session is a no-op.
 * Any org's: the session cookie is how heel learns the org.
 */
export function endSessionById(db: HeelDb, id: string, now: Date): void {
  db.update(sessions)
    .set({ endedAt: now })
    .where(and(eq(sessions.id, id), isNull(sessions.endedAt)))
    .run();
}
