import { count, eq } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { newId } from "./ids.ts";
import { accounts, credentials, vaultKeys } from "./schema/org.ts";

/**
 * Credential rows and the vault's key check, only ever in sealed form: the
 * vault seals before a write and opens after a read, so nothing here holds a
 * plaintext credential or the master key.
 */

export type CredentialRow = typeof credentials.$inferSelect;

/** The columns the vault seals for one credential row. */
export interface SealedCredential {
  keyVersion: number;
  wrappedKey: Buffer;
  ciphertext: Buffer;
  expiresAt: Date | null;
  updatedAt: Date;
}

/**
 * An account's sealed credential, or null when it has none.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function sealedCredential(db: HeelDb, accountId: string): CredentialRow | null {
  return db.select().from(credentials).where(eq(credentials.accountId, accountId)).get() ?? null;
}

/**
 * Whether an account has a stored credential.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function hasCredential(db: HeelDb, accountId: string): boolean {
  return (
    db
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.accountId, accountId))
      .get() !== undefined
  );
}

/**
 * Stores (or replaces) an account's credential in one transaction. `seal` gets
 * the row's id, the stored one or a new one, since the seals bind it, and
 * returns the sealed columns. With `activate` the account is marked active too.
 * False, with nothing written, when the account doesn't exist.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function storeSealedCredential(
  db: HeelDb,
  accountId: string,
  seal: (credentialId: string) => SealedCredential,
  options: { activate: boolean },
): boolean {
  return db.transaction((tx) => {
    const account = tx
      .select({ orgId: accounts.orgId })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .get();
    if (!account) return false;
    const existing = tx
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.accountId, accountId))
      .get();
    const id = existing?.id ?? newId("credential");
    const values = seal(id);
    if (existing) {
      tx.update(credentials).set(values).where(eq(credentials.id, id)).run();
    } else {
      tx.insert(credentials)
        .values({ id, orgId: account.orgId, accountId, createdAt: values.updatedAt, ...values })
        .run();
    }
    if (options.activate) {
      tx.update(accounts).set({ status: "active" }).where(eq(accounts.id, accountId)).run();
    }
    return true;
  });
}

export type VaultKeyCheck =
  /** The check stored for this key version, for the vault to open. */
  | { kind: "stored"; check: Buffer }
  /** There was none and no credentials, so the new check was recorded. */
  | { kind: "recorded" }
  /** Credentials exist but no check does; nothing was recorded. */
  | { kind: "missing" };

/**
 * The vault's key check for `version`, in one transaction: the stored one, or,
 * on a database with no credentials yet, `newCheck()` recorded as it.
 * Counts every org's credentials: one key seals them all.
 */
export function vaultKeyCheck(
  db: HeelDb,
  version: number,
  newCheck: () => Buffer,
  now: () => Date,
): VaultKeyCheck {
  return db.transaction((tx): VaultKeyCheck => {
    const row = tx
      .select({ check: vaultKeys.check })
      .from(vaultKeys)
      .where(eq(vaultKeys.version, version))
      .get();
    if (row) return { kind: "stored", check: row.check };
    const stored = tx.select({ n: count() }).from(credentials).get()?.n ?? 0;
    if (stored > 0) return { kind: "missing" };
    tx.insert(vaultKeys).values({ version, check: newCheck(), createdAt: now() }).run();
    return { kind: "recorded" };
  });
}
