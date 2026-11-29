import { and, eq } from "drizzle-orm";
import type { HeelDb, HeelTx } from "./db.ts";
import { type AccountStatus, accounts, agents, users } from "./schema/org.ts";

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

/** A person's name by id alone; null when the id is unknown. */
export function userNameById(db: HeelDb, id: string): string | null {
  return db.select({ name: users.name }).from(users).where(eq(users.id, id)).get()?.name ?? null;
}

/** An agent's name by id alone; null when the id is unknown. */
export function agentNameById(db: HeelDb, id: string): string | null {
  return db.select({ name: agents.name }).from(agents).where(eq(agents.id, id)).get()?.name ?? null;
}

/** The person named `name` in `orgId`, with when they were disabled; null when there is none. */
export function findUserByName(
  db: HeelDb,
  orgId: string,
  name: string,
): { id: string; disabledAt: Date | null } | null {
  const row = db
    .select({ id: users.id, disabledAt: users.disabledAt })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.name, name)))
    .get();
  return row ?? null;
}

/** The id of the agent named `name` in `orgId`; null when there is none. */
export function agentIdByName(db: HeelDb, orgId: string, name: string): string | null {
  const row = db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
    .get();
  return row?.id ?? null;
}

/** Who owns an agent, by the agent's id alone; null when the id is unknown. */
export function agentOwnerId(db: HeelDb, agentId: string): string | null {
  return (
    db.select({ ownerId: agents.ownerId }).from(agents).where(eq(agents.id, agentId)).get()
      ?.ownerId ?? null
  );
}

/** Every agent in the org, by name, with its owner. */
export function agentsWithOwners(db: HeelDb, orgId: string): { name: string; ownerId: string }[] {
  return db
    .select({ name: agents.name, ownerId: agents.ownerId })
    .from(agents)
    .where(eq(agents.orgId, orgId))
    .all();
}

/** Every account in the org, by alias, with its owner. */
export function accountsWithOwners(
  db: HeelDb,
  orgId: string,
): { alias: string; ownerId: string }[] {
  return db
    .select({ alias: accounts.alias, ownerId: accounts.ownerId })
    .from(accounts)
    .where(eq(accounts.orgId, orgId))
    .all();
}
