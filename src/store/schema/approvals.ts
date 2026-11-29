import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { Call, RuleRef } from "../../core/call.ts";
import type { ApprovalHint } from "../../core/hints.ts";
import type { ApprovalScript } from "../../gateway/pipeline/ports.ts";
import { createdAt, sqlList } from "./columns.ts";
import { agents, orgs, users } from "./org.ts";

export const APPROVAL_STATUSES = ["pending", "approved", "denied", "expired", "executed"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** Which rule layer asked: org asks go to admins and never stand. */
export const APPROVAL_ORIGINS = ["org", "owner"] as const;
export type ApprovalOrigin = (typeof APPROVAL_ORIGINS)[number];

export const approvals = sqliteTable(
  "approvals",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    runId: text("run_id"),
    /** sha256(JCS({agentId, account, tool, args})): what makes two calls "the same call". */
    callHash: text("call_hash").notNull(),
    account: text("account").notNull(),
    tool: text("tool").notNull(),
    /** The normalized call, exactly as it will run if approved. */
    call: text("call", { mode: "json" }).$type<Call>().notNull(),
    origin: text("origin", { enum: APPROVAL_ORIGINS }).notNull(),
    rule: text("rule", { mode: "json" }).$type<RuleRef>().notNull(),
    /** Content hash of the rule that asked; a re-run is satisfied only by an ask from it. */
    ruleHash: text("rule_hash").notNull(),
    /**
     * The agent's reason as it gave it on the call that opened the request.
     * A repeat that joins the request doesn't change it, so the text can't
     * shift under someone reviewing it. Never part of `call` or `callHash`.
     */
    reason: text("reason"),
    /**
     * The code-mode script the call came from, with the calls it made before,
     * as the agent wrote it; like `reason`, set when the request opens
     * and never part of `call` or `callHash`. Null outside code mode.
     */
    script: text("script", { mode: "json" }).$type<ApprovalScript>(),
    /** The agent's MCP client when the request opened (agentTokens.clientName); null if unknown. */
    client: text("client"),
    status: text("status", { enum: APPROVAL_STATUSES }).notNull(),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    decidedBy: text("decided_by").references(() => users.id),
    executedAt: integer("executed_at", { mode: "timestamp_ms" }),
  },
  (t) => [
    index("approvals_call_hash").on(t.callHash),
    // Re-sending a pending call joins it (I-51), so at most one is pending.
    uniqueIndex("approvals_one_pending_per_call").on(t.callHash).where(sql`status = 'pending'`),
    index("approvals_status_expires").on(t.status, t.expiresAt),
  ],
);

export const STANDING_SCOPES = ["exact_call", "rule", "run"] as const;
export type StandingScope = (typeof STANDING_SCOPES)[number];

/**
 * Standing approvals live here, never in YAML.
 * Each is bound to its parent rule's content hash and lapses when it changes.
 */
export const standingApprovals = sqliteTable(
  "standing_approvals",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    approvalId: text("approval_id")
      .notNull()
      .references(() => approvals.id),
    scope: text("scope", { enum: STANDING_SCOPES }).notNull(),
    /** Set for `exact_call`: the account, tool and arguments it covers. */
    callHash: text("call_hash"),
    /** Set for `run`: the agent's run id it covers. */
    runId: text("run_id"),
    /**
     * The account and GitHub repo of the approved call. A standing
     * approval covers calls on that account and repo only: its approver
     * decides for them, and maybe for nothing else. Null on rows from before
     * sharing, when the owner decided every call.
     */
    account: text("account"),
    repo: text("repo"),
    rule: text("rule", { mode: "json" }).$type<RuleRef>().notNull(),
    ruleHash: text("rule_hash").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    revokedBy: text("revoked_by").references(() => users.id),
  },
  (t) => [index("standing_approvals_agent_rule").on(t.agentId, t.ruleHash)],
);

/**
 * Intent grants: narrow allows a person signed with a passkey for one
 * agent and one stated task, enforced like a rule above the owner's own.
 */
export const grants = sqliteTable(
  "grants",
  {
    id: text("id").primaryKey(),
    orgId: text("org_id")
      .notNull()
      .references(() => orgs.id),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    /** The task, in the owner's words. */
    task: text("task").notNull(),
    /** One `match` in the rules language, as signed. */
    match: text("match").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    revokedBy: text("revoked_by").references(() => users.id),
  },
  (t) => [index("grants_agent").on(t.agentId)],
);

export const HINT_STATUSES = ["ok", "unavailable"] as const;

/**
 * What each approval adapter said about a pending request (core/hints.ts):
 * advisory hints the approval page shows beside the call. Written after the
 * request committed, so a hint can never change a verdict.
 */
export const approvalHints = sqliteTable(
  "approval_hints",
  {
    approvalId: text("approval_id")
      .notNull()
      .references(() => approvals.id),
    /** The adapter's configured name, e.g. "jev". */
    adapter: text("adapter").notNull(),
    status: text("status", { enum: HINT_STATUSES }).notNull(),
    hints: text("hints", { mode: "json" }).$type<ApprovalHint[]>().notNull(),
    /** Why the adapter couldn't answer; null when it did. Never shown to agents. */
    detail: text("detail"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.approvalId, t.adapter] }),
    check("approval_hints_status", sql`"status" IN (${sqlList(HINT_STATUSES)})`),
  ],
);

/**
 * How a person left the approval page's collapsible sections for one kind of
 * request (an action such as `email.send`, or `provider:tool`), so the next
 * request of that kind opens the same way on any device. Presentation only:
 * it never hides a recipient domain or changes a decision.
 */
export const foldPreferences = sqliteTable(
  "fold_preferences",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    /** `email.send`, or `provider:tool` for a call without an action. */
    kind: text("kind").notNull(),
    /** A section id the page names: `details`, `args`, `cc:vendor.com`, … */
    section: text("section").notNull(),
    open: integer("open", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind, t.section] })],
);
