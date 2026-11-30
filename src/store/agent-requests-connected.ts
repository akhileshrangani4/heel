import { and, eq, gt } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { agentRequests } from "./schema/proposals.ts";

/** The account the owner just connected, as a waiting request would name it. */
export interface ConnectedElsewhere {
  orgId: string;
  ownerId: string;
  provider: string;
  alias: string;
  accountId: string;
}

/**
 * Closes the owner's waiting requests for an account they just connected
 * another way (`heel connect`, Connections): same name and same service.
 * They become `connected`, never `approved`, since no passkey decided them
 * (I-56). Returns how many it closed.
 */
export function closeConnectedRequests(db: HeelDb, account: ConnectedElsewhere, now: Date): number {
  const waiting = db
    .select({ id: agentRequests.id, details: agentRequests.details })
    .from(agentRequests)
    .where(
      and(
        eq(agentRequests.orgId, account.orgId),
        eq(agentRequests.kind, "connection"),
        eq(agentRequests.ownerId, account.ownerId),
        eq(agentRequests.status, "pending"),
        gt(agentRequests.expiresAt, now),
      ),
    )
    .all()
    .filter((r) => {
      const details = r.details as ConnectedElsewhere;
      return details.alias === account.alias && details.provider === account.provider;
    });
  for (const row of waiting) {
    db.update(agentRequests)
      .set({ status: "connected", decidedAt: now, accountId: account.accountId })
      .where(
        and(
          eq(agentRequests.orgId, account.orgId),
          eq(agentRequests.id, row.id),
          eq(agentRequests.status, "pending"),
        ),
      )
      .run();
  }
  return waiting.length;
}
