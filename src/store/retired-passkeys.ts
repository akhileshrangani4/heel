import { and, asc, count, eq, isNotNull, ne, type SQL } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { madeFor } from "./passkeys.ts";
import { passkeys } from "./schema/org.ts";

/**
 * Passkeys retired by an address move. A passkey signs only for the relying
 * party (public_url's host) it was made for, so after heel moves, the ones
 * made for the old host can never be used again. They stay listed, marked as
 * from an old address, until their person removes them.
 */

/** Made for another relying party than `rpId`. */
function retiredAt(rpId: string) {
  return and(isNotNull(passkeys.rpId), ne(passkeys.rpId, rpId));
}

/** How many passkeys in the org work at `rpId`, and how many are retired. */
export function passkeyCounts(
  db: HeelDb,
  orgId: string,
  rpId: string,
): { usable: number; retired: number } {
  const n = (where: SQL | undefined) =>
    db
      .select({ n: count() })
      .from(passkeys)
      .where(and(eq(passkeys.orgId, orgId), where))
      .get()?.n ?? 0;
  return { usable: n(madeFor(rpId)), retired: n(retiredAt(rpId)) };
}

/** One of a person's passkeys made for an old address. */
export interface RetiredPasskey {
  id: string;
  /** The host it was made for. */
  rpId: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** A person's retired passkeys, oldest first. */
export function retiredPasskeysOf(
  db: HeelDb,
  orgId: string,
  userId: string,
  rpId: string,
): RetiredPasskey[] {
  return db
    .select({
      id: passkeys.id,
      rpId: passkeys.rpId,
      createdAt: passkeys.createdAt,
      lastUsedAt: passkeys.lastUsedAt,
    })
    .from(passkeys)
    .where(and(eq(passkeys.orgId, orgId), eq(passkeys.userId, userId), retiredAt(rpId)))
    .orderBy(asc(passkeys.createdAt))
    .all()
    .flatMap((p) => {
      if (p.rpId === null) return [];
      return [{ ...p, rpId: p.rpId }];
    });
}

/**
 * Removes one of a person's retired passkeys. A passkey that still works at
 * `rpId`, or someone else's, is left alone (false).
 */
export function removeRetiredPasskey(
  db: HeelDb,
  input: { orgId: string; userId: string; id: string; rpId: string },
): boolean {
  return (
    db
      .delete(passkeys)
      .where(
        and(
          eq(passkeys.orgId, input.orgId),
          eq(passkeys.userId, input.userId),
          eq(passkeys.id, input.id),
          retiredAt(input.rpId),
        ),
      )
      .run().changes === 1
  );
}
