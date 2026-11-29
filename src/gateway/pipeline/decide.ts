import type { AdapterOutcome } from "../../core/adapters.ts";
import type { AuditEvent } from "../../core/audit.ts";
import type { Call } from "../../core/call.ts";
import { type CountEvent, sumMatching } from "../../core/counts.ts";
import { type Mode, strictest } from "../../core/modes.ts";
import type { StateCheck } from "../../core/rules/compile.ts";
import {
  type EvalContext,
  evaluate,
  type RuleSet,
  type StateOutcome,
  type WatchedRule,
} from "../../core/rules/evaluate.ts";
import type { RuleFacts } from "../../core/rules/facts.ts";
import { accountApproverIds } from "../../store/account-access.ts";
import { appendAudit } from "../../store/audit.ts";
import { readCountWindow } from "../../store/counts.ts";
import type { HeelTx } from "../../store/db.ts";
import { findAccount } from "../../store/directory.ts";
import { liveGrants } from "../../store/grants.ts";
import { modeFor } from "../../store/modes.ts";
import type { PauseTarget } from "../../store/pauses.ts";
import { withDeadline } from "../../util/deadline.ts";
import { errorShape } from "../../util/error-shape.ts";
import { AdaptersNeeded, adapterVerdict, consultAdapters } from "./adapters.ts";
import { logContext, type PipelineContext } from "./context.ts";
import type { ApprovalScript, Definition } from "./ports.ts";
import type { AllowedVia, PipelineResult } from "./result.ts";
import { final, settle } from "./settle.ts";

/**
 * Steps 5 to 7: the decision, made in one `BEGIN IMMEDIATE` transaction and
 * started again, outside it, for each state check or adapter answer it needs.
 */

/** Pure: the pause scopes a call falls under, as the pause store matches them. */
export function pauseTarget(call: Call): PauseTarget {
  return {
    orgId: call.orgId,
    agentId: call.agentId,
    ownerId: call.ownerId,
    account: call.account,
    provider: call.provider,
  };
}

/**
 * Thrown out of the decision transaction when the evaluator needs a state
 * check heel hasn't read yet. The transaction rolls back (it has written
 * nothing at that point), the lookup runs outside it, and the decision
 * starts again with fresh counts. Each restart adds one cached result, so
 * this ends after at most one restart per state check.
 */
class StateNeeded extends Error {
  readonly check: StateCheck;

  constructor(check: StateCheck) {
    super(`state check ${check} is not resolved yet`);
    this.name = "StateNeeded";
    this.check = check;
  }
}

export interface DecideInput {
  call: Call;
  hash: string;
  facts: RuleFacts;
  set: RuleSet;
  /** The agent owner's user name: their rules file applies. */
  owner: string;
  /** State check results for this call only; never cached across calls. */
  states: Map<StateCheck, StateOutcome>;
  /**
   * The adapters' answers for this call, keyed by the outcome they were asked
   * about. A restart that lands on a different rule or outcome asks again.
   */
  adapters: Map<string, AdapterOutcome[]>;
  /** The agent's reason, stored on a new request only (CallRequest.reason). */
  reason: string | null;
  /** The agent's MCP client, stored on a new request only. */
  client: string | null;
  /** The script the call came from, stored on a new request only (CallRequest.script). */
  script: ApprovalScript | null;
  /** An ask opens no request; without an approval already given, it's denied (CallRequest.noAsk). */
  noAsk: boolean;
}

export type Decided =
  | { kind: "final"; result: PipelineResult; requestedApprovalId?: string }
  | { kind: "execute"; via: AllowedVia };

export async function decideWithState(
  ctx: PipelineContext,
  definition: Definition,
  input: DecideInput,
): Promise<Decided> {
  try {
    return decide(ctx, input);
  } catch (error) {
    if (error instanceof StateNeeded && !input.states.has(error.check)) {
      input.states.set(error.check, await stateCheck(ctx, definition, error.check, input.call));
      return decideWithState(ctx, definition, input);
    }
    if (error instanceof AdaptersNeeded && !input.adapters.has(error.key)) {
      input.adapters.set(error.key, await consultAdapters(ctx, input, error.input));
      return decideWithState(ctx, definition, input);
    }
    throw error;
  }
}

async function stateCheck(
  ctx: PipelineContext,
  definition: Definition,
  check: StateCheck,
  call: Call,
): Promise<StateOutcome> {
  ctx.trace("state");
  const { log } = ctx.deps;
  if (definition.stateCheck === undefined) {
    log.warn({ ...logContext(call), check }, "provider has no state checks; the call is denied");
    return "unavailable";
  }
  const lookup = definition.stateCheck.bind(definition);
  // Anything but a pass or a fail is unavailable, never read as "fail": that
  // would let a broader rule below match.
  let outcome: unknown;
  try {
    outcome = await withDeadline(ctx.timeouts.stateCheckMs, (signal) =>
      lookup(check, call, signal),
    );
  } catch (error) {
    log.warn(
      { ...logContext(call), check, error: errorShape(error) },
      "state check unavailable; the call is denied",
    );
    return "unavailable";
  }
  if (outcome === "pass" || outcome === "fail") return outcome;
  log.warn(
    { ...logContext(call), check },
    "state check answered neither pass nor fail; the call is denied",
  );
  return "unavailable";
}

/** `heel serve --watch`: the mode is `shadow` wherever no mode is stored. */
function fallbackMode(watch: boolean): Mode {
  if (watch) return "shadow";
  return "enforce";
}

/** On someone else's account, who approves there; null on the agent owner's own. */
function grantSigners(tx: HeelTx, call: Call, accountOwner: string): string[] | null {
  if (accountOwner === call.ownerId) return null;
  return accountApproverIds(tx, call.orgId, call.account, call.repo);
}

/** Steps 5–7 in one `BEGIN IMMEDIATE` transaction, so parallel calls can't both fit a limit. */
function decide(ctx: PipelineContext, input: DecideInput): Decided {
  const { approvals, pauses } = ctx.deps;
  return ctx.deps.db.transaction(
    (tx) => {
      const at = ctx.now();
      const { call, hash } = input;
      ctx.trace("pause");
      const scope = pauses.find(tx, pauseTarget(call));
      if (scope !== null) {
        appendAudit(tx, { kind: "paused", call, callHash: hash, pauseScope: scope }, at);
        return final({ status: "paused", scope });
      }
      ctx.trace("approval");
      const governing = approvals.governing(tx, call.orgId, hash, at);
      if (governing?.status === "expired") {
        // The store settled this request as expired just now. Record that
        // whatever the rules decide below, so the transition is audited (I-55, I-73).
        appendAudit(tx, { kind: "expired", call, callHash: hash, approvalId: governing.id }, at);
      }
      ctx.trace("decide");
      // Read once per call, beside the pause check, so a switch applies
      // from the next call on.
      const fallback = fallbackMode(ctx.deps.watch);
      // On a shared account, the account owner's rollout mode counts too, strictest wins:
      // a sharee in shadow or record mode can't make the owner's account run unchecked.
      const accountOwner = findAccount(tx, call.orgId, call.account)?.ownerId ?? call.ownerId;
      const modes = [modeFor(tx, call.orgId, call.ownerId, fallback)];
      if (accountOwner !== call.ownerId)
        modes.push(modeFor(tx, call.orgId, accountOwner, fallback));
      const mode = strictest(modes, fallback);
      // Live intent grants for this agent, compiled once each. A grant stands in for an
      // approval, so on someone else's account it counts only when its signer approves that account.
      const approvers = grantSigners(tx, call, accountOwner);
      const grants = liveGrants(tx, call.orgId, call.agentId, at).flatMap((row) => {
        if (approvers !== null && !approvers.includes(row.createdBy)) return [];
        const compiled = ctx.grantRule(row);
        if (compiled === null) return [];
        return [compiled];
      });
      const evaluation = evaluate(input.set, {
        owner: input.owner,
        facts: input.facts,
        mode,
        grants,
        state: (check) => {
          const outcome = input.states.get(check);
          if (outcome === undefined) throw new StateNeeded(check);
          return outcome;
        },
        counted: countReader(tx, call, at, () => ctx.trace("counts")),
        standing: approvals.standing(tx, call, hash, at),
      });
      for (const watched of evaluation.watched) {
        appendAudit(tx, watchedEvent(call, hash, watched), at);
      }
      return (
        adapterVerdict(ctx, tx, input, evaluation, at) ??
        settle(ctx, tx, input, evaluation, governing, at)
      );
    },
    { behavior: "immediate" },
  );
}

function watchedEvent(call: Call, hash: string, watched: WatchedRule): AuditEvent {
  const rule = watched.rule.ref;
  switch (watched.wouldDecide) {
    case "allow":
      return { kind: "would_allow", call, callHash: hash, rule };
    case "ask":
      return { kind: "would_ask", call, callHash: hash, rule };
    case "deny":
      return { kind: "would_deny", call, callHash: hash, rule, reason: "rule" };
  }
}

/** The evaluator's `counted`: reads each window at most once per decision. */
function countReader(tx: HeelTx, call: Call, at: Date, onRead: () => void): EvalContext["counted"] {
  const windows = new Map<"run" | "hour", CountEvent[]>();
  const read = (per: "run" | "hour"): CountEvent[] => {
    const cached = windows.get(per);
    if (cached !== undefined) return cached;
    onRead();
    let events: CountEvent[];
    if (per === "hour") {
      events = readCountWindow(tx, call, { per: "hour" }, at);
    } else {
      // The evaluator never asks for a run count without a run id (I-26).
      if (call.runId === undefined) throw new Error("a per-run count needs a run id");
      events = readCountWindow(tx, call, { per: "run", runId: call.runId }, at);
    }
    windows.set(per, events);
    return events;
  };
  return (rule, per) => sumMatching(rule, read(per));
}
