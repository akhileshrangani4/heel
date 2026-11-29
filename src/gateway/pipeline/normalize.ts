import type { Call } from "../../core/call.ts";
import type { Hiding } from "../../core/hide.ts";
import { isItemCount } from "../../core/items.ts";
import { DeadlineExceededError, withDeadline } from "../../util/deadline.ts";
import { logContext, type PipelineContext } from "./context.ts";
import type { Definition, Normalized } from "./ports.ts";

/** Step 3: normalizing a call through its provider definition, and the contract it must keep. */

const IDENTITY_FIELDS = [
  "orgId",
  "agentId",
  "ownerId",
  "runId",
  "scriptId",
  "surface",
  "account",
  "provider",
] as const satisfies readonly (keyof Call)[];

/**
 * Pure: how a definition's normalized call breaks its contract: identity
 * fields it changed, and `items` when that isn't a positive safe integer.
 * Empty when the call is usable.
 */
export function normalizationViolations(before: Call, after: Call): string[] {
  const violations: string[] = IDENTITY_FIELDS.filter((field) => before[field] !== after[field]);
  if (!isItemCount(after.items)) violations.push("items");
  return violations;
}

/** A definition returned a call that breaks the normalization contract. */
export class NormalizationContractError extends Error {
  readonly violations: readonly string[];

  constructor(violations: readonly string[]) {
    super(`normalized call breaks the contract: ${violations.join(", ")}`);
    this.name = "NormalizationContractError";
    this.violations = violations;
  }
}

export async function normalize(
  ctx: PipelineContext,
  definition: Definition,
  call: Call,
  hide: Hiding,
): Promise<Normalized> {
  try {
    return await withDeadline(ctx.timeouts.upstreamMs, (signal) =>
      definition.normalize(call, { signal, hide }),
    );
  } catch (error) {
    if (!(error instanceof DeadlineExceededError)) throw error;
    ctx.deps.log.warn(logContext(call), "normalizing read timed out; the call is denied");
    return { ok: false, reason: "lookup_unavailable" };
  }
}
