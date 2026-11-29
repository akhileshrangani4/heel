import { and, eq, inArray, lte } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { agents } from "./schema/org.ts";
import { type BackgroundScriptStatus, backgroundScripts } from "./schema/scripts.ts";

/**
 * Background code-mode scripts as heel stores them, their results already
 * sealed. src/codemode/background.ts runs them.
 */

export type { BackgroundScriptStatus };
export type BackgroundScriptRow = typeof backgroundScripts.$inferSelect;

/** Stores a script that has just started running; throws when the agent already has one going. */
export function insertBackgroundScript(
  db: HeelDb,
  script: Pick<BackgroundScriptRow, "id" | "orgId" | "agentId" | "ownerId" | "tokenId">,
  now: Date,
  expiresAt: Date,
): void {
  db.insert(backgroundScripts)
    .values({ ...script, status: "running", startedAt: now, updatedAt: now, expiresAt })
    .run();
}

/** Marks every script still running as ended: an earlier process ran them, so they can't resume. */
export function endRunningScripts(db: HeelDb, now: Date, expiresAt: Date): void {
  db.update(backgroundScripts)
    .set({ status: "ended", updatedAt: now, expiresAt })
    .where(eq(backgroundScripts.status, "running"))
    .run();
}

/** Deletes every script whose result is past keeping. */
export function deleteExpiredScripts(db: HeelDb, now: Date): void {
  db.delete(backgroundScripts).where(lte(backgroundScripts.expiresAt, now)).run();
}

/** The approval each parked script waits on, in every org: one runner serves them all. */
export function parkedScriptApprovals(db: HeelDb): { approvalId: string | null }[] {
  return db
    .select({ approvalId: backgroundScripts.approvalId })
    .from(backgroundScripts)
    .where(eq(backgroundScripts.status, "parked"))
    .all();
}

/**
 * The script parked on this approval, if one is.
 * Any org's: one runner serves every org, and the id is heel's own.
 */
export function scriptParkedOn(db: HeelDb, approvalId: string): BackgroundScriptRow | undefined {
  return db
    .select()
    .from(backgroundScripts)
    .where(
      and(eq(backgroundScripts.approvalId, approvalId), eq(backgroundScripts.status, "parked")),
    )
    .get();
}

/**
 * Whether a parked script id belongs to a background script.
 * Any org's: one runner serves every org, and the id is heel's own.
 */
export function isBackgroundParked(db: HeelDb, parkedId: string): boolean {
  return (
    db
      .select({ id: backgroundScripts.id })
      .from(backgroundScripts)
      .where(eq(backgroundScripts.parkedId, parkedId))
      .get() !== undefined
  );
}

/** A script of this org, whatever its status. */
export function orgScript(db: HeelDb, orgId: string, id: string): BackgroundScriptRow | undefined {
  return db
    .select()
    .from(backgroundScripts)
    .where(and(eq(backgroundScripts.id, id), eq(backgroundScripts.orgId, orgId)))
    .get();
}

/** A script that this agent started, whatever its status. */
export function agentScript(
  db: HeelDb,
  agent: { orgId: string; agentId: string },
  id: string,
): BackgroundScriptRow | undefined {
  return db
    .select()
    .from(backgroundScripts)
    .where(
      and(
        eq(backgroundScripts.orgId, agent.orgId),
        eq(backgroundScripts.id, id),
        eq(backgroundScripts.agentId, agent.agentId),
      ),
    )
    .get();
}

/**
 * What a script's earlier segments stored, sealed; null when nothing yet.
 * Any org's: one runner serves every org, and the id is heel's own.
 */
export function sealedResultOf(db: HeelDb, id: string): Buffer | null {
  const row = db
    .select({ result: backgroundScripts.result })
    .from(backgroundScripts)
    .where(eq(backgroundScripts.id, id))
    .get();
  return row?.result ?? null;
}

/** What a script has produced so far: its calls, and its sealed result. */
export interface ScriptProgress {
  calls: number;
  result: Buffer;
  now: Date;
}

/**
 * Writes a script's row as parked on an approval, to resume from `parkedId`.
 * Any org's: one runner serves every org, and the id is heel's own.
 */
export function markScriptParked(
  db: HeelDb,
  id: string,
  parked: { approvalId: string; parkedId: string },
  progress: ScriptProgress,
): void {
  db.update(backgroundScripts)
    .set({
      status: "parked",
      approvalId: parked.approvalId,
      parkedId: parked.parkedId,
      calls: progress.calls,
      result: progress.result,
      updatedAt: progress.now,
    })
    .where(eq(backgroundScripts.id, id))
    .run();
}

/**
 * Writes a parked script's row as running again.
 * Any org's: one runner serves every org, and the id is heel's own.
 */
export function markScriptResumed(db: HeelDb, id: string, now: Date): void {
  db.update(backgroundScripts)
    .set({ status: "running", approvalId: null, parkedId: null, updatedAt: now })
    .where(eq(backgroundScripts.id, id))
    .run();
}

/**
 * Writes a script's row as over, kept until `expiresAt`.
 * Any org's: one runner serves every org, and the id is heel's own.
 */
export function markScriptOver(
  db: HeelDb,
  id: string,
  status: BackgroundScriptStatus,
  progress: ScriptProgress,
  expiresAt: Date,
): void {
  db.update(backgroundScripts)
    .set({
      status,
      approvalId: null,
      parkedId: null,
      calls: progress.calls,
      result: progress.result,
      updatedAt: progress.now,
      expiresAt,
    })
    .where(eq(backgroundScripts.id, id))
    .run();
}

/** A running or parked script, for the owner's list. */
export interface ActiveScript {
  id: string;
  agentId: string;
  agentName: string;
  status: BackgroundScriptStatus;
  approvalId: string | null;
  calls: number;
  startedAt: Date;
}

/** An org's running and parked scripts of these agents or owners (all of them for null). */
export function listActiveScripts(
  db: HeelDb,
  orgId: string,
  ids: readonly string[] | null,
  by: "owner" | "agent",
): ActiveScript[] {
  return db
    .select({
      id: backgroundScripts.id,
      agentId: backgroundScripts.agentId,
      agentName: agents.name,
      status: backgroundScripts.status,
      approvalId: backgroundScripts.approvalId,
      calls: backgroundScripts.calls,
      startedAt: backgroundScripts.startedAt,
    })
    .from(backgroundScripts)
    .innerJoin(agents, eq(agents.id, backgroundScripts.agentId))
    .where(and(eq(backgroundScripts.orgId, orgId), activeOf(ids, by)))
    .all();
}

const BY_COLUMN = { owner: backgroundScripts.ownerId, agent: backgroundScripts.agentId };

function activeOf(ids: readonly string[] | null, by: "owner" | "agent") {
  const active = inArray(backgroundScripts.status, ["running", "parked"]);
  if (ids === null) return active;
  return and(active, inArray(BY_COLUMN[by], [...ids]));
}

/** The agent's running or parked script, if it has one. */
export function activeScriptOf(
  db: HeelDb,
  agent: { orgId: string; agentId: string },
): { id: string; status: BackgroundScriptStatus } | null {
  return (
    db
      .select({ id: backgroundScripts.id, status: backgroundScripts.status })
      .from(backgroundScripts)
      .where(
        and(
          eq(backgroundScripts.orgId, agent.orgId),
          eq(backgroundScripts.agentId, agent.agentId),
          inArray(backgroundScripts.status, ["running", "parked"]),
        ),
      )
      .get() ?? null
  );
}
