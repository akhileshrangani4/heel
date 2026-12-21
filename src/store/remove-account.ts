import { and, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { parse } from "yaml";
import type { HeelDb, HeelTx } from "./db.ts";
import { approvals, grants, standingApprovals } from "./schema/approvals.ts";
import { hiddenMessages } from "./schema/hidden.ts";
import { accountIcons } from "./schema/icons.ts";
import { accounts, clientSecrets, credentials } from "./schema/org.ts";
import { agentRequests } from "./schema/proposals.ts";
import { accountApprovers, accountShares } from "./schema/sharing.ts";

/** What deleting an account ended besides the account itself. */
export interface DeletedAccount {
  /** Pending approvals on the account, now expired: nothing will run them. */
  expiredApprovals: number;
  /** Standing approvals and grants that named this account, now revoked. */
  revokedStanding: number;
  revokedGrants: number;
}

/** Whether a grant's match is limited to this account alias (`account: x` or `account: [x, …]`). */
function grantNamesAccount(match: string, alias: string): boolean {
  let parsed: unknown;
  try {
    parsed = parse(match);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object") return false;
  const account = (parsed as Record<string, unknown>)["account"];
  if (account === alias) return true;
  return Array.isArray(account) && account.includes(alias);
}

/** Revokes the live exact-call standing approvals that point at these approvals. */
function revokeExactCalls(
  tx: HeelTx,
  live: SQL | undefined,
  approvalIds: string[],
  now: Date,
): { id: string }[] {
  if (approvalIds.length === 0) return [];
  return tx
    .update(standingApprovals)
    .set({ revokedAt: now })
    .where(
      and(
        live,
        eq(standingApprovals.scope, "exact_call"),
        inArray(standingApprovals.approvalId, approvalIds),
      ),
    )
    .returning({ id: standingApprovals.id })
    .all();
}

/**
 * Deletes an account, its stored credential, client secret and logo, and who it is shared with and
 * decided by, in one transaction. Pending approvals on its alias expire, and
 * standing approvals and grants that name the alias are revoked.
 */
export function deleteAccount(
  db: HeelDb,
  orgId: string,
  account: { id: string; alias: string },
  now: Date,
): DeletedAccount {
  const { alias } = account;
  return db.transaction((tx) => {
    const expired = tx
      .update(approvals)
      .set({ status: "expired" })
      .where(
        and(
          eq(approvals.orgId, orgId),
          eq(approvals.account, alias),
          eq(approvals.status, "pending"),
        ),
      )
      .returning({ id: approvals.id })
      .all();

    // Standing approvals carry the account, or point at an approval on it.
    const onAccount = tx
      .select({ id: approvals.id })
      .from(approvals)
      .where(and(eq(approvals.orgId, orgId), eq(approvals.account, alias)))
      .all()
      .map((a) => a.id);
    const live = and(eq(standingApprovals.orgId, orgId), isNull(standingApprovals.revokedAt));
    const standing = tx
      .update(standingApprovals)
      .set({ revokedAt: now })
      .where(and(live, eq(standingApprovals.account, alias)))
      .returning({ id: standingApprovals.id })
      .all();
    const exact = revokeExactCalls(tx, live, onAccount, now);

    const grantIds = tx
      .select({ id: grants.id, match: grants.match })
      .from(grants)
      .where(and(eq(grants.orgId, orgId), isNull(grants.revokedAt)))
      .all()
      .filter((g) => grantNamesAccount(g.match, alias))
      .map((g) => g.id);
    if (grantIds.length > 0) {
      tx.update(grants).set({ revokedAt: now }).where(inArray(grants.id, grantIds)).run();
    }

    tx.delete(credentials).where(eq(credentials.accountId, account.id)).run();
    tx.delete(clientSecrets).where(eq(clientSecrets.accountId, account.id)).run();
    tx.delete(accountIcons).where(eq(accountIcons.accountId, account.id)).run();
    tx.delete(hiddenMessages).where(eq(hiddenMessages.accountId, account.id)).run();
    tx.delete(accountShares).where(eq(accountShares.accountId, account.id)).run();
    tx.delete(accountApprovers).where(eq(accountApprovers.accountId, account.id)).run();
    // A request that made this account keeps its history; it just no longer points at it.
    tx.update(agentRequests)
      .set({ accountId: null })
      .where(eq(agentRequests.accountId, account.id))
      .run();
    tx.delete(accounts).where(eq(accounts.id, account.id)).run();
    return {
      expiredApprovals: expired.length,
      revokedStanding: standing.length + exact.length,
      revokedGrants: grantIds.length,
    };
  });
}
