import { describe, expect, it } from "vitest";
import { callHash } from "../../src/core/call-hash.ts";
import { oneRule, pipelineHarness } from "../helpers/pipeline.ts";
import { SEND } from "./helpers.ts";

describe("asks and approvals (D4b's store faked in memory)", () => {
  const ASK_SENDS = oneRule("{ action: email.send }", "ask");

  it("I-51: re-sending the identical call while pending returns the same id and notifies once", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });

    const first = await h.call({
      args: { action: "email.send", recipients: ["bob@vendor.com"], subject: "Q3" },
    });
    // Same call, keys in another order.
    const again = await h.call({
      args: { subject: "Q3", recipients: ["bob@vendor.com"], action: "email.send" },
    });

    expect(first).toMatchObject({ status: "pending" });
    expect(again).toEqual(first);
    expect(h.approvals.rows).toHaveLength(1);
    expect(h.notified).toHaveLength(1);
    expect(h.audit().map((row) => [row.kind, row.approvalId])).toEqual([
      ["ask", h.approvals.rows[0]?.id],
      ["ask", h.approvals.rows[0]?.id],
    ]);
  });

  it("I-52: a call that differs in any argument, account or tool is a separate request", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const base = { action: "email.send", recipients: ["bob@vendor.com"], subject: "Q3" };

    const ids = [
      await h.call({ args: base }),
      await h.call({ args: { ...base, subject: "Q4" } }),
      await h.call({ args: { ...base, recipients: ["bob@vendor.com", "eve@vendor.com"] } }),
      await h.call({ account: "gmail-personal", args: base }),
      await h.call({ tool: "reply", args: base }),
    ].map((result) => {
      if (result.status === "pending") return result.approvalId;
      return result.status;
    });

    expect(new Set(ids).size).toBe(5);
    expect(h.notified).toEqual(ids);
  });

  it("I-52: explicit null arguments are a different call from absent ones, each audited as hashed", async () => {
    const h = pipelineHarness({ owner: oneRule("{}", "ask") });

    const absent = await h.call({ tool: "list_labels" });
    const empty = await h.call({ tool: "list_labels", args: {} });
    const nulled = await h.call({ tool: "list_labels", args: null });

    expect(empty).toEqual(absent);
    expect(nulled.status).toBe("pending");
    expect(nulled).not.toEqual(absent);
    const rows = h.audit();
    expect(rows.map((row) => row.args)).toEqual([{}, {}, null]);
    for (const row of rows) {
      expect(
        callHash({ agentId: row.agentId, account: row.account, tool: row.tool, args: row.args }),
      ).toEqual({ ok: true, hash: row.callHash });
    }
  });

  it("joins the pending request from a new run, and keeps another agent's call separate", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const other = h.addAgent("ci-bot");

    const first = await h.call({ args: SEND, runId: "run-1" });
    const nextRun = await h.call({ args: SEND, runId: "run-2" });
    const otherAgent = await h.call({ agent: other, args: SEND, runId: "run-1" });

    expect(nextRun).toEqual(first);
    expect(otherAgent.status).toBe("pending");
    expect(otherAgent).not.toEqual(first);
  });

  it("runs an approved call once when it's re-sent, after checking the rules again", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const asked = await h.call({ args: SEND });
    if (asked.status !== "pending") throw new Error("expected pending");
    h.approvals.set(asked.approvalId, "approved");

    const rerun = await h.call({ args: SEND });
    const afterwards = await h.call({ args: SEND });

    expect(rerun).toMatchObject({
      status: "allowed",
      via: { kind: "approval", approvalId: asked.approvalId },
    });
    expect(h.provider.executed).toHaveLength(1);
    expect(h.approvals.get(asked.approvalId).status).toBe("executed");
    // Once executed, the identical call is a new call.
    expect(afterwards.status).toBe("pending");
    expect(afterwards).not.toMatchObject({ approvalId: asked.approvalId });
    expect(h.audit().map((row) => row.kind)).toEqual(["ask", "executed", "ask"]);
    expect(h.counts()).toHaveLength(1);
  });

  it("doesn't let an approval satisfy an ask from a rule that has since changed", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const asked = await h.call({ args: SEND });
    if (asked.status !== "pending") throw new Error("expected pending");
    h.approvals.set(asked.approvalId, "approved");
    h.setRules({ owner: oneRule("{ action: email.send, recipients: { max: 5 } }", "ask") });

    const rerun = await h.call({ args: SEND });

    expect(rerun.status).toBe("pending");
    expect(rerun).not.toMatchObject({ approvalId: asked.approvalId });
    expect(h.approvals.get(asked.approvalId).status).toBe("approved");
    expect(h.provider.executed).toEqual([]);
  });

  it("denies an approved call that a deny above its rule now matches, leaving the approval unused", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const asked = await h.call({ args: SEND });
    if (asked.status !== "pending") throw new Error("expected pending");
    h.approvals.set(asked.approvalId, "approved");
    h.setRules({
      owner: `rules:
  - match: { recipients: { any_domain_in: [vendor.com] } }
    then: deny
  - match: { action: email.send }
    then: ask
`,
    });

    const rerun = await h.call({ args: SEND });

    expect(rerun).toMatchObject({ status: "denied", reason: "rule" });
    expect(h.approvals.get(asked.approvalId).status).toBe("approved");
    expect(h.provider.executed).toEqual([]);
  });

  it("answers a denied request with denied and its id, and an expired one with expired", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const asked = await h.call({ args: SEND });
    if (asked.status !== "pending") throw new Error("expected pending");

    h.approvals.set(asked.approvalId, "denied");
    expect(await h.call({ args: SEND })).toEqual({
      status: "denied",
      reason: "approval_denied",
      rule: asked.rule,
      approvalId: asked.approvalId,
    });

    h.approvals.set(asked.approvalId, "expired");
    expect(await h.call({ args: SEND })).toEqual({
      status: "expired",
      approvalId: asked.approvalId,
    });
    expect(h.notified).toEqual([asked.approvalId]);
    expect(h.provider.executed).toEqual([]);
  });

  it("refuses an approved call while it's paused", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    const asked = await h.call({ args: SEND });
    if (asked.status !== "pending") throw new Error("expected pending");
    h.approvals.set(asked.approvalId, "approved");
    h.pauses.paused.providers.add("gmail");

    expect(await h.call({ args: SEND })).toEqual({ status: "paused", scope: "provider" });
    expect(h.approvals.get(asked.approvalId).status).toBe("approved");
    expect(h.provider.executed).toEqual([]);
  });

  it("keeps a request pending when notifying fails, and logs it", async () => {
    const h = pipelineHarness({ owner: ASK_SENDS });
    h.notified.push = () => {
      throw new Error("SMTP refused");
    };

    const result = await h.call({ args: SEND });

    expect(result.status).toBe("pending");
    expect(h.logs()).toContain("approval notification failed");
  });
});
