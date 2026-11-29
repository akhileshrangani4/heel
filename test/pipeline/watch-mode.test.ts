import { describe, expect, it } from "vitest";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";
import { SEND } from "./helpers.ts";

describe("watch mode", () => {
  it("I-71: global watch lets a would-be deny run, records it, and counts it", async () => {
    const h = pipelineHarness({ owner: oneRule("{ action: email.remove }"), watch: true });

    const result = await h.call({ args: SEND });

    expect(result).toMatchObject({ status: "allowed", via: { kind: "watch", rule: null } });
    expect(h.audit().map((row) => [row.kind, row.reason])).toEqual([
      ["would_deny", "no_rule_matched"],
    ]);
    expect(h.counts()).toHaveLength(1);
  });

  it("I-71: global watch creates no pending request and notifies no one for a would-be ask", async () => {
    const h = pipelineHarness({ owner: oneRule("{ action: email.send }", "ask"), watch: true });

    const result = await h.call({ args: SEND });

    expect(result.status).toBe("allowed");
    expect(h.approvals.rows).toEqual([]);
    expect(h.notified).toEqual([]);
    expect(h.audit().map((row) => row.kind)).toEqual(["would_ask"]);
  });

  it("I-71: global watch never relaxes an org deny", async () => {
    const h = pipelineHarness({
      org: oneRule("{ action: email.send }", "deny"),
      owner: oneRule("{}"),
      watch: true,
    });

    expect(await h.call({ args: SEND })).toMatchObject({ status: "denied", reason: "rule" });
    expect(h.provider.executed).toEqual([]);
  });

  it("I-72: a watch: true rule logs what it would decide and the next rule decides", async () => {
    const h = pipelineHarness({
      owner: `rules:
  - match: { action: email.send }
    then: deny
    watch: true
  - match: { action: email.send }
    then: allow
`,
    });

    const result = await h.call({ args: SEND });

    expect(result.status).toBe("allowed");
    expect(h.audit().map((row) => row.kind)).toEqual(["would_deny", "allow"]);
  });
});
