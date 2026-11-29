import type { Call, PauseScope, RuleRef, Surface } from "./call.ts";
import { argsOrNone } from "./call-hash.ts";
import type { Mode } from "./modes.ts";

/**
 * What one audit row says (I-73): every decision and every approval
 * transition, with the agent, run id, arguments, the deciding rule or
 * approval, and the approver. Pure: the store appends what this builds.
 */
export const AUDIT_KINDS = [
  "allow",
  "deny",
  "ask",
  "paused",
  "expired",
  "approved",
  "approval_denied",
  "executed",
  // Watch mode (I-71, I-72): what a rule or the default deny would have decided.
  "would_allow",
  "would_deny",
  "would_ask",
] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

interface CallEvent {
  call: Call;
  /** The canonical call hash: the approval key for this call. */
  callHash: string;
}

/**
 * One variant per kind, each requiring the fields that make its row
 * complete. The audit_log CHECK constraint enforces the same table, so a
 * row the types would reject can't be written by any other path either.
 */
export type AuditEvent =
  | (CallEvent & {
      kind: "allow";
      rule: RuleRef;
      /** Set when a standing approval above `rule` turned its ask into allow. */
      standingApprovalId?: string;
    })
  | (CallEvent & {
      kind: "deny";
      /** Null for the default deny and for hard denies that ignore rules. */
      rule: RuleRef | null;
      reason: string;
      /** Set when the call re-sends a request a person denied. */
      approvalId?: string;
      /** Set when a decision adapter denied the call, not the rules. */
      adapter?: string;
    })
  | (CallEvent & { kind: "ask"; rule: RuleRef; approvalId: string })
  | (CallEvent & { kind: "paused"; pauseScope: PauseScope })
  | (CallEvent & { kind: "expired"; approvalId: string })
  | (CallEvent & {
      kind: "approved";
      approvalId: string;
      approverId: string;
      /** Set when the approver granted a standing approval. */
      standingApprovalId?: string;
    })
  | (CallEvent & { kind: "approval_denied"; approvalId: string; approverId: string })
  | (CallEvent & { kind: "executed"; approvalId: string; rule?: RuleRef })
  /**
   * Watch mode logged instead of deciding. For a `watch: true` rule that
   * matched (I-72), the call's real decision has its own row. For an
   * owner-rule or default-deny outcome global watch let run (I-71), this row
   * is the decision record: the call ran.
   */
  | (CallEvent & { kind: "would_allow" | "would_ask"; rule: RuleRef; mode?: Mode })
  | (CallEvent & {
      kind: "would_deny";
      /** The rollout mode that let the call run; absent for a `watch: true` rule's row. */
      mode?: Mode;
      /** Null for the default deny and for a watching adapter. */
      rule: RuleRef | null;
      reason: string;
      /** Set when a watching decision adapter would have denied the call. */
      adapter?: string;
    });

/** The flat row shape the store appends. */
export interface AuditRecord {
  orgId: string;
  at: Date;
  kind: AuditKind;
  agentId: string;
  ownerId: string;
  runId: string | null;
  /** The code-mode script the call came from (Call.scriptId), or null. */
  scriptId: string | null;
  surface: Surface;
  account: string;
  provider: string;
  tool: string;
  action: string | null;
  args: unknown;
  callHash: string;
  rule: RuleRef | null;
  approvalId: string | null;
  standingApprovalId: string | null;
  approverId: string | null;
  pauseScope: PauseScope | null;
  reason: string | null;
  /** The decision adapter that denied, or would have denied, the call. */
  adapter: string | null;
  /** For a would-* row, the rollout mode that let the call run. */
  mode: Mode | null;
}

/** Any event, seen through the fields only some kinds of event carry. */
interface EventFields {
  kind: AuditKind;
  rule?: RuleRef | null;
  approvalId?: string;
  standingApprovalId?: string;
  approverId?: string;
  mode?: Mode;
}

/** Flattens an event into the row the audit log stores. */
export function toAuditRecord(event: AuditEvent, at: Date): AuditRecord {
  const { call } = event;
  const fields: EventFields = event;
  return {
    orgId: call.orgId,
    at,
    kind: event.kind,
    agentId: call.agentId,
    ownerId: call.ownerId,
    runId: call.runId ?? null,
    scriptId: call.scriptId ?? null,
    surface: call.surface,
    account: call.account,
    provider: call.provider,
    tool: call.tool,
    action: call.action ?? null,
    // Recorded exactly as hashed, so the row reproduces its own call_hash.
    args: argsOrNone(call.args),
    callHash: event.callHash,
    rule: fields.rule ?? null,
    approvalId: fields.approvalId ?? null,
    standingApprovalId: fields.standingApprovalId ?? null,
    approverId: fields.approverId ?? null,
    pauseScope: pauseScopeOf(event),
    ...denialOf(event),
    mode: fields.mode ?? null,
  };
}

function pauseScopeOf(event: AuditEvent): PauseScope | null {
  if (event.kind === "paused") return event.pauseScope;
  return null;
}

/** Only a deny row, or a would-deny one, says why and which adapter. */
function denialOf(event: AuditEvent): { reason: string | null; adapter: string | null } {
  if (event.kind === "deny" || event.kind === "would_deny") {
    return { reason: event.reason, adapter: event.adapter ?? null };
  }
  return { reason: null, adapter: null };
}
