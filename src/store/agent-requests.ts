import { and, count, desc, eq, gt, inArray, lt } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import { agents, users } from "./schema/org.ts";
import { agentRequests, type ConnectionRequestDetails, ruleProposals } from "./schema/proposals.ts";

/**
 * What agents ask their owners to set up, and what the owners decided.
 * src/requests/connection.ts says what an agent may ask for. Rows are never
 * changed once decided, so they are the history too.
 */

export type { ConnectionRequestDetails };
export type RequestRow = typeof agentRequests.$inferSelect;

/** A connection request to store, already checked and cleaned. */
export interface NewConnectionRequest {
  id: string;
  orgId: string;
  ownerId: string;
  agentId: string;
  details: ConnectionRequestDetails;
  why: string | null;
  expiresAt: Date;
}

/** How many requests one agent may have waiting, and make in an hour. */
export interface RequestLimits {
  pending: number;
  perHour: number;
}

/** A stored request, or why the agent can't ask now. */
export type AddedRequest =
  | { ok: true; requestId: string; expiresAt: Date }
  | Failure<"too_many_requests" | "too_many_waiting">;

/**
 * Stores a waiting request. An earlier waiting request from the same agent
 * for the same alias is replaced. Refused when the agent has already asked
 * `perHour` times in the last hour, replaced ones included, or has `pending`
 * other requests waiting.
 */
export function addConnectionRequest(
  db: HeelDb,
  request: NewConnectionRequest,
  limits: RequestLimits,
  now: Date,
): AddedRequest {
  const { id, details, expiresAt } = request;
  return db.transaction((tx): AddedRequest => {
    const waiting = tx
      .select({ id: agentRequests.id, details: agentRequests.details })
      .from(agentRequests)
      .where(
        and(
          eq(agentRequests.orgId, request.orgId),
          eq(agentRequests.agentId, request.agentId),
          eq(agentRequests.status, "pending"),
        ),
      )
      .all();
    const lastHour =
      tx
        .select({ n: count() })
        .from(agentRequests)
        .where(
          and(
            eq(agentRequests.orgId, request.orgId),
            eq(agentRequests.agentId, request.agentId),
            gt(agentRequests.createdAt, new Date(now.getTime() - 60 * 60 * 1000)),
          ),
        )
        .get()?.n ?? 0;
    if (lastHour >= limits.perHour) {
      return {
        ok: false,
        code: "too_many_requests",
        message: `you've asked ${limits.perHour} times in the last hour; wait for your owner`,
      };
    }
    const replaced = waiting.filter((r) => r.details.alias === details.alias).map((r) => r.id);
    if (waiting.length - replaced.length >= limits.pending) {
      return {
        ok: false,
        code: "too_many_waiting",
        message: `you already have ${limits.pending} requests waiting for your owner; wait for them to decide`,
      };
    }
    for (const old of replaced) {
      tx.update(agentRequests)
        .set({ status: "superseded", decidedAt: now })
        .where(and(eq(agentRequests.orgId, request.orgId), eq(agentRequests.id, old)))
        .run();
    }
    tx.insert(agentRequests)
      .values({
        id,
        orgId: request.orgId,
        ownerId: request.ownerId,
        agentId: request.agentId,
        kind: "connection",
        details,
        why: request.why,
        status: "pending",
        createdAt: now,
        expiresAt,
      })
      .run();
    return { ok: true, requestId: id, expiresAt };
  });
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
    .all();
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
    .all();
}

export function findRequest(db: HeelDb, orgId: string, id: string): RequestRow | null {
  return (
    db
      .select()
      .from(agentRequests)
      .where(and(eq(agentRequests.orgId, orgId), eq(agentRequests.id, id)))
      .get() ?? null
  );
}

/** Rejecting only keeps things as they are, so it needs no passkey. */
export function rejectRequest(db: HeelDb, row: RequestRow, by: string, now: Date): boolean {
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

type ApprovedRequest = { ok: true; accountId: string } | Failure<"not_waiting">;

/**
 * Approves a waiting request and makes its account, all or nothing: one
 * transaction claims the request (only if it still waits and hasn't
 * expired, so one rejected, replaced or expired a moment ago can't be
 * approved), makes the account and records it. If making it fails or is
 * refused, nothing changed and the request still waits; a refusal is
 * returned as `connect` gave it.
 */
export function approveRequest<Refused extends Failure<string>>(
  db: HeelDb,
  row: RequestRow,
  by: string,
  now: Date,
  connect: () => { ok: true; accountId: string } | Refused,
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
      // `connect` writes through heel's db; better-sqlite3 nests its transaction as a savepoint.
      const connected = connect();
      if (!connected.ok) {
        refused = connected;
        // better-sqlite3 rolls back only on a throw, and the claim must not outlive a refusal.
        throw new Error("the connection was refused");
      }
      const { accountId } = connected;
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

/** The accounts this agent asked for that its owner connected after `since`, on its page or another way. */
export function connectedAccountIds(
  db: HeelDb,
  orgId: string,
  agentId: string,
  since: Date,
): string[] {
  const rows = db
    .select({ accountId: agentRequests.accountId })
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
  return rows.map((row) => row.accountId).filter((id): id is string => id !== null);
}
