import { describe, expect, it } from "vitest";
import type { CompiledRule } from "../../src/core/rules/compile.ts";
import { facts, oneRule, ruleSet, run } from "./helpers.ts";

describe("item counts", () => {
  const owner = `
rules:
  - name: run-limit
    match: { action: email.remove, items: { over: 20, per: run } }
    then: ask
  - name: hour-limit
    match: { action: email.remove, items: { over: 100, per: hour } }
    then: ask
  - name: batch-limit
    match: { action: email.remove, items: { over: 500 } }
    then: ask
  - name: removes
    match: { action: email.remove }
    then: allow
`;
  const remove = (items: number, runId?: string) =>
    facts({ action: "email.remove", items, ...(runId === undefined ? {} : { runId }) });
  const counted =
    (run: number, hour: number) =>
    (_rule: CompiledRule, per: "run" | "hour"): number =>
      per === "run" ? run : hour;
  const decidedBy = (evaluation: ReturnType<typeof run>) =>
    evaluation.verdict.rule?.ref.name ?? null;

  it("a count includes the call being checked", () => {
    expect(decidedBy(run(ruleSet({ owner }), remove(1, "r1"), { counted: counted(20, 20) }))).toBe(
      "run-limit",
    );
    expect(decidedBy(run(ruleSet({ owner }), remove(1, "r1"), { counted: counted(19, 19) }))).toBe(
      "removes",
    );
  });

  it("counts items, not calls", () => {
    expect(decidedBy(run(ruleSet({ owner }), remove(21, "r1")))).toBe("run-limit");
  });

  it("a call without a run id never matches a per-run limit, and falls to the hourly one", () => {
    const evaluation = run(ruleSet({ owner }), remove(1), { counted: counted(500, 100) });
    expect(decidedBy(evaluation)).toBe("hour-limit");
  });

  it("a limit without per looks at this call's items alone", () => {
    const set = ruleSet({
      owner: oneRule("{ action: email.remove, items: { over: 500 } }", "ask"),
    });
    const counted = (_rule: CompiledRule, per: "run" | "hour"): number => {
      throw new Error(`unexpected count lookup per ${per}`);
    };
    expect(run(set, remove(501, "r1"), { counted }).verdict.decision).toBe("ask");
    expect(run(set, remove(500, "r1"), { counted }).verdict).toMatchObject({
      decision: "deny",
      reason: "no_rule_matched",
    });
  });

  it("asks the store for the window of the rule being checked", () => {
    const asked: [string | null, string][] = [];
    run(ruleSet({ owner }), remove(1, "r1"), {
      counted: (rule, per) => {
        asked.push([rule.ref.name, per]);
        return 0;
      },
    });
    expect(asked).toEqual([
      ["run-limit", "run"],
      ["hour-limit", "hour"],
    ]);
  });
});
