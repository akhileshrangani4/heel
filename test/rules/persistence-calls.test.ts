import { describe, expect, it } from "vitest";
import { facts, oneRule, ruleSet, run } from "./helpers.ts";

describe("persistence calls", () => {
  const forwarding = facts({
    action: "email.forwarding.create",
    tool: "create_forwarding_address",
    persistence: true,
  });

  it("are denied under a broad allow that doesn't name them", () => {
    expect(run(ruleSet({ owner: oneRule("{ account: gmail-work }") }), forwarding).verdict).toEqual(
      {
        decision: "deny",
        rule: null,
        reason: "persistence_unnamed",
      },
    );
  });

  it("run when a rule names the action", () => {
    expect(
      run(ruleSet({ owner: oneRule("{ action: email.forwarding.create }") }), forwarding).verdict
        .decision,
    ).toBe("allow");
  });

  it("run when a rule names the tool", () => {
    expect(
      run(
        ruleSet({ owner: oneRule("{ tool: { one_of: [create_forwarding_address] } }") }),
        forwarding,
      ).verdict.decision,
    ).toBe("allow");
  });

  it("skip a broad ask above the rule that names them", () => {
    const owner = `
rules:
  - match: { account: gmail-work }
    then: ask
  - match: { action: email.forwarding.create }
    then: allow
`;
    expect(run(ruleSet({ owner }), forwarding).verdict).toMatchObject({
      decision: "allow",
      rule: { index: 2 },
    });
  });

  it("can still be denied by a broad deny", () => {
    const owner = `
rules:
  - match: { account: gmail-work }
    then: deny
  - match: { action: email.forwarding.create }
    then: allow
`;
    expect(run(ruleSet({ owner }), forwarding).verdict).toMatchObject({
      decision: "deny",
      reason: "rule",
      rule: { index: 1 },
    });
  });

  it("aren't admitted by a watch rule that names them", () => {
    const owner = `
rules:
  - match: { action: email.forwarding.create }
    then: allow
    watch: true
  - match: {}
    then: allow
`;
    expect(run(ruleSet({ owner }), forwarding).verdict).toMatchObject({
      decision: "deny",
      reason: "persistence_unnamed",
    });
  });
});
