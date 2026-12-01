import { and, desc, eq, gt, inArray, lt } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import { agents, users } from "./schema/org.ts";
import {
  agentRequests,
  type ConnectionRequestDetails,
  type RenameRequestDetails,
  ruleProposals,
} from "./schema/proposals.ts";

/**
 * What agents ask their owners to set up, and what the owners decided.
 * src/requests/connection.ts and src/requests/rename.ts say what an agent
 * may ask for; agent-requests-add.ts stores it. Rows are never
 * changed once decided, so they are the history too.
 */

export type { ConnectionRequestDetails, RenameRequestDetails };

type StoredRow = typeof agentRequests.$inferSelect;
type RowBase = Omit<StoredRow, "kind" | "details">;
export type ConnectionRequestRow = RowBase & {
  kind: "connection";
  details: ConnectionRequestDetails;
};
export type RenameRequestRow = RowBase & { kind: "rename"; details: RenameRequestDetails };
/** A stored request; its `kind` says what `details` holds. */
export type RequestRow = ConnectionRequestRow | RenameRequestRow;

/** The column holds what the kind says: requests are only stored through `addRequest`. */
function typed(row: StoredRow): RequestRow {
  return row as RequestRow;
}

/** Marks waiting requests past their time as expired, in every org. */
export function expireRequests(db: HeelDb, now: Date): void {
  db.update(agentRequests)
    .set({ status: "expired", decidedAt: now })
    .where(and(eq(agentRequests.status, "pending"), lt(agentRequests.expiresAt, now)))
    .run();
}

/** An owner's waiting requests, newest first. */
export function pendingRequests(
  db: HeelDb,
  orgId: string,
  ownerId: string,
  now: Date,
): RequestRow[] {
  expireRequests(db, now);
  return db
    .select()
    .from(agentRequests)
    .where(
      and(
        eq(agentRequests.orgId, orgId),
        eq(agentRequests.ownerId, ownerId),
        eq(agentRequests.status, "pending"),
      ),
    )
    .orderBy(desc(agentRequests.createdAt))
    .all()
    .map(typed);
}

/** Every waiting request in the org with its agent's and owner's names, newest first. */
export function orgPendingRequests(
  db: HeelDb,
  orgId: string,
  now: Date,
): { row: RequestRow; agentName: string; ownerName: string }[] {
  expireRequests(db, now);
  return db
    .select({ row: agentRequests, agentName: agents.name, ownerName: users.name })
    .from(agentRequests)
    .innerJoin(agents, eq(agents.id, agentRequests.agentId))
    .innerJoin(users, eq(users.id, agentRequests.ownerId))
    .where(and(eq(agentRequests.orgId, orgId), eq(agentRequests.status, "pending")))
    .orderBy(desc(agentRequests.createdAt))
    .all()
    .map(({ row, agentName, ownerName }) => ({ row: typed(row), agentName, ownerName }));
}

export function findRequest(db: HeelDb, orgId: string, id: string): RequestRow | null {
  const row = db
    .select()
    .from(agentRequests)
    .where(and(eq(agentRequests.orgId, orgId), eq(agentRequests.id, id)))
    .get();
  if (row === undefined) return null;
  return typed(row);
}

/** Rejecting only keeps things as they are, so it needs no passkey. */
export function rejectRequest(
  db: HeelDb,
  row: Pick<RequestRow, "id" | "orgId" | "status">,
  by: string,
  now: Date,
): boolean {
  if (row.status !== "pending") return false;
  return (
    db
      .update(agentRequests)
      .set({ status: "rejected", decidedBy: by, decidedAt: now })
      .where(
        and(
          eq(agentRequests.orgId, row.orgId),
          eq(agentRequests.id, row.id),
          eq(agentRequests.status, "pending"),
        ),
      )
      .run().changes === 1
  );
}

/** What approving made: a connection's account, or nothing for a rename. */
type Applied = { ok: true; accountId: string | null };
type ApprovedRequest = Applied | Failure<"not_waiting">;

/**
 * Approves a waiting request and does what it asks, all or nothing: one
 * transaction claims the request (only if it still waits and hasn't
 * expired, so one rejected, replaced or expired a moment ago can't be
 * approved), makes the account or renames the agent, and records it. If
 * that fails or is refused, nothing changed and the request still waits; a
 * refusal is returned as `apply` gave it.
 */
export function approveRequest<Refused extends Failure<string>>(
  db: HeelDb,
  row: Pick<RequestRow, "id" | "orgId">,
  by: string,
  now: Date,
  apply: () => Applied | Refused,
): ApprovedRequest | Refused {
  let refused: Refused | undefined;
  try {
    return db.transaction((tx): ApprovedRequest => {
      const claimed =
        tx
          .update(agentRequests)
          .set({ status: "approved", decidedBy: by, decidedAt: now })
          .where(
            and(
              eq(agentRequests.orgId, row.orgId),
              eq(agentRequests.id, row.id),
              eq(agentRequests.status, "pending"),
              gt(agentRequests.expiresAt, now),
            ),
          )
          .run().changes === 1;
      if (!claimed) {
        return { ok: false, code: "not_waiting", message: "That request isn't waiting for you." };
      }
      // `apply` writes through heel's db; better-sqlite3 nests its transaction as a savepoint.
      const applied = apply();
      if (!applied.ok) {
        refused = applied;
        // better-sqlite3 rolls back only on a throw, and the claim must not outlive a refusal.
        throw new Error("the request was refused");
      }
      const { accountId } = applied;
      if (accountId === null) return { ok: true, accountId };
      tx.update(agentRequests)
        .set({ accountId })
        .where(and(eq(agentRequests.orgId, row.orgId), eq(agentRequests.id, row.id)))
        .run();
      return { ok: true, accountId };
    });
  } catch (error) {
    if (refused === undefined) throw error;
    return refused;
  }
}

/** The agent's connection requests that still wait for its owner, oldest first. */
export function waitingConnectionRequests(
  db: HeelDb,
  orgId: string,
  agentId: string,
  now: Date,
): ConnectionRequestRow[] {
  return db
    .select()
    .from(agentRequests)
    .where(
      and(
        eq(agentRequests.orgId, orgId),
        eq(agentRequests.agentId, agentId),
        eq(agentRequests.kind, "connection"),
        eq(agentRequests.status, "pending"),
        gt(agentRequests.expiresAt, now),
      ),
    )
    .orderBy(agentRequests.createdAt)
    .all()
    .map(typed)
    .filter((row): row is ConnectionRequestRow => row.kind === "connection");
}

/**
 * The ids of the connection requests and rule proposals this agent made that
 * still wait for its owner. Read-only: rows past their time count as gone
 * without being marked expired.
 */
export function waitingAskIds(db: HeelDb, orgId: string, agentId: string, now: Date): string[] {
  const requests = db
    .select({ id: agentRequests.id })
    .from(agentRequests)
    .where(
      and(
        eq(agentRequests.orgId, orgId),
        eq(agentRequests.agentId, agentId),
        eq(agentRequests.status, "pending"),
        gt(agentRequests.expiresAt, now),
      ),
    )
    .all();
  const proposals = db
    .select({ id: ruleProposals.id })
    .from(ruleProposals)
    .where(
      and(
        eq(ruleProposals.orgId, orgId),
        eq(ruleProposals.agentId, agentId),
        eq(ruleProposals.origin, "agent"),
        eq(ruleProposals.status, "pending"),
        gt(ruleProposals.expiresAt, now),
      ),
    )
    .all();
  return [...requests, ...proposals].map((row) => row.id);
}

/**
 * The accounts this agent asked for that its owner connected after `since`,
 * on its page or another way, each with when.
 */
export function connectedAccounts(
  db: HeelDb,
  orgId: string,
  agentId: string,
  since: Date,
): { accountId: string; connectedAt: Date }[] {
  const rows = db
    .select({ accountId: agentRequests.accountId, decidedAt: agentRequests.decidedAt })
    .from(agentRequests)
    .where(
      and(
        eq(agentRequests.orgId, orgId),
        eq(agentRequests.agentId, agentId),
        inArray(agentRequests.status, ["approved", "connected"]),
        gt(agentRequests.decidedAt, since),
      ),
    )
    .all();
  return rows.flatMap((row) => {
    if (row.accountId === null || row.decidedAt === null) return [];
    return [{ accountId: row.accountId, connectedAt: row.decidedAt }];
  });
}
