import { and, eq } from "drizzle-orm";
import type { HeelDb, HeelTx } from "./db.ts";
import { type AccountStatus, accounts, agents, users } from "./schema/org.ts";

export type { UserRole } from "./schema/org.ts";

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

/** The id of the user named `name`; null when there is none. */
export function findUserId(db: HeelDb, orgId: string, name: string): string | null {
  const row = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.name, name)))
    .get();
  return row?.id ?? null;
}

/** The IdP identity of the user named `name`; null when there is no such user or they have none. */
export function oidcSubjectOf(db: HeelDb, orgId: string, name: string): string | null {
  return (
    db
      .select({ subject: users.oidcSubject })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.name, name)))
      .get()?.subject ?? null
  );
}

/** Every user's id and name. */
export function listUserNames(db: HeelDb, orgId: string): { id: string; name: string }[] {
  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(eq(users.orgId, orgId))
    .all();
}

/** The id of the agent named `name`, revoked or not; null when there is none. */
export function findAgentId(db: HeelDb, orgId: string, name: string): string | null {
  const agent = db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
    .get();
  return agent?.id ?? null;
}

/** An agent's name; null when the id is unknown. */
export function agentNameOf(db: HeelDb, agentId: string): string | null {
  const agent = db.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId)).get();
  return agent?.name ?? null;
}
