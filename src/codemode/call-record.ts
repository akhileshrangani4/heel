import type { RuleRef } from "../core/call.ts";
import type { AllowedVia, PipelineResult } from "../gateway/pipeline/result.ts";

type CallOutcome =
  | { decision: "allow" | "deny"; rule?: string }
  | { decision: "approved" | "denied" | "ask"; approvalId: string }
  | { decision: "paused" | "error" | "unknown" };

export type CallRecord = { account: string; tool: string; items?: number } & CallOutcome;

export function callOutcome(result: PipelineResult): CallOutcome {
  switch (result.status) {
    case "allowed":
      return allowedOutcome(result.via);
    case "denied":
      if (result.reason === "approval_denied" && result.approvalId !== undefined) {
        return { decision: "denied", approvalId: result.approvalId };
      }
      if (result.reason === "rule") return byRule("deny", result.rule);
      return { decision: "deny" };
    case "pending":
      return { decision: "ask", approvalId: result.approvalId };
    case "expired":
      return { decision: "deny" };
    case "paused":
      return { decision: "paused" };
    case "upstream_error":
      return { decision: "error" };
    case "upstream_outcome_unknown":
      return { decision: "unknown" };
  }
}

function allowedOutcome(via: AllowedVia): CallOutcome {
  switch (via.kind) {
    case "rule":
      return byRule("allow", via.rule);
    case "approval":
      return { decision: "approved", approvalId: via.approvalId };
    case "standing":
    case "watch":
      return { decision: "allow" };
  }
}

function byRule(decision: "allow" | "deny", rule: RuleRef | null): CallOutcome {
  const name = rule?.name ?? null;
  if (name === null) return { decision };
  return { decision, rule: name };
}
