import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { AUDIT_KINDS } from "../../core/audit.ts";
import { PAUSE_SCOPES, type PauseScope, type RuleRef, type Surface } from "../../core/call.ts";
import type { Mode } from "../../core/modes.ts";
import { sqlList } from "./columns.ts";
import { orgs } from "./org.ts";

/**
 * The append-only decision log (I-73). The code has no update or delete path,
 * and triggers in the migrations abort any UPDATE or DELETE.
 *
 * The CHECK constraints mirror `AuditEvent` in core/audit.ts: each kind's row
 * must carry the rule, approval or approver that makes it complete.
 */
export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    at: integer("at", { mode: "timestamp_ms" }).notNull(),
    kind: text("kind", { enum: AUDIT_KINDS }).notNull(),
    agentId: text("agent_id").notNull(),
    ownerId: text("owner_id").notNull(),
    runId: text("run_id"),
    /** The code-mode script the call came from (Call.scriptId); groups a script's calls on Activity. */
    scriptId: text("script_id"),
    surface: text("surface").$type<Surface>().notNull(),
    account: text("account").notNull(),
    provider: text("provider").notNull(),
    tool: text("tool").notNull(),
    action: text("action"),
    args: text("args", { mode: "json" }).$type<unknown>().notNull(),
    callHash: text("call_hash").notNull(),
    rule: text("rule", { mode: "json" }).$type<RuleRef>(),
    approvalId: text("approval_id"),
    standingApprovalId: text("standing_approval_id"),
    approverId: text("approver_id"),
    pauseScope: text("pause_scope").$type<PauseScope>(),
    reason: text("reason"),
    /** For a would-* row, the rollout mode that let the call run. Empty means enforce. */
    mode: text("mode").$type<Mode>(),
    adapter: text("adapter"),
  },
  (t) => [
    index("audit_log_org_at").on(t.orgId, t.at),
    index("audit_log_agent_at").on(t.agentId, t.at),
    index("audit_log_approval").on(t.approvalId),
    index("audit_log_script").on(t.scriptId),
    // Rule suggestions read a person's own decisions.
    index("audit_log_approver_at").on(t.approverId, t.at),
    check("audit_log_kind", sql`"kind" IN (${sqlList(AUDIT_KINDS)})`),
    check(
      "audit_log_pause_scope",
      sql`"pause_scope" IS NULL OR "pause_scope" IN (${sqlList(PAUSE_SCOPES)})`,
    ),
    check("audit_log_args_json", sql`json_valid("args")`),
    check(
      "audit_log_complete",
      sql`CASE "kind"
        WHEN 'allow' THEN "rule" IS NOT NULL
        WHEN 'deny' THEN "reason" IS NOT NULL
        WHEN 'ask' THEN "rule" IS NOT NULL AND "approval_id" IS NOT NULL
        WHEN 'paused' THEN "pause_scope" IS NOT NULL
        WHEN 'expired' THEN "approval_id" IS NOT NULL
        WHEN 'approved' THEN "approval_id" IS NOT NULL AND "approver_id" IS NOT NULL
        WHEN 'approval_denied' THEN "approval_id" IS NOT NULL AND "approver_id" IS NOT NULL
        WHEN 'executed' THEN "approval_id" IS NOT NULL
        WHEN 'would_allow' THEN "rule" IS NOT NULL
        WHEN 'would_deny' THEN "reason" IS NOT NULL
        WHEN 'would_ask' THEN "rule" IS NOT NULL
        ELSE 0
      END`,
    ),
  ],
);

/**
 * How far the SIEM sink has delivered. One row per
 * org and sink URL; it advances only after the sink acknowledged a batch,
 * so a crash or outage re-sends rather than drops. Pointing heel at a new
 * URL starts a new cursor at the beginning of the log.
 */
export const siemCursors = sqliteTable(
  "siem_cursors",
  {
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    sink: text("sink").notNull(),
    /** The highest audit_log.id the sink acknowledged; 0 before the first batch. */
    deliveredThroughId: integer("delivered_through_id").notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.sink] })],
);
