import { describe, expect, it } from "vitest";
import type { CompiledRule, StateCheck } from "../../src/core/rules/compile.ts";
import type { StateOutcome } from "../../src/core/rules/evaluate.ts";
import { facts, loadErrors, oneRule, ruleSet, run } from "./helpers.ts";

describe("state checks", () => {
  const owner = `
rules:
  - name: merge-green
    match: { action: github.merge, repo: { one_of: [acme/web] }, checks: passing }
    then: allow
  - name: merge-ask
    match: { action: github.merge }
    then: ask
  - match: {}
    then: allow
`;
  const merge = (repo: string) => facts({ account: "github", action: "github.merge", repo });

  function lookups(result: StateOutcome) {
    const calls: { check: StateCheck; rule: string | null }[] = [];
    return {
      calls,
      state: (check: StateCheck, rule: CompiledRule) => {
        calls.push({ check, rule: rule.ref.name });
        return result;
      },
    };
  }

  it("pass lets the rule decide", () => {
    const { state, calls } = lookups("pass");
    expect(run(ruleSet({ owner }), merge("acme/web"), { state }).verdict).toMatchObject({
      decision: "allow",
      rule: { ref: { name: "merge-green" } },
    });
    expect(calls).toEqual([{ check: "checks", rule: "merge-green" }]);
  });

  it("fail makes the rule not match, so evaluation goes on", () => {
    const { state } = lookups("fail");
    expect(run(ruleSet({ owner }), merge("acme/web"), { state }).verdict).toMatchObject({
      decision: "ask",
      rule: { ref: { name: "merge-ask" } },
    });
  });

  it("a failed lookup denies the call instead of falling through to a broader rule", () => {
    const { state } = lookups("unavailable");
    expect(run(ruleSet({ owner }), merge("acme/web"), { state }).verdict).toMatchObject({
      decision: "deny",
      reason: "state_check_unavailable",
      rule: { ref: { name: "merge-green" } },
    });
  });

  it("runs only for a rule whose plain conditions already match", () => {
    const { state, calls } = lookups("pass");
    run(ruleSet({ owner }), merge("acme/docs"), { state });
    expect(calls).toEqual([]);
  });

  it("I-23: a state check on a service with no built-in definition is a load error", () => {
    expect(
      loadErrors(oneRule("{ provider: notion, action: github.merge, checks: passing }"), "owner"),
    ).toEqual(["2: checks is a state check heel has only on github, cli:gh (I-23)"]);
    expect(
      loadErrors(
        oneRule("{ action: linear.comment, recipients: { all_in_thread: true } }"),
        "owner",
      ),
    ).toEqual([
      "2: all_in_thread is a state check heel has only for action email.send; name that action in this rule (I-23)",
    ]);
  });

  it("I-23: a state check on a rule that doesn't pin the service is a load error", () => {
    expect(loadErrors(oneRule("{ tool: merge_pull_request, checks: passing }"), "owner")).toEqual([
      "2: checks is a state check heel has only for action github.merge, github.workflow.merge; name that action in this rule (I-23)",
    ]);
    expect(
      loadErrors(oneRule('{ action: { matches: "github\\\\..*" }, checks: passing }'), "owner"),
    ).toEqual([
      "2: checks is a state check heel has only for action github.merge, github.workflow.merge; name that action in this rule (I-23)",
    ]);
    expect(
      loadErrors(
        oneRule(
          "{ action: { one_of: [email.send, slack.post] }, recipients: { all_in_thread: true } }",
        ),
        "owner",
      ),
    ).toHaveLength(1);
  });

  it("loads state checks pinned to the services that have them", () => {
    expect(
      loadErrors(oneRule("{ action: github.merge, provider: github, checks: passing }"), "owner"),
    ).toEqual([]);
    expect(
      loadErrors(
        oneRule(
          "{ action: email.send, provider: { one_of: [gmail, outlook] }, recipients: { all_in_thread: true } }",
        ),
        "owner",
      ),
    ).toEqual([]);
  });
});
