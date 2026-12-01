import { describe, expect, it } from "vitest";
import { callOutcome } from "../../src/codemode/call-record.ts";
import type { AllowedVia } from "../../src/gateway/pipeline/result.ts";

const named = { name: "reads", file: "/heel/rules/owner.yaml", line: 2 };
const unnamed = { name: null, file: "/heel/rules/owner.yaml", line: 5 };
const allowedVia = (via: AllowedVia) => callOutcome({ status: "allowed", result: null, via });

describe("who a call record says decided the call (#392)", () => {
  it("is allow with the rule's name when a rule let it run", () => {
    expect(allowedVia({ kind: "rule", rule: named })).toEqual({ decision: "allow", rule: "reads" });
    expect(allowedVia({ kind: "rule", rule: unnamed })).toEqual({ decision: "allow" });
  });

  it("names no rule when a standing approval or watch mode let it run", () => {
    expect(allowedVia({ kind: "standing", rule: named, standingApprovalId: "sta_1" })).toEqual({
      decision: "allow",
    });
    expect(allowedVia({ kind: "watch", rule: named })).toEqual({ decision: "allow" });
  });

  it("is approved or denied, with the approval id, when the owner decided it", () => {
    expect(allowedVia({ kind: "approval", rule: named, approvalId: "apr_1" })).toEqual({
      decision: "approved",
      approvalId: "apr_1",
    });
    expect(
      callOutcome({
        status: "denied",
        reason: "approval_denied",
        rule: named,
        approvalId: "apr_2",
      }),
    ).toEqual({ decision: "denied", approvalId: "apr_2" });
  });

  it("is deny, naming a rule only when a rule denied it", () => {
    expect(callOutcome({ status: "denied", reason: "rule", rule: named })).toEqual({
      decision: "deny",
      rule: "reads",
    });
    expect(callOutcome({ status: "denied", reason: "no_rule_matched", rule: null })).toEqual({
      decision: "deny",
    });
    expect(callOutcome({ status: "denied", reason: "internal", rule: named })).toEqual({
      decision: "deny",
    });
    expect(callOutcome({ status: "expired", approvalId: "apr_3" })).toEqual({ decision: "deny" });
  });
});
