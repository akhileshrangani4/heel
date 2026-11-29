/**
 * One segment of a background script (background.ts): from a start or a
 * resume to the end or the next park, and what heel stores when it gets there.
 */
import { type AuthenticatedAgent, agentStillLive } from "../gateway/agent-tokens.ts";
import type { Pipeline } from "../gateway/pipeline/pipeline.ts";
import { type BackgroundScriptStatus, markScriptParked } from "../store/background-scripts.ts";
import type { HeelDb } from "../store/db.ts";
import { releaseParked, stopParked } from "../store/parked-scripts.ts";
import { finishScript, mergedResult, sealResult, stored } from "./background-store.ts";
import { modulesHash, openParked, type Sealer } from "./parking.ts";
import { runScript, type ScriptResult, type ScriptStatus } from "./run.ts";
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
      if (claimed === null) {
        result = { status: "error", stdout: "", calls: [], error: "the parked script was gone" };
      } else if (claimed.modulesHash !== modulesHash(modules)) {
        result = {
          status: "error",
          stdout: "",
          calls: [],
          error: "the agent's accounts changed since the script parked",
        };
      } else {
        result = await runScript({
          ...common,
          code: "",
          resume: claimed,
          ...(claimed.runId !== undefined && { runId: claimed.runId }),
          ...(claimed.reason !== undefined && { reason: claimed.reason }),
          onRestored: () => releaseParked(deps.db, agent, from.parkedId),
        });
      }
    } else {
      result = await runScript({
        ...common,
        code: from.code,
        ...(from.runId !== undefined && { runId: from.runId }),
        ...(from.reason !== undefined && { reason: from.reason }),
      });
    }
  } catch (error) {
    result = { status: "error", stdout: "", calls: [], error: messageOf(error) };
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
    markScriptParked(
      deps.db,
      id,
      { approvalId: result.approvalId, parkedId: result.resume },
      {
        calls: sofar.calls.length,
        result: sealResult(deps, id, agent.agentId, sofar),
        now: deps.now(),
      },
    );
    // Decided while it was parking? Act on it now.
    runner.approvalDecided(result.approvalId);
    return;
  }
  finishScript(deps, id, agent.agentId, FINAL_STATUS[result.status], {
    ...stored(result),
    error: finalError(result),
  });
}

/** How a segment that ended without parking leaves the script. */
const FINAL_STATUS: Record<ScriptStatus, BackgroundScriptStatus> = {
  completed: "completed",
  paused: "paused",
  pending: "error",
  error: "error",
};

function finalError(result: ScriptResult): string | null {
  if (result.status === "pending") {
    return `a call needs approval (${result.approvalId ?? "unknown"}) and the script couldn't wait for it: ${result.notParked ?? "it wasn't saved"}`;
  }
  return result.error;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
