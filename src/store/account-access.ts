import { and, eq, isNull } from "drizzle-orm";
import type { HeelDb, HeelQuery, HeelTx } from "./db.ts";
import { type AccountRecord, accountsOwnedBy, findAccount } from "./directory.ts";
import { accounts, users } from "./schema/org.ts";
import { accountApprovers, accountShares, type PrincipalKind } from "./schema/sharing.ts";

/**
 * Who may use an account, and who decides its asks.
 *
 * - An account's owner may use it, and so may every user or IdP group it is
 *   shared with. An agent may call an account only if the agent's owner may.
 * - An account's asks go to its approvers, or to its owner when it names
 *   none. A GitHub account can name approvers for one repo; a call on that
 *   repo goes to them instead. Disabled users never decide.
 * - Groups mean their members as of each member's last sign-in, and only
 *   for a session's maximum (12 hours) after it: agents act without anyone
 *   signing in, so someone removed from a group in the IdP loses what it
 *   gave them within a day, not whenever they next sign in.
 * - A disabled owner's account can't be used by anyone.
 * - An org ask goes to admins. Being an admin doesn't make anyone an
 *   approver of an account.
 */

/** How long groups read at a sign-in keep counting: a session's maximum, 12 h. */
export const GROUPS_FRESH_MS = 12 * 60 * 60_000;

/** A user's groups, if read from the IdP recently enough to count. */
function freshGroups(user: { groups: string[]; groupsSyncedAt: Date | null }, now: Date): string[] {
  if (user.groupsSyncedAt === null) return [];
  if (now.getTime() - user.groupsSyncedAt.getTime() <= GROUPS_FRESH_MS) return user.groups;
  return [];
}

function liveUser(db: HeelQuery, orgId: string, userId: string) {
  return db
    .select({ id: users.id, groups: users.groups, groupsSyncedAt: users.groupsSyncedAt })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.id, userId), isNull(users.disabledAt)))
    .get();
}

/** Whether a user may use an account: they own it, or it is shared with them or one of their groups. */
export function mayUseAccount(
  db: HeelQuery,
  account: Pick<AccountRecord, "id" | "orgId" | "ownerId">,
  userId: string,
  now: Date = new Date(),
): boolean {
  // Nobody uses a disabled owner's account, and a disabled user uses nothing.
  if (liveUser(db, account.orgId, account.ownerId) === undefined) return false;
  if (account.ownerId === userId) return true;
  const user = liveUser(db, account.orgId, userId);
  if (user === undefined) return false;
  const groups = freshGroups(user, now);
  const shares = db
    .select({ kind: accountShares.kind, principal: accountShares.principal })
    .from(accountShares)
    .where(and(eq(accountShares.orgId, account.orgId), eq(accountShares.accountId, account.id)))
    .all();
  return shares.some(
    (s) =>
      (s.kind === "user" && s.principal === user.id) ||
      (s.kind === "group" && groups.includes(s.principal)),
  );
}

/** Every account a user may use, by alias: their own and those shared with them. */
export function accountsUsableBy(
  db: HeelDb | HeelTx,
  orgId: string,
  userId: string,
): AccountRecord[] {
  const own = accountsOwnedBy(db, orgId, userId);
  const sharedIds = new Set(
    db
      .select({ accountId: accountShares.accountId })
      .from(accountShares)
      .where(eq(accountShares.orgId, orgId))
      .all()
      .map((s) => s.accountId),
  );
  const shared = db
    .select({
      alias: accounts.alias,
      id: accounts.id,
      orgId: accounts.orgId,
      ownerId: accounts.ownerId,
    })
    .from(accounts)
    .where(eq(accounts.orgId, orgId))
    .all()
    .filter((a) => sharedIds.has(a.id) && a.ownerId !== userId && mayUseAccount(db, a, userId))
    .map((a) => findAccount(db, orgId, a.alias))
    .filter((a): a is AccountRecord => a !== null);
  return [...own, ...shared].sort((a, b) => a.alias.localeCompare(b.alias));
}

/** The live users a set of principals names. */
function expand(
  db: HeelQuery,
  orgId: string,
  principals: readonly { kind: PrincipalKind; principal: string }[],
): string[] {
  const now = new Date();
  const live = db
    .select({ id: users.id, groups: users.groups, groupsSyncedAt: users.groupsSyncedAt })
    .from(users)
    .where(and(eq(users.orgId, orgId), isNull(users.disabledAt)))
    .all()
    .map((u) => ({ id: u.id, groups: freshGroups(u, now) }));
  const ids = new Set<string>();
  for (const p of principals) {
    for (const user of live) {
      if (
        (p.kind === "user" && p.principal === user.id) ||
        (p.kind === "group" && user.groups.includes(p.principal))
      ) {
        ids.add(user.id);
      }
    }
  }
  return [...ids];
}

/**
 * Who decides an account ask: the approvers named for the call's repo, else
 * the account's general approvers, else its owner.
 */
export function accountApproverIds(
  db: HeelQuery,
  orgId: string,
  alias: string,
  repo: string | undefined,
): string[] {
  const account = db
    .select({ id: accounts.id, ownerId: accounts.ownerId })
    .from(accounts)
    .where(and(eq(accounts.orgId, orgId), eq(accounts.alias, alias)))
    .get();
  if (account === undefined) return [];
  const named = db
    .select({
      kind: accountApprovers.kind,
      principal: accountApprovers.principal,
      repo: accountApprovers.repo,
    })
    .from(accountApprovers)
    .where(eq(accountApprovers.accountId, account.id))
    .all();
  if (repo !== undefined) {
    const forRepo = named.filter((a) => a.repo === repo.toLowerCase());
    if (forRepo.length > 0) return expand(db, orgId, forRepo);
  }
  const general = named.filter((a) => a.repo === null);
  if (general.length > 0) return expand(db, orgId, general);
  return expand(db, orgId, [{ kind: "user", principal: account.ownerId }]);
}
