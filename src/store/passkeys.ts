import { and, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import { enrollments, passkeys, users } from "./schema/org.ts";

/** A passkey's id and transports, as WebAuthn options name it. */
export interface PasskeyDescriptor {
  id: string;
  transports: string[];
}

/**
 * True once anyone in the org has a passkey that works at relying party
 * `rpId`; the sign-in page says how to enroll otherwise.
 */
export function anyPasskeyEnrolled(db: HeelDb, orgId: string, rpId: string): boolean {
  return (
    db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(and(eq(passkeys.orgId, orgId), madeFor(rpId)))
      .get() !== undefined
  );
}

/**
 * A person's passkeys that work at relying party `rpId`: the ones an
 * assertion may use, and the ones enrolling must not repeat. A passkey made
 * for an old address is retired and never offered.
 */
export function userPasskeys(
  db: HeelDb,
  orgId: string,
  userId: string,
  rpId: string,
): PasskeyDescriptor[] {
  return db
    .select({ id: passkeys.id, transports: passkeys.transports })
    .from(passkeys)
    .where(and(eq(passkeys.orgId, orgId), eq(passkeys.userId, userId), madeFor(rpId)))
    .all();
}

/**
 * True when the user has a passkey. With `rpId`, only one made for that
 * relying party (or made before heel recorded one) counts; with null, any.
 */
export function userHasPasskey(
  db: HeelDb,
  orgId: string,
  userId: string,
  rpId: string | null,
): boolean {
  return (
    db
      .select({ id: passkeys.id })
      .from(passkeys)
      .where(and(eq(passkeys.orgId, orgId), eq(passkeys.userId, userId), madeFor(rpId)))
      .get() !== undefined
  );
}

/**
 * A passkey works only at the relying party it was made for. One made before
 * heel recorded its relying party counts as working anywhere; with a null
 * `rpId`, every passkey counts.
 */
export function madeFor(rpId: string | null) {
  if (rpId === null) return undefined;
  return or(isNull(passkeys.rpId), eq(passkeys.rpId, rpId));
}

/** Made for another relying party than `rpId`: retired by an address move. */
export function retiredAt(rpId: string) {
  return and(isNotNull(passkeys.rpId), ne(passkeys.rpId, rpId));
}

/** Every passkey in the org that works at relying party `rpId`, for the sign-in options. */
export function orgPasskeys(db: HeelDb, orgId: string, rpId: string): PasskeyDescriptor[] {
  return db
    .select({ id: passkeys.id, transports: passkeys.transports })
    .from(passkeys)
    .where(and(eq(passkeys.orgId, orgId), madeFor(rpId)))
    .all();
}

/** What checking an assertion needs to know about the passkey that made it. */
export interface StoredPasskey {
  id: string;
  userId: string;
  publicKey: Buffer;
  counter: number;
  transports: string[];
  /** When the passkey's person was disabled; null while they can sign in. */
  disabledAt: Date | null;
}

/**
 * The passkey with credential id `id` in the org, with its person's disabled
 * time; null if none, or if it was made for another relying party than `rpId`
 * (retired by an address move: it never answers a challenge again).
 */
export function findPasskey(
  db: HeelDb,
  orgId: string,
  id: string,
  rpId: string,
): StoredPasskey | null {
  const row = db
    .select({
      id: passkeys.id,
      userId: passkeys.userId,
      publicKey: passkeys.publicKey,
      counter: passkeys.counter,
      transports: passkeys.transports,
      disabledAt: users.disabledAt,
    })
    .from(passkeys)
    .innerJoin(users, eq(users.id, passkeys.userId))
    .where(and(eq(passkeys.orgId, orgId), eq(passkeys.id, id), madeFor(rpId)))
    .get();
  return row ?? null;
}

/**
 * Records a verified assertion's new counter, as a compare-and-set on the
 * counter it was verified against: of two assertions verified against the
 * same stored counter (a cloned authenticator), only one is accepted. True
 * when this one was.
 */
export function recordPasskeyUse(
  db: HeelDb,
  input: { orgId: string; id: string; verifiedCounter: number; newCounter: number; now: Date },
): boolean {
  const updated = db
    .update(passkeys)
    .set({ counter: input.newCounter, lastUsedAt: input.now })
    .where(
      and(
        eq(passkeys.orgId, input.orgId),
        eq(passkeys.id, input.id),
        eq(passkeys.counter, input.verifiedCounter),
      ),
    )
    .run();
  return updated.changes === 1;
}

export interface EnrolledPasskey {
  enrollmentId: string;
  orgId: string;
  userId: string;
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  rpId: string;
  now: Date;
}

export type EnrollPasskeyResult = { ok: true } | Failure<"already_enrolled" | "enrollment_invalid">;

/**
 * Stores a verified new passkey and uses up the enrollment link it came
 * through, in one transaction: a link enrolls exactly one passkey.
 */
export function enrollPasskey(db: HeelDb, input: EnrolledPasskey): EnrollPasskeyResult {
  return db.transaction(
    (tx): EnrollPasskeyResult => {
      // Checked before the link is used up, so a duplicate leaves the link usable. In any
      // org: a passkey's id is the table's key, so another org's would clash too.
      const existing = tx
        .select({ id: passkeys.id })
        .from(passkeys)
        .where(eq(passkeys.id, input.id))
        .get();
      if (existing !== undefined) {
        return { ok: false, code: "already_enrolled", message: "the passkey is already enrolled" };
      }
      const used = tx
        .update(enrollments)
        .set({ usedAt: input.now })
        .where(
          and(
            eq(enrollments.orgId, input.orgId),
            eq(enrollments.id, input.enrollmentId),
            isNull(enrollments.usedAt),
          ),
        )
        .run();
      if (used.changes !== 1) {
        return {
          ok: false,
          code: "enrollment_invalid",
          message: "the enrollment link is unknown, used or expired",
        };
      }
      tx.insert(passkeys)
        .values({
          id: input.id,
          orgId: input.orgId,
          userId: input.userId,
          publicKey: Buffer.from(input.publicKey),
          counter: input.counter,
          transports: input.transports,
          rpId: input.rpId,
          createdAt: input.now,
        })
        .run();
      return { ok: true };
    },
    { behavior: "immediate" },
  );
}
