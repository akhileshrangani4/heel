import { eq } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { clientSecrets } from "./schema/org.ts";

/**
 * The sealed secret of an account's own OAuth client (I-02). The vault seals
 * and opens it; this file only stores the bytes.
 */

/** Stores (or replaces) an account's sealed client secret. */
export function storeClientSecret(db: HeelDb, accountId: string, sealed: Buffer, now: Date): void {
  db.insert(clientSecrets)
    .values({ accountId, sealed, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: clientSecrets.accountId, set: { sealed, updatedAt: now } })
    .run();
}

/** An account's sealed client secret, or null when its client has none. */
export function sealedClientSecret(db: HeelDb, accountId: string): Buffer | null {
  const row = db
    .select({ sealed: clientSecrets.sealed })
    .from(clientSecrets)
    .where(eq(clientSecrets.accountId, accountId))
    .get();
  return row?.sealed ?? null;
}

/** Forgets an account's client secret, if it had one. */
export function deleteClientSecret(db: HeelDb, accountId: string): void {
  db.delete(clientSecrets).where(eq(clientSecrets.accountId, accountId)).run();
}
