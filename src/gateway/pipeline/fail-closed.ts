import type { AuditEvent } from "../../core/audit.ts";
import type { Call } from "../../core/call.ts";
import { callHash, UNREPRESENTABLE_ARGS, UNREPRESENTABLE_CALL_HASH } from "../../core/call-hash.ts";
import { appendAudit } from "../../store/audit.ts";
import { sqliteErrorCode } from "../../store/db.ts";
import { errorShape } from "../../util/error-shape.ts";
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
 * Records the call the run now holds and returns its hash. The hash is
 * cleared first, so a failure audits the call with its own hash or with
 * none, never with the hash of the call before a rewrite.
 */
export function track(attempt: Attempt, call: Call): string {
  attempt.call = call;
  attempt.hash = null;
  const hash = callHash(call);
  attempt.hash = hash;
  return hash;
}

/** A call whose hash couldn't be taken is recorded with placeholder arguments and hash. */
function recordedCall(call: Call, hash: string | null): { call: Call; callHash: string } {
  if (hash === null) {
    return { call: { ...call, args: UNREPRESENTABLE_ARGS }, callHash: UNREPRESENTABLE_CALL_HASH };
  }
  return { call, callHash: hash };
}

export function failClosed(
  ctx: PipelineContext,
  request: CallRequest,
  attempt: Attempt,
  error: unknown,
): PipelineResult {
  const { log } = ctx.deps;
  const context = {
    agentId: request.agent.agentId,
    surface: request.surface,
    account: request.account,
    error: errorShape(error),
  };
  if (attempt.executing) {
    log.error(context, "pipeline failed after the call was sent; outcome unknown");
    return { status: "upstream_outcome_unknown" };
  }
  log.error(context, "pipeline failed; the call is denied");
  const alerted = alertOnStoreFailure(ctx, error);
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
