import { and, count, eq, lte } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb, HeelQuery } from "./db.ts";
import { approvals } from "./schema/approvals.ts";
import { type ParkedCall, parkedScripts } from "./schema/scripts.ts";

/**
 * Parked code-mode scripts as heel stores them, their snapshots already
 * sealed. src/codemode/parking.ts seals and opens them and says who may
 * resume one.
 */

export type { ParkedCall };
export type ParkedScriptRow = typeof parkedScripts.$inferSelect;

/** Deletes every parked script whose approval has expired, whatever agent parked it. */
export function purgeExpiredParked(db: HeelQuery, now: Date): void {
  db.delete(parkedScripts).where(lte(parkedScripts.expiresAt, now)).run();
}

/** A parked script to store; its id is already bound into its sealed snapshot. */
export type NewParkedScript = Omit<ParkedScriptRow, "createdAt" | "expiresAt">;

export type ParkOutcome =
  | { ok: true; id: string; expiresAt: Date }
  | Failure<"limit" | "approval_gone">;

/**
 * Saves a parked script, kept as long as its approval. Refused when the agent
 * already has `limit` scripts waiting on undecided approvals (decided ones
 * don't count: they wait only for the agent), or when the approval is gone.
 */
export function saveParkedScript(
  db: HeelDb,
  script: NewParkedScript,
  limit: number,
  now: Date,
): ParkOutcome {
  return db.transaction((tx): ParkOutcome => {
    purgeExpiredParked(tx, now);
    const waiting =
      tx
        .select({ n: count() })
        .from(parkedScripts)
        .innerJoin(approvals, eq(approvals.id, parkedScripts.approvalId))
        .where(
          and(
            eq(parkedScripts.orgId, script.orgId),
            eq(parkedScripts.agentId, script.agentId),
            eq(approvals.status, "pending"),
          ),
        )
        .get()?.n ?? 0;
    if (waiting >= limit) {
      const message = "this agent already has the most scripts heel keeps waiting on approvals";
      return { ok: false, code: "limit", message };
    }
    const approval = tx
      .select({ expiresAt: approvals.expiresAt })
      .from(approvals)
      .where(
        and(
          eq(approvals.orgId, script.orgId),
          eq(approvals.id, script.approvalId),
          eq(approvals.agentId, script.agentId),
        ),
      )
      .get();
    if (approval === undefined || approval.expiresAt <= now) {
      const message = "the approval was gone before the script could be saved";
      return { ok: false, code: "approval_gone", message };
    }
    tx.insert(parkedScripts)
      .values({ ...script, createdAt: now, expiresAt: approval.expiresAt })
      .run();
    return { ok: true, id: script.id, expiresAt: approval.expiresAt };
  });
}

export interface ParkedView {
  id: string;
  approvalId: string;
}

/** The agent's parked script, if it's still there; claims nothing, opens nothing. */
export function findParked(
  db: HeelDb,
  agent: { orgId: string; agentId: string },
  id: string,
  now: Date,
): ParkedView | null {
  const row = db
    .select({
      id: parkedScripts.id,
      approvalId: parkedScripts.approvalId,
      expiresAt: parkedScripts.expiresAt,
    })
    .from(parkedScripts)
    .where(
      and(
        eq(parkedScripts.id, id),
        eq(parkedScripts.orgId, agent.orgId),
        eq(parkedScripts.agentId, agent.agentId),
      ),
    )
    .get();
  if (row === undefined || row.expiresAt <= now) return null;
  return { id: row.id, approvalId: row.approvalId };
}

/** The agent's parked script with its sealed snapshot, expired or not. */
export function parkedScriptOf(
  db: HeelDb,
  agent: { orgId: string; agentId: string },
  id: string,
): ParkedScriptRow | undefined {
  return db
    .select()
    .from(parkedScripts)
    .where(
      and(
        eq(parkedScripts.id, id),
        eq(parkedScripts.orgId, agent.orgId),
        eq(parkedScripts.agentId, agent.agentId),
      ),
    )
    .get();
}

/**
 * Removes a parked script once it's been restored, so it resumes once:
 * false when another resume already took it.
 */
export function releaseParked(
  db: HeelDb,
  agent: { orgId: string; agentId: string },
  id: string,
): boolean {
  const gone = db
    .delete(parkedScripts)
    .where(
      and(
        eq(parkedScripts.orgId, agent.orgId),
        eq(parkedScripts.id, id),
        eq(parkedScripts.agentId, agent.agentId),
      ),
    )
    .returning({ id: parkedScripts.id })
    .get();
  return gone !== undefined;
}

/** The parked script waiting on an approval, if any: for the approval page. */
export function parkedFor(
  db: HeelDb,
  orgId: string,
  approvalId: string,
  now: Date,
): { id: string } | null {
  const row = db
    .select({ id: parkedScripts.id, expiresAt: parkedScripts.expiresAt })
    .from(parkedScripts)
    .where(and(eq(parkedScripts.orgId, orgId), eq(parkedScripts.approvalId, approvalId)))
    .get();
  if (row === undefined || row.expiresAt <= now) return null;
  return { id: row.id };
}

/**
 * Stops the script parked on an approval, from the approval page: it's
 * deleted, so the agent can't resume it. It only takes something away, so it
 * needs no passkey. How many it stopped (0 or 1).
 */
export function stopParked(db: HeelDb, orgId: string, approvalId: string): number {
  return db
    .delete(parkedScripts)
    .where(and(eq(parkedScripts.orgId, orgId), eq(parkedScripts.approvalId, approvalId)))
    .returning({ id: parkedScripts.id })
    .all().length;
}
