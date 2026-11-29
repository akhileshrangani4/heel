import type { AuditEvent } from "../../core/audit.ts";
import type { Call } from "../../core/call.ts";
import { callHash, UNREPRESENTABLE_ARGS, UNREPRESENTABLE_CALL_HASH } from "../../core/call-hash.ts";
import { appendAudit } from "../../store/audit.ts";
import { sqliteErrorCode } from "../../store/db.ts";
import { errorShape } from "../../util/error-shape.ts";
import type { Failure } from "../../util/result.ts";
import type { PipelineContext } from "./context.ts";
import type { CallRequest } from "./ports.ts";
import type { PipelineResult } from "./result.ts";

/**
 * A run that fails denies its call, or reports an unknown outcome once the
 * request may have reached the upstream.
 */

/** What the run knows so far, so a failure can still be audited. */
export interface Attempt {
  call: Call | null;
  /** `call`'s hash; null when its arguments have no canonical form. */
  hash: string | null;
  /** Set once the request may have left heel. */
  executing: boolean;
}

/**
 * Records the call the run now holds and returns its hash, or the failure
 * when its arguments have none. The hash is cleared first, so a failure
 * audits the call with its own hash or with none, never with the hash of
 * the call before a rewrite.
 */
export function track(
  attempt: Attempt,
  call: Call,
): { ok: true; hash: string } | Failure<"not_canonical"> {
  attempt.call = call;
  attempt.hash = null;
  const hashed = callHash(call);
  if (!hashed.ok) return hashed;
  attempt.hash = hashed.hash;
  return hashed;
}

/** A call whose hash couldn't be taken is recorded with placeholder arguments and hash. */
function recordedCall(call: Call, hash: string | null): { call: Call; callHash: string } {
  if (hash === null) {
    return { call: { ...call, args: UNREPRESENTABLE_ARGS }, callHash: UNREPRESENTABLE_CALL_HASH };
  }
  return { call, callHash: hash };
}

/** What every failure log line says about the run. */
type RunContext = { agentId: string; surface: string; account: string };

function runContext(request: CallRequest): RunContext {
  return { agentId: request.agent.agentId, surface: request.surface, account: request.account };
}

export function failClosed(
  ctx: PipelineContext,
  request: CallRequest,
  attempt: Attempt,
  error: unknown,
): PipelineResult {
  const { log } = ctx.deps;
  const context = { ...runContext(request), error: errorShape(error) };
  if (attempt.executing) {
    log.error(context, "pipeline failed after the call was sent; outcome unknown");
    return { status: "upstream_outcome_unknown" };
  }
  log.error(context, "pipeline failed; the call is denied");
  const alerted = alertOnStoreFailure(ctx, error);
  return denyInternal(ctx, attempt, context, alerted);
}

/**
 * The call's arguments have no canonical form (a non-finite number, a
 * bigint, a lone surrogate), so it has no hash an approval could key: denied
 * as `internal`, and audited with the placeholder arguments and hash. The
 * log never says which value it was, since that is an argument.
 */
export function denyUnrepresentable(
  ctx: PipelineContext,
  request: CallRequest,
  attempt: Attempt,
): PipelineResult {
  const context = runContext(request);
  ctx.deps.log.error(context, "arguments have no canonical form; the call is denied");
  return denyInternal(ctx, attempt, context, false);
}

/** Audits an `internal` deny when the run holds a call; `alerted` once a store alert was raised. */
function denyInternal(
  ctx: PipelineContext,
  attempt: Attempt,
  context: RunContext,
  alerted: boolean,
): PipelineResult {
  const { log } = ctx.deps;
  if (attempt.call === null) {
    log.error(context, "internal deny not audited: the run failed before it held a call");
    return { status: "denied", reason: "internal", rule: null };
  }
  const event: AuditEvent = {
    kind: "deny",
    ...recordedCall(attempt.call, attempt.hash),
    rule: null,
    reason: "internal",
  };
  try {
    appendAudit(ctx.deps.db, event, ctx.now());
  } catch (auditError) {
    log.error(
      { ...context, error: errorShape(auditError) },
      "internal deny not audited: the store refused the row",
    );
    if (!alerted) alertOnStoreFailure(ctx, auditError);
  }
  return { status: "denied", reason: "internal", rule: null };
}

/** Raises `store_unavailable` when SQLite caused the failure; true if it did. */
function alertOnStoreFailure(ctx: PipelineContext, error: unknown): boolean {
  const code = sqliteErrorCode(error);
  if (code === null) return false;
  try {
    ctx.deps.alerts.raise({ kind: "store_unavailable", code });
  } catch (alertError) {
    ctx.deps.log.error({ error: errorShape(alertError) }, "admin alert failed");
  }
  return true;
}
