/**
 * A background script's row as its agent and its owner read it, and its
 * result, sealed with the vault's key: what each segment stored, merged.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { AuthenticatedAgent } from "../gateway/agent-tokens.ts";
import type { HeelDb } from "../store/db.ts";
import { agents, agentTokens } from "../store/schema/org.ts";
import { type BackgroundScriptStatus, backgroundScripts } from "../store/schema/scripts.ts";
import type { Sealer } from "./parking.ts";
import type { CallRecord, ScriptResult } from "./run.ts";

/** How long a finished script's result is kept for its agent. */
export const BACKGROUND_RESULT_MS = 24 * 60 * 60 * 1000;

/** The database, the vault's sealer and the clock: what reading and writing a script's row needs. */
export interface ScriptStore {
  db: HeelDb;
  sealer: Sealer;
  now: () => Date;
}

/** What a script's sealed result holds. */
export interface StoredResult {
  stdout: string;
  output?: unknown;
  calls: CallRecord[];
  error: string | null;
}

/** A background script as its agent reads it through heel_status. */
export interface BackgroundView {
  scriptId: string;
  status: BackgroundScriptStatus;
  approvalId?: string;
  stdout?: string;
  output?: unknown;
  calls?: CallRecord[];
  error?: string | null;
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

const context = (id: string, agentId: string) => `background-script:${id}:${agentId}`;

/** What the agent that started a script may read about it; null for anyone else's. */
export function readView(
  store: ScriptStore,
  agent: AuthenticatedAgent,
  id: string,
): BackgroundView | null {
  const row = store.db
    .select()
    .from(backgroundScripts)
    .where(and(eq(backgroundScripts.id, id), eq(backgroundScripts.agentId, agent.agentId)))
    .get();
  if (row === undefined) return null;
  const view: BackgroundView = {
    scriptId: row.id,
    status: row.status,
    ...(row.approvalId === null ? {} : { approvalId: row.approvalId }),
  };
  if (row.result === null) return view;
  try {
    const stored = JSON.parse(
      store.sealer.openBytes(context(row.id, row.agentId), row.result).toString("utf8"),
    ) as StoredResult;
    return { ...view, ...stored };
  } catch {
    return { ...view, error: "heel couldn't read this script's result" };
  }
}

/** Running and parked scripts of these agents or owners, for the Agents page and heel status. */
export function listActive(
  db: HeelDb,
  ids: readonly string[] | null,
  by: "owner" | "agent",
): ActiveScript[] {
  const active = inArray(backgroundScripts.status, ["running", "parked"]);
  const where =
    ids === null
      ? active
      : and(
          active,
          inArray(by === "owner" ? backgroundScripts.ownerId : backgroundScripts.agentId, [...ids]),
        );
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
    .where(where)
    .all();
}

/**
 * What the script has produced so far: what earlier segments stored, then
 * this one's, so a script that parked keeps its earlier output and calls. A
 * resumed segment makes the parked call again, so the earlier record of that
 * call (the last one, still waiting then) gives way to the new one.
 */
export function mergedResult(
  store: ScriptStore,
  id: string,
  agentId: string,
  latest: StoredResult,
): StoredResult {
  const row = store.db
    .select({ result: backgroundScripts.result })
    .from(backgroundScripts)
    .where(eq(backgroundScripts.id, id))
    .get();
  if (row?.result == null) return latest;
  let earlier: StoredResult;
  try {
    earlier = JSON.parse(
      store.sealer.openBytes(context(id, agentId), row.result).toString("utf8"),
    ) as StoredResult;
  } catch {
    return latest;
  }
  return {
    stdout: earlier.stdout + latest.stdout,
    ...(latest.output === undefined ? {} : { output: latest.output }),
    calls: [
      ...(latest.calls.length > 0 ? earlier.calls.slice(0, -1) : earlier.calls),
      ...latest.calls,
    ],
    error: latest.error,
  };
}

/** Seals a script's result and writes its row as over, kept for its agent a day. */
export function finishScript(
  store: ScriptStore,
  id: string,
  agentId: string,
  status: BackgroundScriptStatus,
  latest: StoredResult,
): void {
  const now = store.now();
  const result = mergedResult(store, id, agentId, latest);
  store.db
    .update(backgroundScripts)
    .set({
      status,
      approvalId: null,
      parkedId: null,
      calls: result.calls.length,
      result: sealResult(store, id, agentId, result),
      updatedAt: now,
      expiresAt: new Date(now.getTime() + BACKGROUND_RESULT_MS),
    })
    .where(eq(backgroundScripts.id, id))
    .run();
}

export function sealResult(
  store: ScriptStore,
  id: string,
  agentId: string,
  result: StoredResult,
): Buffer {
  return store.sealer.sealBytes(context(id, agentId), Buffer.from(JSON.stringify(result), "utf8"));
}

/** The agent's running or parked script, if it has one. */
export function activeScriptOf(
  db: HeelDb,
  agentId: string,
): { id: string; status: BackgroundScriptStatus } | null {
  return (
    db
      .select({ id: backgroundScripts.id, status: backgroundScripts.status })
      .from(backgroundScripts)
      .where(
        and(
          eq(backgroundScripts.agentId, agentId),
          inArray(backgroundScripts.status, ["running", "parked"]),
        ),
      )
      .get() ?? null
  );
}

/** The agent a stored token belongs to, rebuilt from the database for a resume. */
export function agentOfToken(db: HeelDb, tokenId: string): AuthenticatedAgent | null {
  const row = db
    .select({
      orgId: agents.orgId,
      agentId: agents.id,
      agentName: agents.name,
      ownerId: agents.ownerId,
      clientName: agentTokens.clientName,
    })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .where(eq(agentTokens.id, tokenId))
    .get();
  return row === undefined ? null : { ...row, tokenId };
}

export function stored(result: ScriptResult): StoredResult {
  return {
    stdout: result.stdout,
    ...(result.output === undefined ? {} : { output: result.output }),
    calls: result.calls,
    error: result.error,
  };
}
