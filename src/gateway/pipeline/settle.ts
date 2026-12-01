import type { Call } from "../../core/call.ts";
import { storedFacts } from "../../core/counts.ts";
import type { CompiledRule } from "../../core/rules/compile.ts";
import type { Evaluation } from "../../core/rules/evaluate.ts";
import type { RuleFacts } from "../../core/rules/facts.ts";
import { appendAudit } from "../../store/audit.ts";
import { reserveCount } from "../../store/counts.ts";
import type { HeelTx } from "../../store/db.ts";
import type { PipelineContext } from "./context.ts";
import type { Decided, DecideInput } from "./decide.ts";
import type { GoverningApproval } from "./ports.ts";
import type { PipelineResult } from "./result.ts";

/**
 * What the rules' verdict comes to inside the decision transaction: the call
 * runs, is denied or asks, with the audit row and count reservation that go with it.
 */

export function settle(
  ctx: PipelineContext,
  tx: HeelTx,
  input: DecideInput,
  evaluation: Evaluation,
  governing: GoverningApproval | null,
  at: Date,
): Decided {
  const { call, hash, facts } = input;
  const { verdict } = evaluation;
  if (evaluation.relaxed && verdict.decision !== "allow") {
    // Shadow or record mode (global watch): record what the rules would
    // have done, then let it run (I-71).
    if (verdict.decision === "ask") {
      appendAudit(
        tx,
        { kind: "would_ask", call, callHash: hash, rule: verdict.rule.ref, mode: evaluation.mode },
        at,
      );
    } else {
      appendAudit(
        tx,
        {
          kind: "would_deny",
          call,
          callHash: hash,
          rule: verdict.rule?.ref ?? null,
          reason: verdict.reason,
          mode: evaluation.mode,
        },
        at,
      );
    }
    reserve(tx, call, facts, at);
    return { kind: "execute", via: { kind: "watch", rule: verdict.rule?.ref ?? null } };
  }
  switch (verdict.decision) {
    case "allow": {
      const { standingApprovalId } = verdict;
      if (
        (standingApprovalId !== null || verdict.grant === true) &&
        governing?.status === "denied"
      ) {
        // A person denied this exact call. A standing approval or an intent
        // grant doesn't overrule them while the denial lasts.
        return deniedByPerson(tx, input, verdict.rule, governing.id, at);
      }
      if (
        standingApprovalId !== null &&
        governing?.status === "approved" &&
        governing.ruleHash === verdict.rule.hash
      ) {
        // Approved as standing: the re-send of the approved call itself runs on
        // its one-time approval, so that approval is used up rather than left
        // to run the same call again if the standing one is revoked (I-54).
        return runApproved(ctx, tx, input, verdict.rule, governing.id, at);
      }
      reserve(tx, call, facts, at);
      appendAudit(
        tx,
        {
          kind: "allow",
          call,
          callHash: hash,
          rule: verdict.rule.ref,
          ...(standingApprovalId !== null && { standingApprovalId }),
        },
        at,
      );
      if (standingApprovalId === null) {
        return { kind: "execute", via: { kind: "rule", rule: verdict.rule.ref } };
      }
      return {
        kind: "execute",
        via: { kind: "standing", rule: verdict.rule.ref, standingApprovalId },
      };
    }
    case "deny": {
      const rule = verdict.rule?.ref ?? null;
      appendAudit(tx, { kind: "deny", call, callHash: hash, rule, reason: verdict.reason }, at);
      return final({ status: "denied", reason: verdict.reason, rule });
    }
    case "ask":
      return ask(ctx, tx, input, verdict.rule, governing, at);
  }
}

/** Executes once (I-54): the approval is consumed in the transaction that reserves its items. */
function runApproved(
  ctx: PipelineContext,
  tx: HeelTx,
  input: DecideInput,
  rule: CompiledRule,
  approvalId: string,
  at: Date,
): Decided {
  const { call, hash, facts } = input;
  ctx.deps.approvals.consume(tx, call.orgId, approvalId, at);
  reserve(tx, call, facts, at);
  appendAudit(tx, { kind: "executed", call, callHash: hash, approvalId, rule: rule.ref }, at);
  return { kind: "execute", via: { kind: "approval", rule: rule.ref, approvalId } };
}

/** A person denied this exact call, and its deny window hasn't ended. */
function deniedByPerson(
  tx: HeelTx,
  input: DecideInput,
  rule: CompiledRule,
  approvalId: string,
  at: Date,
): Decided {
  const { call, hash } = input;
  appendAudit(
    tx,
    { kind: "deny", call, callHash: hash, rule: rule.ref, reason: "approval_denied", approvalId },
    at,
  );
  return final({ status: "denied", reason: "approval_denied", rule: rule.ref, approvalId });
}

/**
 * An ask, given the request that governs this call hash.
 * An approval satisfies only an ask from the rule that created it; when a
 * different ask now matches first, the call needs a new request.
 */
function ask(
  ctx: PipelineContext,
  tx: HeelTx,
  input: DecideInput,
  rule: CompiledRule,
  governing: GoverningApproval | null,
  at: Date,
): Decided {
  const { call, hash } = input;
  if (governing !== null) {
    const approvalId = governing.id;
    switch (governing.status) {
      case "approved":
        if (governing.ruleHash !== rule.hash) break;
        return runApproved(ctx, tx, input, rule, approvalId, at);
      case "pending":
        if (input.noAsk) break;
        // A repeat joins the pending request and notifies no one again (I-51).
        appendAudit(tx, { kind: "ask", call, callHash: hash, rule: rule.ref, approvalId }, at);
        return final({ status: "pending", approvalId, rule: rule.ref });
      case "denied":
        return deniedByPerson(tx, input, rule, approvalId, at);
      case "expired":
        // Its audit row was written when the store settled it (see `decide`).
        return final({ status: "expired", approvalId });
    }
  }
  if (input.noAsk) {
    appendAudit(
      tx,
      { kind: "deny", call, callHash: hash, rule: rule.ref, reason: "approval_needed" },
      at,
    );
    return final({ status: "denied", reason: "approval_needed", rule: rule.ref });
  }
  const approvalId = ctx.deps.approvals.request(
    tx,
    {
      call,
      callHash: hash,
      rule: rule.ref,
      ruleHash: rule.hash,
      origin: rule.layer,
      reason: input.reason,
      client: input.client,
      script: input.script,
    },
    at,
  );
  appendAudit(tx, { kind: "ask", call, callHash: hash, rule: rule.ref, approvalId }, at);
  return {
    kind: "final",
    result: { status: "pending", approvalId, rule: rule.ref },
    requestedApprovalId: approvalId,
  };
}

export function final(result: PipelineResult): Decided {
  return { kind: "final", result };
}

/** Reserves the call's items in the decision transaction (I-24); never refunded. */
function reserve(tx: HeelTx, call: Call, facts: RuleFacts, at: Date): void {
  reserveCount(tx, {
    orgId: call.orgId,
    agentId: call.agentId,
    runId: call.runId ?? null,
    facts: storedFacts(facts),
    items: call.items,
    at,
  });
}
