import { and, count, eq, gt, isNull, lt } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import { newId } from "./ids.ts";
import { type UserRole, users } from "./schema/org.ts";
import { oidcSignIns, sessions } from "./schema/sign-in.ts";

/**
 * Team sign-in's rows: a sign-in waiting for the person to come back from
 * the IdP, and the user and sessions a sign-in changes. src/teams/sign-in.ts
 * says what they mean.
 */

/** Sign-ins in progress at once, so unauthenticated requests can't grow the table without bound. */
export const MAX_PENDING = 1_000;

export type PendingSignInRow = typeof oidcSignIns.$inferSelect;

/**
 * Stores a pending sign-in under `row.id`, the hash of the cookie that binds
 * it to one browser, after removing expired ones. Refused, storing nothing,
 * when MAX_PENDING are already in progress.
 */
export function savePendingSignIn(
  db: HeelDb,
  row: PendingSignInRow,
  now: Date,
): { ok: true } | Failure<"too_many_sign_ins"> {
  return db.transaction((tx): { ok: true } | Failure<"too_many_sign_ins"> => {
    tx.delete(oidcSignIns).where(lt(oidcSignIns.expiresAt, now)).run();
    const live = tx.select({ n: count() }).from(oidcSignIns).get()?.n ?? 0;
    if (live >= MAX_PENDING) {
      return { ok: false, code: "too_many_sign_ins", message: "too many sign-ins in progress" };
    }
    tx.insert(oidcSignIns)
      .values({
        id: row.id,
        state: row.state,
        nonce: row.nonce,
        codeVerifier: row.codeVerifier,
        next: row.next,
        expiresAt: row.expiresAt,
      })
      .run();
    return { ok: true };
  });
}

/** The pending sign-in stored under `id`, removed as it is read; null if none is live. */
export function takePendingSignIn(db: HeelDb, id: string, now: Date): PendingSignInRow | null {
  return db.transaction((tx) => {
    const row = tx.select().from(oidcSignIns).where(eq(oidcSignIns.id, id)).get();
    tx.delete(oidcSignIns).where(eq(oidcSignIns.id, id)).run();
    if (row === undefined || row.expiresAt.getTime() <= now.getTime()) return null;
    return row;
  });
}

/**
 * For an identity out of every mapped group: its user, if heel has one,
 * becomes a member with no groups, and every live session of theirs ends.
 */
export function demoteAndSignOut(db: HeelDb, orgId: string, subject: string, now: Date): void {
  db.transaction((tx) => {
    const existing = tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.oidcSubject, subject)))
      .get();
    if (existing === undefined) return;
    tx.update(users).set({ role: "member", groups: [] }).where(eq(users.id, existing.id)).run();
    tx.update(sessions)
      .set({ endedAt: now })
      .where(
        and(
          eq(sessions.userId, existing.id),
          isNull(sessions.endedAt),
          gt(sessions.expiresAt, now),
        ),
      )
      .run();
  });
}

/** A signed-in identity whose groups grant a role. */
export interface SignedInIdentity {
  /** Issuer and subject together, as heel stores them. */
  subject: string;
  role: UserRole;
  groups: string[];
  email: string | null;
  /** The name a new user gets; null when the IdP's name gives none. */
  name: string | null;
}

/** The IdP's email, set only while heel has none for the person. */
function emailIfMissing(stored: string | null, fromIdp: string | null): { email?: string } {
  if (stored !== null || fromIdp === null) return {};
  return { email: fromIdp };
}

type SignedInUser = { ok: true; userId: string } | Failure<"disabled" | "name_unavailable">;

/**
 * The user for a signed-in identity, with its role and groups read again,
 * or created on first sign-in. Refused when that user is disabled, or when a
 * new user's name is missing or already another user's, compared without case.
 */
export function signInUser(
  db: HeelDb,
  orgId: string,
  identity: SignedInIdentity,
  now: Date,
): SignedInUser {
  const { subject, role } = identity;
  return db.transaction((tx): SignedInUser => {
    const existing = tx
      .select({ id: users.id, disabledAt: users.disabledAt, email: users.email })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.oidcSubject, subject)))
      .get();
    if (existing !== undefined) {
      if (existing.disabledAt !== null) {
        return { ok: false, code: "disabled", message: "this person is disabled on heel" };
      }
      tx.update(users)
        .set({
          role,
          groups: identity.groups,
          groupsSyncedAt: now,
          ...emailIfMissing(existing.email, identity.email),
        })
        .where(eq(users.id, existing.id))
        .run();
      return { ok: true, userId: existing.id };
    }
    const name = identity.name;
    if (name === null) {
      const message = "the sign-in provider gave no name heel can use";
      return { ok: false, code: "name_unavailable", message };
    }
    const taken = tx
      .select({ name: users.name })
      .from(users)
      .where(eq(users.orgId, orgId))
      .all()
      .some((u) => u.name.toLowerCase() === name);
    if (taken) {
      return {
        ok: false,
        code: "name_unavailable",
        message: `someone here is already named ${name}`,
      };
    }
    const id = newId("user");
    tx.insert(users)
      .values({
        id,
        orgId,
        name,
        oidcSubject: subject,
        role,
        email: identity.email,
        groups: identity.groups,
        groupsSyncedAt: now,
        createdAt: now,
      })
      .run();
    return { ok: true, userId: id };
  });
}
