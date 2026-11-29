import { and, eq, isNull, type SQL } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb, HeelQuery } from "./db.ts";
import { newId } from "./ids.ts";
import { accounts, users } from "./schema/org.ts";
import { accountApprovers, accountShares, type PrincipalKind } from "./schema/sharing.ts";

/** Sharing an account and naming its approvers. account-access.ts says what they allow. */

export interface Principal {
  kind: PrincipalKind;
  /** A user name, or a group name exactly as the IdP sends it. */
  name: string;
}

export type SharingRefusal = "unknown_account" | "unknown_user" | "invalid";

/** What a sharing change returns: done, or refused with nothing written. */
export type SharingChanged = { ok: true } | Failure<SharingRefusal>;

/**
 * A refused sharing change, thrown inside its transaction so nothing is
 * written, and caught by `refusedOrDone` outside it.
 */
class SharingError extends Error {
  override readonly name = "SharingError";
  readonly code: SharingRefusal;

  constructor(code: SharingRefusal, message: string) {
    super(message);
    this.code = code;
  }
}

/** Runs a sharing change's transaction; a SharingError it threw is a refusal. */
function refusedOrDone(change: () => void): SharingChanged {
  try {
    change();
  } catch (error) {
    if (!(error instanceof SharingError)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
  return { ok: true };
}

function accountId(
  db: HeelQuery,
  orgId: string,
  alias: string,
): { ok: true; id: string } | Failure<"unknown_account"> {
  const row = db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.orgId, orgId), eq(accounts.alias, alias)))
    .get();
  if (row === undefined) {
    return { ok: false, code: "unknown_account", message: `no account named "${alias}"` };
  }
  return { ok: true, id: row.id };
}

/** The account's id, inside a change's transaction: throws a SharingError when there is none. */
function changedAccountId(tx: HeelQuery, orgId: string, alias: string): string {
  const account = accountId(tx, orgId, alias);
  if (!account.ok) throw new SharingError(account.code, account.message);
  return account.id;
}

/** A principal as stored: a user's id, or the group name. */
function stored(db: HeelQuery, orgId: string, principal: Principal): string {
  if (principal.kind === "group") {
    // Exactly as the IdP sends it: surrounding spaces would never match.
    if (
      principal.name.trim() !== principal.name ||
      principal.name === "" ||
      principal.name.length > 256
    ) {
      throw new SharingError(
        "invalid",
        "a group name is 1 to 256 characters, with no surrounding spaces",
      );
    }
    return principal.name;
  }
  const user = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, orgId), eq(users.name, principal.name)))
    .get();
  if (user === undefined)
    throw new SharingError("unknown_user", `no user named "${principal.name}"`);
  return user.id;
}

export function shareAccount(
  db: HeelDb,
  orgId: string,
  alias: string,
  principal: Principal,
  now: Date,
): SharingChanged {
  return refusedOrDone(() =>
    db.transaction((tx) => {
      const id = changedAccountId(tx, orgId, alias);
      tx.insert(accountShares)
        .values({
          id: newId("share"),
          orgId,
          accountId: id,
          kind: principal.kind,
          principal: stored(tx, orgId, principal),
          createdAt: now,
        })
        .onConflictDoNothing()
        .run();
    }),
  );
}

export function unshareAccount(
  db: HeelDb,
  orgId: string,
  alias: string,
  principal: Principal,
): SharingChanged {
  return refusedOrDone(() =>
    db.transaction((tx) => {
      const id = changedAccountId(tx, orgId, alias);
      tx.delete(accountShares)
        .where(
          and(
            eq(accountShares.accountId, id),
            eq(accountShares.kind, principal.kind),
            eq(accountShares.principal, stored(tx, orgId, principal)),
          ),
        )
        .run();
    }),
  );
}

/** Approvers for every call (null), or for one repo. */
function approverScope(repo: string | null): SQL {
  if (repo === null) return isNull(accountApprovers.repo);
  return eq(accountApprovers.repo, repo);
}

/**
 * Replaces an account's approvers for one scope: every call (`repo` null),
 * or one GitHub repo. An empty list clears that scope, so with no general
 * approvers left the owner decides again.
 */
export function setApprovers(
  db: HeelDb,
  orgId: string,
  alias: string,
  repo: string | null,
  approvers: readonly Principal[],
  now: Date,
): SharingChanged {
  return refusedOrDone(() =>
    db.transaction((tx) => {
      const id = changedAccountId(tx, orgId, alias);
      if (repo !== null) {
        const provider = tx
          .select({ provider: accounts.provider })
          .from(accounts)
          .where(eq(accounts.id, id))
          .get()?.provider;
        if (provider !== "github" && provider !== "cli:gh") {
          throw new SharingError("invalid", "per-repo approvers are only for GitHub accounts");
        }
        if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(repo)) {
          throw new SharingError("invalid", `not a repo: ${repo}`);
        }
      }
      const scope = repo?.toLowerCase() ?? null;
      tx.delete(accountApprovers)
        .where(and(eq(accountApprovers.accountId, id), approverScope(scope)))
        .run();
      const seen = new Set<string>();
      for (const approver of approvers) {
        const principal = stored(tx, orgId, approver);
        // SQLite's unique index treats a null repo as distinct, so repeats are dropped here.
        if (seen.has(`${approver.kind} ${principal}`)) continue;
        seen.add(`${approver.kind} ${principal}`);
        tx.insert(accountApprovers)
          .values({
            id: newId("approver"),
            orgId,
            accountId: id,
            kind: approver.kind,
            principal,
            repo: scope,
            createdAt: now,
          })
          .run();
      }
    }),
  );
}

/** Who an account is shared with and who decides its calls, by name. */
export type AccountSharing = ReturnType<typeof sharingById>;

/** An account's shares and approvers, by its alias, for `heel account list`. */
export function sharingOf(
  db: HeelQuery,
  orgId: string,
  alias: string,
): { ok: true; sharing: AccountSharing } | Failure<"unknown_account"> {
  const account = accountId(db, orgId, alias);
  if (!account.ok) return account;
  return { ok: true, sharing: sharingById(db, orgId, account.id) };
}

/** An account's shares and approvers, by its id. */
export function sharingById(db: HeelQuery, orgId: string, id: string) {
  const names = new Map(
    db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(eq(users.orgId, orgId))
      .all()
      .map((u) => [u.id, u.name]),
  );
  const named = (kind: PrincipalKind, principal: string) => {
    if (kind === "user") return { user: names.get(principal) ?? principal };
    return { group: principal };
  };
  return {
    sharedWith: db
      .select({ kind: accountShares.kind, principal: accountShares.principal })
      .from(accountShares)
      .where(eq(accountShares.accountId, id))
      .all()
      .map((s) => named(s.kind, s.principal)),
    approvers: db
      .select({
        kind: accountApprovers.kind,
        principal: accountApprovers.principal,
        repo: accountApprovers.repo,
      })
      .from(accountApprovers)
      .where(eq(accountApprovers.accountId, id))
      .all()
      .map((a) => ({
        ...named(a.kind, a.principal),
        ...(a.repo !== null && { repo: a.repo }),
      })),
  };
}
