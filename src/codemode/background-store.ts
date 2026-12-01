/**
 * A background script's row as its agent and its owner read it, and its
 * result, sealed with the vault's key: what each segment stored, merged.
 */
import type { AuthenticatedAgent } from "../gateway/agent-tokens.ts";
import {
  agentScript,
  type BackgroundScriptStatus,
  markScriptOver,
  sealedResultOf,
} from "../store/background-scripts.ts";
import type { HeelDb } from "../store/db.ts";
import type { CallRecord } from "./call-record.ts";
import type { Sealer } from "./parking.ts";
import type { ScriptResult } from "./run.ts";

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

const context = (id: string, agentId: string) => `background-script:${id}:${agentId}`;

/** What the agent that started a script may read about it; null for anyone else's. */
export function readView(
  store: ScriptStore,
  agent: AuthenticatedAgent,
  id: string,
): BackgroundView | null {
  const row = agentScript(store.db, agent, id);
  if (row === undefined) return null;
  const view: BackgroundView = {
    scriptId: row.id,
    status: row.status,
    ...(row.approvalId !== null && { approvalId: row.approvalId }),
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
  const sealed = sealedResultOf(store.db, id);
  if (sealed === null) return latest;
  let earlier: StoredResult;
  try {
    earlier = JSON.parse(
      store.sealer.openBytes(context(id, agentId), sealed).toString("utf8"),
    ) as StoredResult;
  } catch {
    return latest;
  }
  return {
    stdout: earlier.stdout + latest.stdout,
    ...(latest.output !== undefined && { output: latest.output }),
    calls: [...callsBefore(earlier.calls, latest.calls), ...latest.calls],
    error: latest.error,
  };
}

/** Earlier calls, less the parked one when the new segment made it again. */
function callsBefore(
  earlier: StoredResult["calls"],
  latest: StoredResult["calls"],
): StoredResult["calls"] {
  if (latest.length > 0) return earlier.slice(0, -1);
  return earlier;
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
  markScriptOver(
    store.db,
    id,
    status,
    { calls: result.calls.length, result: sealResult(store, id, agentId, result), now },
    new Date(now.getTime() + BACKGROUND_RESULT_MS),
  );
}

export function sealResult(
  store: ScriptStore,
  id: string,
  agentId: string,
  result: StoredResult,
): Buffer {
  return store.sealer.sealBytes(context(id, agentId), Buffer.from(JSON.stringify(result), "utf8"));
}

export function stored(result: ScriptResult): StoredResult {
  return {
    stdout: result.stdout,
    ...(result.output !== undefined && { output: result.output }),
    calls: result.calls,
    error: result.error,
  };
}
