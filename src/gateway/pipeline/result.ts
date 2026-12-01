import type { AccountNeed } from "../../core/account-needs.ts";
import type { AdapterDenyReason } from "../../core/adapters.ts";
import type { PauseScope, RuleRef } from "../../core/call.ts";
import type { DenyReason } from "../../core/rules/evaluate.ts";
import type { HardDenyReason } from "./ports.ts";

/** What a run of the pipeline answers: how a call got through, or why it didn't. */

/** Why the pipeline denied a call, beyond the evaluator's reasons. */
export type PipelineDenyReason =
  | DenyReason
  | HardDenyReason
  /** Anything that went wrong between receiving the call and executing it. */
  | "internal"
  /** The rule asks, and the call was made where it can't wait for approval (CallRequest.noAsk). */
  | "approval_needed"
  /** The account doesn't exist, or the agent's owner may not use it. */
  | "account_unavailable"
  /** The account isn't active: it needs a first sign-in, or a reconnect. */
  | AccountNeed
  /** heel has no definition for the account's provider. */
  | "provider_unavailable"
  /** A person denied this exact call and its TTL hasn't run out. */
  | "approval_denied"
  /** The upstream response couldn't be parsed on a surface whose shape heel knows. */
  | "response_unparseable"
  /** A decision adapter denied the call, or couldn't answer. */
  | AdapterDenyReason
  /** The call ran, and a response adapter kept its result from the agent. */
  | "response_withheld";

/** How an executed call got through. */
export type AllowedVia =
  | { kind: "rule"; rule: RuleRef }
  /** A standing approval turned the rule's ask into allow (I-15). */
  | { kind: "standing"; rule: RuleRef; standingApprovalId: string }
  | { kind: "approval"; rule: RuleRef; approvalId: string }
  /** Global watch let a would-be deny or ask run (I-71). */
  | { kind: "watch"; rule: RuleRef | null };

export type PipelineResult =
  | { status: "allowed"; result: unknown; via: AllowedVia }
  | { status: "pending"; approvalId: string; rule: RuleRef }
  | {
      status: "denied";
      reason: PipelineDenyReason;
      rule: RuleRef | null;
      approvalId?: string;
      /** The adapter that denied the call or withheld its result. */
      adapter?: string;
      /** The call ran upstream; only its result was withheld (hiding or a response adapter). */
      executed?: true;
      /** A definition's explanation of a hard deny, passed to the agent as is. */
      detail?: string;
    }
  | { status: "paused"; scope: PauseScope }
  | { status: "expired"; approvalId: string }
  /**
   * The upstream answered with an error; the call ran and stays counted.
   * `message`, when set, is what to tell the agent (a rejected key).
   */
  | { status: "upstream_error"; upstreamStatus: number; body: unknown; message?: string }
  /** The request may have reached the upstream; heel never retries a write by itself. */
  | { status: "upstream_outcome_unknown" };

/** What a call on an account that isn't active tells the agent, beyond the reason. */
export const ACCOUNT_NEED_DETAIL: Record<AccountNeed, string | undefined> = {
  sign_in_needed:
    "Your owner approved this account but hasn't signed in to it yet. They sign in on heel's Connections page; heel_accounts with wait: true tells you when it's ready.",
  reconnect_required: undefined,
};
