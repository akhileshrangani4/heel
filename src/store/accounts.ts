import { and, eq } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { accountIcons } from "./schema/icons.ts";
import { type AccountStatus, accounts, clientSecrets, users } from "./schema/org.ts";

/** Connected accounts: registering one, and reading and changing its status and settings. */

export type { AccountStatus } from "./schema/org.ts";

export type AccountRow = typeof accounts.$inferSelect;

/**
 * Registers an account in one transaction with checking its alias is free.
 * False, with nothing written, when the org already has an account by that alias.
 */
export function addAccount(db: HeelDb, row: AccountRow): boolean {
  return db.transaction((tx) => {
    const existing = tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.orgId, row.orgId), eq(accounts.alias, row.alias)))
      .get();
    if (existing) return false;
    tx.insert(accounts).values(row).run();
    return true;
  });
}

/**
 * Deletes a just-registered account that nothing points at yet.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function unregisterAccount(db: HeelDb, accountId: string): void {
  db.delete(clientSecrets).where(eq(clientSecrets.accountId, accountId)).run();
  db.delete(accountIcons).where(eq(accountIcons.accountId, accountId)).run();
  db.delete(accounts).where(eq(accounts.id, accountId)).run();
}

/**
 * An account's provider and status, or null when there is no such account.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function accountState(
  db: HeelDb,
  accountId: string,
): { provider: string; status: AccountStatus } | null {
  return (
    db
      .select({ provider: accounts.provider, status: accounts.status })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .get() ?? null
  );
}

/**
 * Its sign-in couldn't be refreshed: calls on it stop until its owner
 * reconnects.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function markReconnectRequired(db: HeelDb, accountId: string): void {
  db.update(accounts).set({ status: "reconnect_required" }).where(eq(accounts.id, accountId)).run();
}

/**
 * An account's settings, or null when there is no such account.
 * Any org's: its callers hold an account id already resolved in its org.
 */
export function accountSettings(db: HeelDb, accountId: string): Record<string, unknown> | null {
  const row = db
    .select({ settings: accounts.settings })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  return row?.settings ?? null;
}

/** Any org's: its callers hold an account id already resolved in its org. */
export function setAccountSettings(
  db: HeelDb,
  accountId: string,
  settings: Record<string, unknown>,
): void {
  db.update(accounts).set({ settings }).where(eq(accounts.id, accountId)).run();
}

/** Every account in the org with its owner's name, by alias. */
export function accountsInOrg(
  db: HeelDb,
  orgId: string,
): {
  id: string;
  alias: string;
  provider: string;
  ownerId: string;
  owner: string;
  status: AccountStatus;
  settings: Record<string, unknown>;
}[] {
  return db
    .select({
      id: accounts.id,
      alias: accounts.alias,
      provider: accounts.provider,
      ownerId: accounts.ownerId,
      owner: users.name,
      status: accounts.status,
      settings: accounts.settings,
    })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.ownerId))
    .where(eq(accounts.orgId, orgId))
    .orderBy(accounts.alias)
    .all();
}
