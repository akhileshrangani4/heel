import { and, eq, gt } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { agentRequests, ruleProposals } from "./schema/proposals.ts";

/** What agents ask their owners for, as an agent itself may read it back. */

/**
 * The ids of the connection requests and rule proposals this agent made that
 * still wait for its owner. Read-only: rows past their time count as gone
 * without being marked expired.
 */
export function waitingAskIds(db: HeelDb, agentId: string, now: Date): string[] {
  const requests = db
    .select({ id: agentRequests.id })
    .from(agentRequests)
    .where(
      and(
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
        eq(ruleProposals.agentId, agentId),
        eq(ruleProposals.origin, "agent"),
        eq(ruleProposals.status, "pending"),
        gt(ruleProposals.expiresAt, now),
      ),
    )
    .all();
  return [...requests, ...proposals].map((row) => row.id);
}

/** The accounts this agent asked for that its owner connected after `since`. */
export function connectedAccountIds(db: HeelDb, agentId: string, since: Date): string[] {
  const rows = db
    .select({ accountId: agentRequests.accountId })
    .from(agentRequests)
    .where(
      and(
        eq(agentRequests.agentId, agentId),
        eq(agentRequests.status, "approved"),
        gt(agentRequests.decidedAt, since),
      ),
    )
    .all();
  return rows.map((row) => row.accountId).filter((id): id is string => id !== null);
}
