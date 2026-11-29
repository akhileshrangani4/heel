/**
 * One segment of a background script (background.ts): from a start or a
 * resume to the end or the next park, and what heel stores when it gets there.
 */
import { eq } from "drizzle-orm";
import { type AuthenticatedAgent, agentStillLive } from "../gateway/agent-tokens.ts";
import type { Pipeline } from "../gateway/pipeline/pipeline.ts";
import type { HeelDb } from "../store/db.ts";
import { type BackgroundScriptStatus, backgroundScripts } from "../store/schema/scripts.ts";
import { finishScript, mergedResult, sealResult, stored } from "./background-store.ts";
import { modulesHash, openParked, releaseParked, type Sealer, stopParked } from "./parking.ts";
import { runScript, type ScriptResult } from "./run.ts";
import type { StubModule } from "./stubs.ts";
import type { CodeWorker } from "./worker.ts";

/** Compute a background script may use, per segment between parks. */
export const BACKGROUND_MAX_SECONDS = 10 * 60;
/** Everything a segment may take, waiting in heel included. */
export const BACKGROUND_WALL_MS = 30 * 60 * 1000;

/** What a segment needs: where its row and parked state live, and how to run its code. */
export interface SegmentDeps {
  db: HeelDb;
  sealer: Sealer;
  pipeline: Pipeline;
  codeWorker: (agentId: string) => CodeWorker;
  /** The modules the agent's scripts may import, as `run_code` builds them. */
  modulesFor: (agent: AuthenticatedAgent) => Promise<(StubModule & { account: string })[]>;
  now: () => Date;
}

/** A script running in this process, with what stops it. */
export interface RunningScript {
  worker: CodeWorker;
  stopped: string | null;
}

/** Where a segment starts: a script's code, or the parked script it resumes. */
export type SegmentStart =
  | { code: string; runId?: string | undefined; reason?: string | undefined }
  | { parkedId: string };

/** The runner a segment belongs to. */
export interface SegmentRunner {
  readonly deps: SegmentDeps;
  /** Scripts running in this process, by id, with what stops them. */
  readonly running: Map<string, RunningScript>;
  /** Acts on the approval a script parked on, in case it was decided meanwhile. */
  approvalDecided(approvalId: string): void;
}

/** One segment: from a start or a resume to the end or the next park. */
export async function runSegment(
  runner: SegmentRunner,
  id: string,
  agent: AuthenticatedAgent,
  release: () => void,
  from: SegmentStart,
): Promise<void> {
  const { deps, running } = runner;
  const worker = deps.codeWorker(agent.agentId);
  const entry: RunningScript = { worker, stopped: null };
  running.set(id, entry);
  const wall = setTimeout(() => void worker.stop(), BACKGROUND_WALL_MS);
  let result: ScriptResult;
  try {
    const modules = await deps.modulesFor(agent);
    const parking = { db: deps.db, sealer: deps.sealer, now: deps.now };
    const common = {
      agent,
      modules,
      pipeline: deps.pipeline,
      worker,
      limits: { maxSeconds: BACKGROUND_MAX_SECONDS, maxWallMs: BACKGROUND_WALL_MS },
      parking,
      scriptId: id,
      stillLive: () => agentStillLive(deps.db, agent, deps.now()),
    };
    if ("parkedId" in from) {
      const claimed = openParked(deps.db, deps.sealer, agent, from.parkedId, deps.now());
      if (claimed === null || claimed.modulesHash !== modulesHash(modules)) {
        result = {
          status: "error",
          stdout: "",
          calls: [],
          error:
            claimed === null
              ? "the parked script was gone"
              : "the agent's accounts changed since the script parked",
        };
      } else {
        result = await runScript({
          ...common,
          code: "",
          resume: claimed,
          ...(claimed.runId === undefined ? {} : { runId: claimed.runId }),
          ...(claimed.reason === undefined ? {} : { reason: claimed.reason }),
          onRestored: () => releaseParked(deps.db, agent, from.parkedId),
        });
      }
    } else {
      result = await runScript({
        ...common,
        code: from.code,
        ...(from.runId === undefined ? {} : { runId: from.runId }),
        ...(from.reason === undefined ? {} : { reason: from.reason }),
      });
    }
  } catch (error) {
    result = {
      status: "error",
      stdout: "",
      calls: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(wall);
    running.delete(id);
    release();
  }
  if (entry.stopped !== null) {
    if (result.resume !== undefined) stopParked(deps.db, agent.orgId, result.approvalId ?? "");
    finishScript(deps, id, agent.agentId, "stopped", {
      ...stored(result),
      error: entry.stopped,
    });
    return;
  }
  if (
    result.status === "pending" &&
    result.resume !== undefined &&
    result.approvalId !== undefined
  ) {
    const sofar = mergedResult(deps, id, agent.agentId, stored(result));
    deps.db
      .update(backgroundScripts)
      .set({
        status: "parked",
        approvalId: result.approvalId,
        parkedId: result.resume,
        calls: sofar.calls.length,
        result: sealResult(deps, id, agent.agentId, sofar),
        updatedAt: deps.now(),
      })
      .where(eq(backgroundScripts.id, id))
      .run();
    // Decided while it was parking? Act on it now.
    runner.approvalDecided(result.approvalId);
    return;
  }
  const status: BackgroundScriptStatus =
    result.status === "completed" ? "completed" : result.status === "paused" ? "paused" : "error";
  const error =
    result.status === "pending"
      ? `a call needs approval (${result.approvalId ?? "unknown"}) and the script couldn't wait for it: ${result.notParked ?? "it wasn't saved"}`
      : result.error;
  finishScript(deps, id, agent.agentId, status, { ...stored(result), error });
}
