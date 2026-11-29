import {
  ADAPTER_NAME,
  type AdapterOutcome,
  combineAdapters,
  parseAdapterVerdict,
  parseResponseVerdict,
} from "../../core/adapters.ts";
import type { Call } from "../../core/call.ts";
import { type Evaluation, effectiveDecision } from "../../core/rules/evaluate.ts";
import { appendAudit } from "../../store/audit.ts";
import type { HeelTx } from "../../store/db.ts";
import { withDeadline } from "../../util/deadline.ts";
import { errorShape } from "../../util/error-shape.ts";
import { logContext, type PipelineContext } from "./context.ts";
import type { Decided, DecideInput } from "./decide.ts";
import type { AdapterInput } from "./ports.ts";
import type { AllowedVia, PipelineResult } from "./result.ts";
import { final } from "./settle.ts";

/**
 * Where decision and response adapters join a call: asked outside the
 * decision transaction, their verdict applied inside it, and response
 * adapters on what an allowed call returned.
 */

/** What the adapters are asked about a call, beyond the call itself. */
type AdapterQuestion = Omit<AdapterInput, "call" | "callHash">;

/**
 * Thrown out of the decision transaction when the rules would let a call run
 * or ask about it and the adapters haven't answered for that outcome yet.
 * Like `StateNeeded`, the transaction rolls back, the adapters run outside
 * it, and the decision starts again.
 */
export class AdaptersNeeded extends Error {
  readonly key: string;
  readonly input: AdapterQuestion;

  constructor(key: string, input: AdapterQuestion) {
    super("decision adapters have not answered for this outcome yet");
    this.name = "AdaptersNeeded";
    this.key = key;
    this.input = input;
  }
}

/** Throws unless every adapter has a valid name that no other adapter in its chain uses. */
export function checkAdapterNames(chain: string, names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (!ADAPTER_NAME.test(name)) throw new Error(`${chain} adapter name is invalid: ${name}`);
    if (seen.has(name)) throw new Error(`${chain} adapter name is used twice: ${name}`);
    seen.add(name);
  }
}

/**
 * Asks every decision adapter at once, each under its own deadline. A
 * throw, a timeout or an answer that isn't `pass` or `deny` is
 * unavailable, which denies the call: never read as a pass.
 */
export async function consultAdapters(
  ctx: PipelineContext,
  input: DecideInput,
  asked: AdapterQuestion,
): Promise<AdapterOutcome[]> {
  ctx.trace("adapters");
  const { call, hash } = input;
  const request: AdapterInput = { call, callHash: hash, ...asked };
  return Promise.all(
    (ctx.deps.adapters ?? []).map(async (adapter): Promise<AdapterOutcome> => {
      const watch = adapter.watch === true;
      try {
        const answer: unknown = await withDeadline(ctx.timeouts.adapterMs, (signal) =>
          adapter.check(request, signal),
        );
        const verdict = parseAdapterVerdict(answer);
        if (verdict.decision === "unavailable") {
          ctx.deps.log.warn(
            { ...logContext(call), adapter: adapter.name },
            "decision adapter answered with neither pass nor deny; the call is denied",
          );
        }
        return { adapter: adapter.name, watch, verdict };
      } catch (error) {
        ctx.deps.log.warn(
          { ...logContext(call), adapter: adapter.name, error: errorShape(error) },
          "decision adapter unavailable; the call is denied",
        );
        return { adapter: adapter.name, watch, verdict: { decision: "unavailable" } };
      }
    }),
  );
}

/**
 * The adapters' verdict on a call the rules would let run or ask about,
 * inside the decision transaction. Throws `AdaptersNeeded` the first time
 * an outcome is seen; returns a final deny when an adapter denies, or null
 * when the call goes on to settle as the rules decided.
 */
export function adapterVerdict(
  ctx: PipelineContext,
  tx: HeelTx,
  input: DecideInput,
  evaluation: Evaluation,
  at: Date,
): Decided | null {
  if ((ctx.deps.adapters ?? []).length === 0) return null;
  const decision = effectiveDecision(evaluation);
  // A call the rules deny is settled without them: its data never leaves heel.
  if (decision === "deny") return null;
  const rule = evaluation.verdict.rule?.ref ?? null;
  const key = `${decision}:${evaluation.verdict.rule?.hash ?? "none"}`;
  const outcomes = input.adapters.get(key);
  if (outcomes === undefined) throw new AdaptersNeeded(key, { tentative: decision, rule });
  const { call, hash } = input;
  const { deny, wouldDeny } = combineAdapters(outcomes);
  for (const would of wouldDeny) {
    appendAudit(
      tx,
      {
        kind: "would_deny",
        call,
        callHash: hash,
        rule: null,
        reason: would.reason,
        adapter: would.adapter,
      },
      at,
    );
  }
  if (deny === null) return null;
  if (deny.detail !== null) {
    // An adapter's explanation may quote the call, so it stays out of the default log level.
    ctx.deps.log.debug(
      { ...logContext(call), adapter: deny.adapter, detail: deny.detail },
      "decision adapter denied the call",
    );
  }
  appendAudit(
    tx,
    {
      kind: "deny",
      call,
      callHash: hash,
      rule: null,
      reason: deny.reason,
      adapter: deny.adapter,
    },
    at,
  );
  return final({ status: "denied", reason: deny.reason, rule: null, adapter: deny.adapter });
}

/**
 * Response adapters, in chain order, on what would reach the agent (after
 * hiding). The first one that doesn't pass withholds the result; the call
 * already ran and stays counted.
 */
export async function respond(
  ctx: PipelineContext,
  call: Call,
  result: unknown,
  via: AllowedVia,
): Promise<PipelineResult> {
  const chain = ctx.deps.responseAdapters ?? [];
  if (chain.length === 0) return { status: "allowed", result, via };
  ctx.trace("respond");
  for (const adapter of chain) {
    let reason: string;
    try {
      const answer: unknown = await withDeadline(ctx.timeouts.adapterMs, (signal) =>
        adapter.check(call, result, signal),
      );
      const verdict = parseResponseVerdict(answer);
      if (verdict.decision === "pass") continue;
      reason = verdict.reason;
    } catch (error) {
      reason = `unavailable: ${errorShape(error).name}`;
    }
    ctx.deps.log.warn(
      { ...logContext(call), adapter: adapter.name },
      "result withheld by a response adapter after the call ran",
    );
    // The adapter's reason may quote the result, so it stays out of the default log level.
    ctx.deps.log.debug({ ...logContext(call), adapter: adapter.name, detail: reason }, "withheld");
    return {
      status: "denied",
      reason: "response_withheld",
      rule: null,
      adapter: adapter.name,
      executed: true,
    };
  }
  return { status: "allowed", result, via };
}
