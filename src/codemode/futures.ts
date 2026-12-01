/**
 * A code-mode script's parallel calls (the `_async` twins, made as futures):
 * how heel runs them through the pipeline when the script next waits, and how
 * much of their results it hands back. run.ts drives it.
 */

import { allowedOutcome, type CallOutcome, type CallRecord, deniedOutcome } from "./call-record.ts";
import type { RunScriptInput, ScriptResult } from "./run.ts";
import type { FutureResult } from "./worker.ts";

/** How many of a script's parallel calls heel runs at once. */
export const MAX_PARALLEL = 8;
/**
 * The most of one parallel result, and of one batch, heel hands back, as
 * JSON: a batch goes to the worker as one line (MAX_LINE). Past either, the
 * result is a RuntimeError at its `await` instead.
 */
export const MAX_FUTURE_RESULT_CHARS = 4 * 1024 * 1024;
export const MAX_FUTURE_BATCH_CHARS = 12 * 1024 * 1024;

/** A call made as a future, held until the script next waits. */
export interface FutureCall {
  account: string;
  tool: string;
  fn: string;
  args: Record<string, unknown>;
}

/** The run a script's futures belong to; `futures` and `calls` are the run's own, not copies. */
export interface FutureRun {
  input: RunScriptInput;
  scriptId: string;
  futures: Map<number, FutureCall>;
  calls: CallRecord[];
}

function deniedMessage(
  what: string,
  plain: string,
  result: { reason: string; detail?: string | undefined },
): string {
  if (result.reason === "approval_needed") {
    return `${what} needs approval, which a parallel call can't wait for; call ${plain}() to ask`;
  }
  return denialText(what, result);
}

/** The message of the PermissionError a denied call raises in the script. */
export function denialText(
  what: string,
  result: { reason: string; detail?: string | undefined },
): string {
  const message = `heel denied ${what} (${result.reason.replaceAll("_", " ")})`;
  if (result.detail === undefined) return message;
  return `${message}: ${result.detail}`;
}

/**
 * Runs the script's pending futures through the pipeline, a few at a time,
 * as calls that can't open a request (`noAsk`). Every one settles and is
 * recorded before the script goes on or stops: one that's paused, ran with
 * its result withheld, or whose outcome is unknown stops the script, as the
 * same call made the plain way would.
 */
export async function settleFutures(
  run: FutureRun,
  pending: readonly number[],
): Promise<{ results: FutureResult[]; stop: Omit<ScriptResult, "stdout" | "calls"> | null }> {
  const { input, scriptId, futures, calls } = run;
  const unknown = pending.filter((id) => !futures.has(id));
  if (unknown.length > 0) {
    return {
      results: [],
      stop: { status: "error", error: "the script waited on a call heel didn't start" },
    };
  }
  const results: FutureResult[] = [];
  let stop: Omit<ScriptResult, "stdout" | "calls"> | null = null;
  const queue = [...pending];
  const one = async (callId: number): Promise<void> => {
    const call = futures.get(callId);
    if (call === undefined) return;
    futures.delete(callId);
    const result = await input.pipeline.run({
      agent: input.agent,
      surface: "code",
      account: call.account,
      tool: call.tool,
      args: call.args,
      ...(input.runId !== undefined && { runId: input.runId }),
      ...(input.reason !== undefined && { reason: input.reason }),
      scriptId,
      noAsk: true,
    });
    const record = (outcome: CallOutcome) =>
      calls.push({ account: call.account, tool: call.tool, ...outcome });
    const plain = call.fn.replace(/_async$/, "");
    switch (result.status) {
      case "allowed":
        record(allowedOutcome(result.via));
        // JSON drops `undefined`; null reaches the script as None either way.
        results.push({ callId, value: result.result ?? null });
        return;
      case "denied":
        record(deniedOutcome(result));
        if (result.executed === true) {
          stop ??= {
            status: "error",
            error: `${call.tool} on ${call.account} ran, but heel withheld its result; the script was stopped`,
          };
          return;
        }
        results.push({
          callId,
          errorType: "PermissionError",
          message: deniedMessage(`${call.tool} on ${call.account}`, plain, result),
        });
        return;
      case "expired":
      case "pending":
        record({ decision: "deny" });
        results.push({
          callId,
          errorType: "PermissionError",
          message: `${call.tool} on ${call.account} needs approval; call ${plain}() to ask`,
        });
        return;
      case "upstream_error":
        record({ decision: "error" });
        results.push({
          callId,
          errorType: "RuntimeError",
          message:
            result.message ??
            `${call.account} answered ${call.tool} with an error (${result.upstreamStatus})`,
        });
        return;
      case "paused":
        record({ decision: "paused" });
        stop ??= { status: "paused", error: null };
        return;
      case "upstream_outcome_unknown":
        record({ decision: "unknown" });
        stop ??= {
          status: "error",
          error: `heel doesn't know whether ${call.tool} on ${call.account} took effect; the script was stopped`,
        };
        return;
    }
  };
  // Once one call stops the script, no queued call starts; those already running settle.
  const lane = async (): Promise<void> => {
    for (let id = queue.shift(); id !== undefined && stop === null; id = queue.shift()) {
      await one(id);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, queue.length) }, lane));
  // In the script's own order, so which results a cap cuts doesn't depend on network timing.
  const order = new Map(pending.map((id, i) => [id, i]));
  results.sort((a, b) => (order.get(a.callId) ?? 0) - (order.get(b.callId) ?? 0));
  return { results: capped(results), stop };
}

/** Results too large to hand back become errors at their `await`; so do those past the batch cap. */
function capped(results: FutureResult[]): FutureResult[] {
  let total = 0;
  return results.map((r) => {
    const size = JSON.stringify(r).length;
    if (size <= MAX_FUTURE_RESULT_CHARS && total + size <= MAX_FUTURE_BATCH_CHARS) {
      total += size;
      return r;
    }
    return {
      callId: r.callId,
      errorType: "RuntimeError",
      message: "the result is too large for code mode",
    };
  });
}
