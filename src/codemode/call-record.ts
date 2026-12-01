import type { AllowedVia, PipelineResult } from "../gateway/pipeline/result.ts";

/**
 * One call a code-mode script made, as `run_code` reports it in `calls`.
 * `decision` says who decided, so an agent can tell its owner "your rule let
 * this run" from "you approved this":
 *
 * - `allow`: it ran without asking anyone now: a rule allowed it (`rule` names
 *   it, when it has a name), or a standing approval, a grant or watch mode let it;
 * - `approved`: it asked, and the owner approved it (`approvalId`);
 * - `deny`: a rule (`rule`) or heel itself denied it, or its approval expired;
 * - `denied`: it asked, and the owner denied it (`approvalId`);
 * - `ask`: it is waiting for the owner (`approvalId`);
 * - `paused`, `error` (the upstream answered with an error), `unknown` (heel
 *   doesn't know whether it took effect).
 */
export interface CallRecord {
  account: string;
  tool: string;
  decision: "allow" | "approved" | "deny" | "denied" | "ask" | "paused" | "error" | "unknown";
  /** The name of the rule that allowed or denied the call, when one did and it has a name. */
  rule?: string;
  /** The approval request the owner decided, or that waits for them. */
  approvalId?: string;
  items?: number;
}

/** What a call's outcome adds to its record: the decision and who made it. */
export type CallOutcome = Pick<CallRecord, "decision" | "rule" | "approvalId">;

function named(decision: "allow" | "deny", name: string | null | undefined): CallOutcome {
  if (name === null || name === undefined) return { decision };
  return { decision, rule: name };
}

/** Pure: how an executed call got through, as a record's outcome. */
export function allowedOutcome(via: AllowedVia): CallOutcome {
  switch (via.kind) {
    case "approval":
      return { decision: "approved", approvalId: via.approvalId };
    case "rule":
      // A standing approval lets a rule that asks run; the rule didn't allow it.
      if (via.standingApprovalId !== null) return { decision: "allow" };
      return named("allow", via.rule.name);
    case "watch":
      // Watch mode let a would-be deny or ask run: no rule allowed it.
      return { decision: "allow" };
  }
}

/** Pure: a denied call as a record's outcome. The owner's denial is `denied`; any other is `deny`. */
export function deniedOutcome(result: Extract<PipelineResult, { status: "denied" }>): CallOutcome {
  if (result.reason === "approval_denied" && result.approvalId !== undefined) {
    return { decision: "denied", approvalId: result.approvalId };
  }
  if (result.reason === "rule") return named("deny", result.rule?.name);
  return { decision: "deny" };
}
