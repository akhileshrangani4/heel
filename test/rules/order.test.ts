import { describe, expect, it } from "vitest";
import { effectiveDecision, type StandingApprovals } from "../../src/core/rules/evaluate.ts";
import { facts, loadErrors, OWNER, oneRule, ruleSet, run } from "./helpers.ts";

/** A standing-approval lookup that records what it was asked and covers the rules named. */
function standingFor(...ruleNames: string[]): StandingApprovals & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    find(rule) {
      const name = rule.ref.name ?? `#${rule.index}`;
      asked.push(name);
      if (ruleNames.includes(name)) return { id: `sa_${name}` };
      return null;
    },
  };
}

const send = (...recipients: string[]) => facts({ action: "email.send", recipients });

describe("default deny", () => {
  it("I-10: a call that matches no rule is denied", () => {
    const set = ruleSet({ owner: oneRule("{ action: email.send }") });
    const evaluation = run(set, facts({ action: "email.remove" }));
    expect(evaluation.verdict).toEqual({ decision: "deny", rule: null, reason: "no_rule_matched" });
    expect(effectiveDecision(evaluation)).toBe("deny");
  });

  it("I-10: with no rules files at all, every call is denied", () => {
    const evaluation = run(ruleSet({}), facts({ kind: "read" }));
    expect(evaluation.verdict).toMatchObject({ decision: "deny", reason: "no_rule_matched" });
  });

  it("I-10: an owner without a rules file gets org rules alone, then the default deny", () => {
    const set = ruleSet({ org: oneRule("{ action: email.send }", "ask") });
    const evaluation = run(set, facts({ action: "email.remove" }), { owner: "bob" });
    expect(evaluation.verdict).toMatchObject({ decision: "deny", reason: "no_rule_matched" });
  });

  it("denies every call when no valid rule set has loaded since boot", () => {
    const evaluation = run(null, facts({ kind: "read" }));
    expect(evaluation.verdict).toEqual({
      decision: "deny",
      rule: null,
      reason: "rules_unavailable",
    });
  });

  it("applies only the agent owner's file, never another user's", () => {
    const set = ruleSet({ owner: oneRule("{}") });
    expect(run(set, facts(), { owner: OWNER }).verdict.decision).toBe("allow");
    expect(run(set, facts(), { owner: "mallory" }).verdict).toMatchObject({
      decision: "deny",
      reason: "no_rule_matched",
    });
  });
});

describe("first match", () => {
  const narrowFirst = `
rules:
  - name: coworkers
    match: { action: email.send, recipients: { all_domain_in: [company.com] } }
    then: allow
  - name: every-send
    match: { action: email.send }
    then: ask
`;

  it("evaluates the owner's rules top to bottom and stops at the first match", () => {
    const set = ruleSet({ owner: narrowFirst });
    const coworker = run(set, send("a@company.com"));
    expect(coworker.verdict).toMatchObject({ decision: "allow", rule: { index: 1 } });
    const client = run(set, send("ceo@clientco.com"));
    expect(client.verdict).toMatchObject({ decision: "ask", rule: { index: 2 } });
  });

  it("swapping two overlapping rules changes the outcome", () => {
    const broadFirst = `
rules:
  - match: { action: email.send }
    then: ask
  - match: { action: email.send, recipients: { all_domain_in: [company.com] } }
    then: allow
`;
    expect(run(ruleSet({ owner: broadFirst }), send("a@company.com")).verdict).toMatchObject({
      decision: "ask",
      rule: { index: 1 },
    });
  });

  it("carries the deciding rule's name, file and line for audit and the approval page", () => {
    const evaluation = run(ruleSet({ owner: narrowFirst }), send("ceo@clientco.com"));
    if (evaluation.verdict.decision !== "ask") throw new Error("expected ask");
    expect(evaluation.verdict.rule.ref).toEqual({
      name: "every-send",
      file: `rules/${OWNER}.yaml`,
      line: 6,
    });
  });

  it("checks org rules before any owner rule", () => {
    const set = ruleSet({
      org: oneRule("{ action: email.send, recipients: { any_domain_in: [clientco.com] } }", "ask"),
      owner: oneRule("{ action: email.send }", "allow"),
    });
    expect(run(set, send("ceo@clientco.com")).verdict).toMatchObject({
      decision: "ask",
      rule: { layer: "org", index: 1 },
    });
    expect(run(set, send("a@company.com")).verdict).toMatchObject({
      decision: "allow",
      rule: { layer: "owner" },
    });
  });
});

describe("org ceiling", () => {
  it("I-12: an org rule that allows is a load error at its line", () => {
    const org = `
rules:
  - match: { action: email.send }
    then: deny
  - match: { kind: read }
    then: allow
`;
    expect(loadErrors(org, "org")).toEqual(["6: org rules can only deny or ask (I-12)"]);
  });

  it("I-12: an org allow is a load error even as a watch rule", () => {
    const org = "rules:\n  - match: {}\n    then: allow\n    watch: true\n";
    expect(loadErrors(org, "org")).toEqual(["3: org rules can only deny or ask (I-12)"]);
  });

  it("allows deny and ask in org rules, and allow in owner rules", () => {
    expect(loadErrors(oneRule("{}", "deny"), "org")).toEqual([]);
    expect(loadErrors(oneRule("{}", "ask"), "org")).toEqual([]);
    expect(loadErrors(oneRule("{}", "allow"), "owner")).toEqual([]);
  });

  it("I-13: an org deny beats owner allows, standing approvals and both watch modes", () => {
    const set = ruleSet({
      org: oneRule("{ recipients: { any_domain_in: [rival.com] } }", "deny"),
      owner: `
rules:
  - name: watched-allow
    match: { action: email.send }
    then: allow
    watch: true
  - name: sends
    match: { action: email.send }
    then: ask
  - match: {}
    then: allow
`,
    });
    const standing = standingFor("sends");
    const evaluation = run(set, send("spy@rival.com"), { standing, mode: "shadow" });
    expect(evaluation.verdict).toMatchObject({
      decision: "deny",
      reason: "rule",
      rule: { layer: "org" },
    });
    expect(evaluation.relaxed).toBe(false);
    expect(effectiveDecision(evaluation)).toBe("deny");
    expect(standing.asked).toEqual([]);
  });

  it("I-13: an org ask is never satisfied by a standing approval", () => {
    const set = ruleSet({
      org: "rules:\n  - name: org-sends\n    match: { action: email.send }\n    then: ask\n",
    });
    const standing = standingFor("org-sends");
    const evaluation = run(set, send("a@company.com"), { standing });
    expect(evaluation.verdict).toMatchObject({ decision: "ask", rule: { layer: "org" } });
    expect(standing.asked).toEqual([]);
  });
});

describe("standing approvals", () => {
  const owner = `
rules:
  - name: no-rivals
    match: { action: email.send, recipients: { any_domain_in: [rival.com] } }
    then: deny
  - name: sends
    match: { action: email.send }
    then: ask
`;

  it("turn their parent rule's ask into allow", () => {
    const evaluation = run(ruleSet({ owner }), send("bob@vendor.com"), {
      standing: standingFor("sends"),
    });
    expect(evaluation.verdict).toMatchObject({
      decision: "allow",
      rule: { ref: { name: "sends" } },
      standingApprovalId: "sa_sends",
    });
  });

  it("can't get past a deny above their parent rule", () => {
    const standing = standingFor("sends");
    const evaluation = run(ruleSet({ owner }), send("spy@rival.com"), { standing });
    expect(evaluation.verdict).toMatchObject({
      decision: "deny",
      rule: { ref: { name: "no-rivals" } },
    });
    expect(standing.asked).toEqual([]);
  });

  it("are looked up only for the rule that matched and asks", () => {
    const standing = standingFor();
    run(ruleSet({ owner }), send("bob@vendor.com"), { standing });
    expect(standing.asked).toEqual(["sends"]);
    run(ruleSet({ owner }), facts({ action: "email.remove" }), { standing });
    expect(standing.asked).toEqual(["sends"]);
  });
});
