import { describe, expect, it } from "vitest";
import { allowedOutcome, deniedOutcome } from "../../src/codemode/call-record.ts";

/**
 * #392: a code-mode call record says who decided the call, so an agent can
 * tell "your rule let this run" from "you approved this".
 */

const named = { name: "reads", file: "/heel/rules/owner.yaml", line: 2 };
const unnamed = { name: null, file: "/heel/rules/owner.yaml", line: 5 };

describe("a call record's decision (#392)", () => {
  it("is allow with the rule's name when a rule let it run", () => {
    expect(allowedOutcome({ kind: "rule", rule: named, standingApprovalId: null })).toEqual({
      decision: "allow",
      rule: "reads",
    });
    expect(allowedOutcome({ kind: "rule", rule: unnamed, standingApprovalId: null })).toEqual({
      decision: "allow",
    });
  });

  it("is approved with the approval id when the owner approved it", () => {
    expect(allowedOutcome({ kind: "approval", rule: named, approvalId: "apr_1" })).toEqual({
      decision: "approved",
      approvalId: "apr_1",
    });
  });

  it("names no rule when a standing approval or watch mode let it run", () => {
    expect(allowedOutcome({ kind: "rule", rule: named, standingApprovalId: "sta_1" })).toEqual({
      decision: "allow",
    });
    expect(allowedOutcome({ kind: "watch", rule: named })).toEqual({ decision: "allow" });
  });

  it("is denied with the approval id when the owner denied it", () => {
    expect(
      deniedOutcome({
        status: "denied",
        reason: "approval_denied",
        rule: named,
        approvalId: "apr_2",
      }),
    ).toEqual({ decision: "denied", approvalId: "apr_2" });
  });

  it("is deny, naming a rule only when a rule denied it", () => {
    expect(deniedOutcome({ status: "denied", reason: "rule", rule: named })).toEqual({
      decision: "deny",
      rule: "reads",
    });
    expect(deniedOutcome({ status: "denied", reason: "no_rule_matched", rule: null })).toEqual({
      decision: "deny",
    });
    expect(deniedOutcome({ status: "denied", reason: "internal", rule: named })).toEqual({
      decision: "deny",
    });
  });
});
