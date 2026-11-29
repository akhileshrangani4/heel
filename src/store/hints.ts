import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import type { ApprovalHint, ApprovalHints } from "../core/hints.ts";
import type { HeelDb } from "./db.ts";
import { approvalHints } from "./schema/approvals.ts";
import { auditLog } from "./schema/audit.ts";

/** The columns for one answer: its hints, or why there are none. */
function hintsRow(
  result: ApprovalHints,
  at: Date,
): {
  status: ApprovalHints["status"];
  hints: ApprovalHint[];
  detail: string | null;
  createdAt: Date;
} {
  if (result.status === "ok") {
    return { status: result.status, hints: result.hints, detail: null, createdAt: at };
  }
  return { status: result.status, hints: [], detail: result.detail, createdAt: at };
}

/** Stores one adapter's hints for a request; a later answer from the same adapter replaces it. */
export function saveHints(
  db: HeelDb,
  approvalId: string,
  adapter: string,
  result: ApprovalHints,
  at: Date,
): void {
  const row = hintsRow(result, at);
  db.insert(approvalHints)
    .values({ approvalId, adapter, ...row })
    .onConflictDoUpdate({ target: [approvalHints.approvalId, approvalHints.adapter], set: row })
    .run();
}

export interface StoredHints {
  adapter: string;
  result: ApprovalHints;
}

/** Every adapter's hints for a request, in adapter name order. */
export function hintsFor(db: HeelDb, approvalId: string): StoredHints[] {
  return db
    .select()
    .from(approvalHints)
    .where(eq(approvalHints.approvalId, approvalId))
    .orderBy(asc(approvalHints.adapter))
    .all()
    .map((row) => ({ adapter: row.adapter, result: storedResult(row) }));
}

function storedResult(row: typeof approvalHints.$inferSelect): ApprovalHints {
  if (row.status === "ok") return { status: "ok", hints: row.hints };
  return { status: "unavailable", detail: row.detail ?? "" };
}

export interface RecentCall {
  account: string;
  tool: string;
  action: string | null;
  /** The audit kind: allowed, denied, pending, … */
  outcome: string;
}

/**
 * The audit kinds that record one call attempt. An approval's follow-ups
 * (approved, executed, expired, approval_denied) are left out, so one
 * approved call counts once, not three times.
 */
const ATTEMPTS = [
  "allow",
  "deny",
  "ask",
  "paused",
  "would_allow",
  "would_deny",
  "would_ask",
] as const;

/** An agent's latest call attempts from the audit log, newest first, leaving out one request's own. */
export function recentCalls(
  db: HeelDb,
  orgId: string,
  agentId: string,
  exceptApprovalId: string,
  limit = 15,
): RecentCall[] {
  return db
    .select({
      account: auditLog.account,
      tool: auditLog.tool,
      action: auditLog.action,
      outcome: auditLog.kind,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.orgId, orgId),
        eq(auditLog.agentId, agentId),
        inArray(auditLog.kind, [...ATTEMPTS]),
        or(isNull(auditLog.approvalId), ne(auditLog.approvalId, exceptApprovalId)),
      ),
    )
    .orderBy(desc(auditLog.id))
    .limit(limit)
    .all();
}
