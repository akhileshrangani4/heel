import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { hasErrnoCode } from "../util/errno.ts";
import type { Failure } from "../util/result.ts";
import type { HeelDb, HeelTx } from "./db.ts";
import { pushSubscriptions } from "./schema/notifications.ts";
import { enrollments, passkeys, type UserRole, users } from "./schema/org.ts";
import { sessions, webauthnChallenges } from "./schema/sign-in.ts";

/**
 * `heel user list` and `heel user remove`, from the host. The web app's
 * People page has neither: removing someone is an operator's job.
 */

export interface PersonPasskey {
  /** The address it signs for; null for one made before heel recorded it. */
  rpId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PersonDetail {
  name: string;
  role: UserRole;
  createdAt: string;
  disabled: boolean;
  passkeys: PersonPasskey[];
  /** The newest passkey use; null when none was ever used. */
  lastUsedAt: string | null;
}

function iso(date: Date | null): string | null {
  if (date === null) return null;
  return date.toISOString();
}

/** The latest of some times, as ISO; null when there are none. */
function newest(times: readonly (Date | null)[]): string | null {
  const known = times.filter((t): t is Date => t !== null).map((t) => t.getTime());
  if (known.length === 0) return null;
  return new Date(Math.max(...known)).toISOString();
}

/** Everyone on this heel, by name, with their passkeys. */
export function listPersonDetails(db: HeelDb, orgId: string): PersonDetail[] {
  const keys = db
    .select({
      userId: passkeys.userId,
      rpId: passkeys.rpId,
      createdAt: passkeys.createdAt,
      lastUsedAt: passkeys.lastUsedAt,
    })
    .from(passkeys)
    .where(eq(passkeys.orgId, orgId))
    .orderBy(asc(passkeys.createdAt))
    .all();
  return db
    .select()
    .from(users)
    .where(eq(users.orgId, orgId))
    .all()
    .map((u) => {
      const own = keys.filter((k) => k.userId === u.id);
      return {
        name: u.name,
        role: u.role,
        createdAt: u.createdAt.toISOString(),
        disabled: u.disabledAt !== null,
        passkeys: own.map((k) => ({
          rpId: k.rpId,
          createdAt: k.createdAt.toISOString(),
          lastUsedAt: iso(k.lastUsedAt),
        })),
        lastUsedAt: newest(own.map((k) => k.lastUsedAt)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface RemovedPerson {
  ok: true;
  name: string;
  /**
   * `deleted`: nothing else named them, so they're gone and the name is free.
   * `disabled`: their agents, accounts or history still name them, so they're
   * kept, disabled, and can't sign in or approve; their agents' calls stop.
   */
  outcome: "deleted" | "disabled";
  passkeys: number;
  sessions: number;
}

/**
 * Removes a person: their passkeys, sessions, enrollment links and devices,
 * then the person, or (when anything else names them, or a sign-in provider
 * would bring them back) disables them instead. Refuses the last admin, so
 * someone can always approve and manage this heel.
 */
export function removePerson(
  db: HeelDb,
  orgId: string,
  name: string,
  now: Date,
): RemovedPerson | Failure<"not_found" | "last_admin"> {
  return db.transaction((tx): RemovedPerson | Failure<"not_found" | "last_admin"> => {
    const person = tx
      .select()
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.name, name)))
      .get();
    if (person === undefined) {
      return { ok: false, code: "not_found", message: `no user named "${name}"` };
    }
    if (
      person.role === "admin" &&
      person.disabledAt === null &&
      !otherAdmin(tx, orgId, person.id)
    ) {
      return {
        ok: false,
        code: "last_admin",
        message: `"${name}" is the only admin, and heel always keeps one`,
      };
    }
    const keys = tx
      .delete(passkeys)
      .where(eq(passkeys.userId, person.id))
      .returning({ id: passkeys.id })
      .all().length;
    const live = tx
      .delete(sessions)
      .where(eq(sessions.userId, person.id))
      .returning({ endedAt: sessions.endedAt, expiresAt: sessions.expiresAt })
      .all()
      .filter((s) => s.endedAt === null && s.expiresAt > now).length;
    tx.delete(enrollments).where(eq(enrollments.userId, person.id)).run();
    tx.delete(webauthnChallenges).where(eq(webauthnChallenges.userId, person.id)).run();
    tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, person.id)).run();
    let outcome: RemovedPerson["outcome"] = "disabled";
    if (person.oidcSubject === null && deleteUnnamed(tx, person.id)) outcome = "deleted";
    if (outcome === "disabled" && person.disabledAt === null) {
      tx.update(users).set({ disabledAt: now }).where(eq(users.id, person.id)).run();
    }
    return { ok: true, name, outcome, passkeys: keys, sessions: live };
  });
}

function otherAdmin(tx: HeelTx, orgId: string, id: string): boolean {
  const other = tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, orgId),
        eq(users.role, "admin"),
        isNull(users.disabledAt),
        ne(users.id, id),
      ),
    )
    .get();
  return other !== undefined;
}

/**
 * Deletes the person's row when nothing else names them. Foreign keys are on
 * (db.ts), so SQLite refuses the delete, and only that statement, when an
 * agent, account, approval or anything else still points at them.
 */
function deleteUnnamed(tx: HeelTx, id: string): boolean {
  try {
    tx.delete(users).where(eq(users.id, id)).run();
    return true;
  } catch (error) {
    if (hasErrnoCode(error, "SQLITE_CONSTRAINT_FOREIGNKEY")) return false;
    throw error;
  }
}
