import type { CallToolResult } from "@modelcontextprotocol/server";
import type { CallRecord } from "../../codemode/call-record.ts";
import type { ScriptStatus } from "../../codemode/run.ts";
import { DEFAULT_LIMITS } from "../../codemode/worker.ts";
import type { RuleRef } from "../../core/call.ts";
import type { AuthenticatedAgent } from "../agent-tokens.ts";
import { TOKEN_WARNING_DAYS } from "../agents.ts";
import type { PipelineResult } from "../pipeline/result.ts";

/**
 * What an agent gets back from a tool call. Pure.
 *
 * An allowed call returns the upstream's own result. Every other outcome is
 * an `isError: true` tool result, so the model reads it and can correct
 * itself, carrying the same object twice: as `structuredContent` and as a
 * JSON text block for clients that only read text. JSON-RPC errors are kept
 * for protocol faults, such as an unknown tool.
 */

/** The decision object an agent reads when its call didn't simply run. */
export type Decision =
  | { status: "pending"; approvalId: string; check: "heel_status"; message: string }
  | {
      status: "denied";
      reason: string;
      rule: RuleRef | null;
      message: string;
      approvalId?: string;
    }
  | { status: "paused"; scope: string; message: string }
  | { status: "expired"; approvalId: string; message: string }
  | { status: "used"; approvalId: string; message: string }
  | { status: "upstream_error"; upstreamStatus: number; body: unknown; message: string }
  | { status: "upstream_outcome_unknown"; message: string };

/** The account and tool the agent called, for the messages. */
export interface CallLabel {
  account: string;
  tool: string;
  /**
   * True for a built-in provider: its result is plain data that heel wraps.
   * A passthrough's result is already the upstream's tool result.
   */
  native: boolean;
}

function hiddenCount(data: unknown): number {
  if (typeof data !== "object" || data === null || !("hidden" in data)) return 0;
  const { hidden } = data as { hidden: unknown };
  if (typeof hidden !== "object" || hidden === null || !("count" in hidden)) return 0;
  const { count } = hidden as { count: unknown };
  if (typeof count === "number") return count;
  return 0;
}

/** `1 item`, `2 items`. */
function counted(n: number, noun: string): string {
  if (n === 1) return `${n} ${noun}`;
  return `${n} ${noun}s`;
}

/**
 * A built-in tool's data as a tool result: the object as `structuredContent`
 * and as JSON text, plus one line saying how many items heel hid, when it
 * hid any.
 */
export function nativeResult(data: unknown): CallToolResult {
  const content: CallToolResult["content"] = [{ type: "text", text: JSON.stringify(data) }];
  const hidden = hiddenCount(data);
  if (hidden > 0) {
    content.push({
      type: "text",
      text: `heel hid ${counted(hidden, "item")} from this result.`,
    });
  }
  return {
    content,
    ...structuredOf(data),
  };
}

/** An object result is also the structured content; anything else is text only. */
function structuredOf(data: unknown): { structuredContent?: Record<string, unknown> } {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return {};
  return { structuredContent: data as Record<string, unknown> };
}

function deniedMessage(what: string, reason: string, detail: string | undefined): string {
  const message = `heel denied ${what} (${reason.replaceAll("_", " ")}).`;
  if (detail === undefined) return message;
  return `${message} ${detail}`;
}

export function decisionFor(
  result: Exclude<PipelineResult, { status: "allowed" }>,
  call: CallLabel,
): Decision {
  const what = `${call.tool} on ${call.account}`;
  switch (result.status) {
    case "pending":
      return {
        status: "pending",
        approvalId: result.approvalId,
        check: "heel_status",
        message: `Approval needed: ${what}. No one has decided yet. Check with heel_status, then re-send the same call once it's approved.`,
      };
    case "denied":
      return {
        status: "denied",
        reason: result.reason,
        rule: result.rule,
        message: deniedMessage(what, result.reason, result.detail),
        ...(result.approvalId !== undefined && { approvalId: result.approvalId }),
      };
    case "paused":
      return { status: "paused", scope: result.scope, message: `${what} is paused. Nothing ran.` };
    case "expired":
      return {
        status: "expired",
        approvalId: result.approvalId,
        message: `The approval for ${what} expired. Send the call again to ask again.`,
      };
    case "upstream_error":
      return {
        status: "upstream_error",
        upstreamStatus: result.upstreamStatus,
        body: result.body,
        message: result.message ?? `${call.account} answered ${what} with an error.`,
      };
    case "upstream_outcome_unknown":
      return {
        status: "upstream_outcome_unknown",
        message: `heel doesn't know whether ${what} took effect, and won't retry it.`,
      };
  }
}

/** An identical call used this call's approval while it waited: it ran there, not here. */
export function usedDecision(approvalId: string, call: CallLabel): Decision {
  return {
    status: "used",
    approvalId,
    message: `An identical ${call.tool} on ${call.account} used this approval and ran. Nothing ran here; send the call again only if you mean to do it twice.`,
  };
}

/** The tool result for a decision: an error result carrying it twice. */
export function decisionResult(decision: Decision): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(decision) }],
    structuredContent: decision,
  };
}

/** The tool result for any pipeline outcome. */
export function toolResult(result: PipelineResult, call: CallLabel): CallToolResult {
  if (result.status === "allowed") {
    if (call.native) return nativeResult(result.result);
    return result.result as CallToolResult;
  }
  return decisionResult(decisionFor(result, call));
}

/** An answer as a tool result: the object as `structuredContent` and as JSON text. */
export function jsonResult(body: Record<string, unknown>, isError = false): CallToolResult {
  return {
    ...(isError && { isError: true }),
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
}

/**
 * What a parked script's answer tells the agent to do. In a dry run an agent
 * holding only a bare `resume` id rewrote the waiting call instead, which
 * drops the rest of the script.
 */
export function resumeMessage(resume: string): string {
  return (
    "The script is parked at the call waiting for approval; nothing after it has run. " +
    `Once heel_status says it's decided, call run_code with {"resume": "${resume}"} and no code: ` +
    "the script carries on from that call, with everything it already read. Don't resend the call or the script yourself."
  );
}

/**
 * A finished script's last expression, beside what it printed, like a REPL:
 * an agent that ends with `rows[:3]` sees the rows.
 * None (a script ending in an assignment) adds nothing. A value larger than
 * the stdout cap is left out with a note, so it can't flood the agent's context.
 */
export function lastExpression(output: unknown): { output?: unknown; output_omitted?: string } {
  if (output === undefined || output === null) return {};
  const text = JSON.stringify(output);
  if (text === undefined) return {};
  if (text.length > DEFAULT_LIMITS.maxStdout) {
    return {
      output_omitted: `the last expression's value is ${text.length} characters, more than heel returns; print the part you need`,
    };
  }
  return { output };
}

/** What `run_code` answers, as `structuredContent` and as JSON text. */
export function runCodeResult(body: {
  status: ScriptStatus | "busy" | "running";
  script?: string;
  approvalId?: string;
  resume?: string;
  message?: string;
  notParked?: string;
  stdout: string;
  output?: unknown;
  output_omitted?: string;
  calls: CallRecord[];
  error: string | null;
}): CallToolResult {
  return {
    ...((body.status === "error" || body.status === "busy") && { isError: true }),
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
  };
}

/**
 * A static token close to its expiry adds one line to every tool result, so
 * the agent can tell its person before calls start failing.
 * OAuth access tokens renew themselves and are left alone.
 */
export function withExpiryNote(
  result: CallToolResult,
  agent: Pick<AuthenticatedAgent, "agentName" | "tokenExpiresAt">,
  now: Date,
): CallToolResult {
  const expiresAt = agent.tokenExpiresAt ?? null;
  if (expiresAt === null) return result;
  const days = Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000);
  if (days > TOKEN_WARNING_DAYS) return result;
  const text =
    `heel: this agent's token expires on ${expiresAt.toISOString().slice(0, 10)} ` +
    `(in ${counted(days, "day")}). Ask the person who runs heel to issue a new one ` +
    `with \`heel agent rotate ${agent.agentName}\` and put it in this agent's configuration.`;
  return { ...result, content: [...(result.content ?? []), { type: "text", text }] };
}
