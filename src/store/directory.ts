import { and, eq } from "drizzle-orm";
import type { HeelDb, HeelTx } from "./db.ts";
import { type AccountStatus, accounts, users } from "./schema/org.ts";

export type { AccountStatus };

/** The account a call names, as the pipeline needs it. */
export interface AccountRecord {
  id: string;
  orgId: string;
  ownerId: string;
  /** The account owner's user name: their rules file's `hide` entries apply to it. */
  ownerName: string;
  alias: string;
  provider: string;
  status: AccountStatus;
  settings: Record<string, unknown>;
}

const ACCOUNT_RECORD = {
  id: accounts.id,
  orgId: accounts.orgId,
  ownerId: accounts.ownerId,
  ownerName: users.name,
  alias: accounts.alias,
  provider: accounts.provider,
  status: accounts.status,
  settings: accounts.settings,
};

/**
 * The accounts a user owns, by alias: what they manage. What their agents
 * may use also includes accounts shared with them (`accountsUsableBy`).
 */
export function accountsOwnedBy(
  db: HeelDb | HeelTx,
  orgId: string,
  ownerId: string,
): AccountRecord[] {
  return db
    .select(ACCOUNT_RECORD)
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.ownerId))
    .where(and(eq(accounts.orgId, orgId), eq(accounts.ownerId, ownerId)))
    .orderBy(accounts.alias)
    .all();
}

/** The account named `alias` in `orgId`, with its owner's name; null when there is none. */
export function findAccount(
  db: HeelDb | HeelTx,
  orgId: string,
  alias: string,
): AccountRecord | null {
  const row = db
    .select({
      id: accounts.id,
      orgId: accounts.orgId,
      ownerId: accounts.ownerId,
      ownerName: users.name,
      alias: accounts.alias,
      provider: accounts.provider,
      status: accounts.status,
      settings: accounts.settings,
    })
    .from(accounts)
    .innerJoin(users, eq(users.id, accounts.ownerId))
    .where(and(eq(accounts.orgId, orgId), eq(accounts.alias, alias)))
    .get();
  return row ?? null;
}

/** A user's name (their rules file is `rules/<name>.yaml`); null when the id is unknown. */
export function userName(db: HeelDb | HeelTx, orgId: string, userId: string): string | null {
  const row = db
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.id, userId)))
    .get();
  return row?.name ?? null;
}

/** Whether an org already has an account named `alias`. */
export function aliasTaken(db: HeelDb, orgId: string, alias: string): boolean {
  return (
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), eq(accounts.alias, alias)))
      .get() !== undefined
  );
}

/** The account named `alias` that `ownerId` owns in an org; null when they own none by that name. */
export function ownedAccount(
  db: HeelDb,
  orgId: string,
  ownerId: string,
  alias: string,
): { id: string; provider: string } | null {
  return (
    db
      .select({ id: accounts.id, provider: accounts.provider })
      .from(accounts)
      .where(
        and(eq(accounts.orgId, orgId), eq(accounts.alias, alias), eq(accounts.ownerId, ownerId)),
      )
      .get() ?? null
  );
}

/** The account with this id that `ownerId` owns in an org; null when it isn't theirs. */
export function ownedAccountById(
  db: HeelDb,
  orgId: string,
  ownerId: string,
  id: string,
): { id: string; alias: string; provider: string } | null {
  return (
    db
      .select({ id: accounts.id, alias: accounts.alias, provider: accounts.provider })
      .from(accounts)
      .where(and(eq(accounts.orgId, orgId), eq(accounts.id, id), eq(accounts.ownerId, ownerId)))
      .get() ?? null
  );
}

/** An account's status by id alone; null when there is no such account. */
export function accountStatusById(db: HeelDb, accountId: string): AccountStatus | null {
  return (
    db.select({ status: accounts.status }).from(accounts).where(eq(accounts.id, accountId)).get()
      ?.status ?? null
  );
}
