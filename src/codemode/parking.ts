import { createHash } from "node:crypto";
import type { HeelDb } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import {
  type ParkedCall,
  type ParkOutcome,
  parkedScriptOf,
  saveParkedScript,
} from "../store/parked-scripts.ts";
import type { StubModule } from "./stubs.ts";

/**
 * Parked code-mode scripts. When a call in a script
 * asks for approval, heel saves the suspended script here instead of ending
 * it; once the approval is decided the agent sends `run_code({ resume })`
 * and the script carries on from that call.
 *
 * - The snapshot holds what the script already read, so it's sealed with
 *   the vault's key and bound to its row and agent.
 * - Only the agent that parked a script can see or resume it, once: the
 *   row goes when the script is restored at its call, not before.
 * - Resuming runs the parked call through the pipeline again: the approval
 *   decides it, never this table.
 * - A row lives as long as its approval and no longer (`purgeExpiredParked`
 *   runs on every `run_code` and at start); an agent keeps at most
 *   `MAX_PARKED_PER_AGENT` waiting on undecided approvals.
 */

export const MAX_PARKED_PER_AGENT = 5;

/** Seals and opens a parked script's bytes; the vault's `sealBytes`/`openBytes`. */
export interface Sealer {
  sealBytes(context: string, plaintext: Buffer): Buffer;
  openBytes(context: string, sealed: Buffer): Buffer;
}

const context = (id: string, agentId: string) => `parked-script:${id}:${agentId}`;

/** Pure: a hash of the modules a script runs against: their names, stubs and functions. */
export function modulesHash(modules: readonly StubModule[]): string {
  const shape = modules
    .map((m) => [m.module, m.stubs, [...m.functions].sort()] as const)
    .sort((a, b) => {
      if (a[0] < b[0]) return -1;
      return 1;
    });
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex");
}

export interface ParkInput {
  orgId: string;
  agentId: string;
  approvalId: string;
  runId: string | undefined;
  reason: string | undefined;
  /** heel's id for the script, kept so its calls stay grouped on Activity. */
  scriptId: string;
  /** The script's code, kept so a later ask in the resumed script still shows it. */
  code: string;
  calls: readonly ParkedCall[];
  modules: readonly StubModule[];
  /** The `parked` step's snapshot, base64. */
  snapshot: string;
}

/**
 * Seals and saves a parked script. Refused when the agent already has its
 * limit of scripts waiting on undecided approvals, or when the approval is gone.
 */
export function parkScript(db: HeelDb, sealer: Sealer, input: ParkInput, now: Date): ParkOutcome {
  const id = newId("parkedScript");
  return saveParkedScript(
    db,
    {
      id,
      orgId: input.orgId,
      agentId: input.agentId,
      approvalId: input.approvalId,
      runId: input.runId ?? null,
      reason: input.reason ?? null,
      scriptId: input.scriptId,
      code: input.code,
      calls: [...input.calls],
      modulesHash: modulesHash(input.modules),
      snapshot: sealer.sealBytes(context(id, input.agentId), Buffer.from(input.snapshot, "base64")),
    },
    MAX_PARKED_PER_AGENT,
    now,
  );
}

export interface ClaimedScript {
  approvalId: string;
  runId: string | undefined;
  reason: string | undefined;
  /** Undefined for a script parked before scripts had ids. */
  scriptId: string | undefined;
  code: string;
  calls: ParkedCall[];
  modulesHash: string;
  /** base64, as a worker's `start` takes it. */
  snapshot: string;
}

/**
 * Reads and opens the agent's parked script without removing it, so a
 * resume that fails before the script is restored (a hung-up client, a
 * worker that doesn't start) leaves it to try again. `releaseParked` removes
 * it once the script is back at its call. Null when it isn't there, has
 * expired, or its sealed bytes don't open.
 */
export function openParked(
  db: HeelDb,
  sealer: Sealer,
  agent: { orgId: string; agentId: string },
  id: string,
  now: Date,
): (ClaimedScript & { id: string }) | null {
  const row = parkedScriptOf(db, agent, id);
  if (row === undefined || row.expiresAt <= now) return null;
  let snapshot: Buffer;
  try {
    snapshot = sealer.openBytes(context(row.id, row.agentId), row.snapshot);
  } catch {
    return null;
  }
  return {
    id: row.id,
    approvalId: row.approvalId,
    runId: row.runId ?? undefined,
    reason: row.reason ?? undefined,
    scriptId: row.scriptId ?? undefined,
    code: row.code,
    calls: row.calls,
    modulesHash: row.modulesHash,
    snapshot: snapshot.toString("base64"),
  };
}
