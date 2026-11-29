import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  type ApprovalStatusView,
  type ApprovalTtls,
  DEFAULT_APPROVAL_TTLS,
  governingOutcome,
  standingCovers,
  statusAt,
} from "../core/approvals.ts";
import type { Call } from "../core/call.ts";
import type { StandingApprovals } from "../core/rules/evaluate.ts";
import type {
  ApprovalRequest,
  ApprovalStore,
  GoverningApproval,
} from "../gateway/pipeline/ports.ts";
import { accountApproverIds } from "./account-access.ts";
import type { HeelQuery } from "./db.ts";
import { newId } from "./ids.ts";
import { approvals, standingApprovals } from "./schema/approvals.ts";
import { agents, type UserRole, users } from "./schema/org.ts";

export type { ApprovalOrigin, ApprovalStatus } from "./schema/approvals.ts";
export type ApprovalRow = typeof approvals.$inferSelect;

/** The signed-in person deciding or viewing requests. */
export interface Approver {
  orgId: string;
  userId: string;
  role: UserRole;
}

/**
 * Approval requests and standing approvals in SQLite. The pipeline side (`ApprovalStore`) runs
 * inside the decision transaction it is handed; the human side runs its own
 * `BEGIN IMMEDIATE` transactions so a decision and a re-send never interleave.
 */
export class SqliteApprovalStore implements ApprovalStore {
  readonly ttls: ApprovalTtls;

  constructor(ttls: ApprovalTtls = DEFAULT_APPROVAL_TTLS) {
    this.ttls = ttls;
  }

  governing(db: HeelQuery, orgId: string, hash: string, now: Date): GoverningApproval | null {
    // The newest request for this call that could still govern. At most one
    // is pending (unique index), and nothing newer can be created while it
    // governs, so the newest live row is the only candidate.
    const row = db
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.orgId, orgId),
          eq(approvals.callHash, hash),
          inArray(approvals.status, ["pending", "approved", "denied"]),
        ),
      )
      .orderBy(desc(approvals.createdAt), desc(sql`rowid`))
      .get();
    if (row === undefined) return null;
    const outcome = governingOutcome(row, now);
    switch (outcome.kind) {
      case "none":
        return null;
      case "settle_expired":
        // Reported once as expired (I-55); the next identical call starts a new request.
        db.update(approvals).set({ status: "expired" }).where(eq(approvals.id, row.id)).run();
        return { id: row.id, status: "expired", ruleHash: row.ruleHash };
      case "govern":
        return { id: row.id, status: outcome.status, ruleHash: row.ruleHash };
    }
  }

  request(db: HeelQuery, input: ApprovalRequest, now: Date): string {
    const id = newId("approval");
    const { call } = input;
    db.insert(approvals)
      .values({
        id,
        orgId: call.orgId,
        agentId: call.agentId,
        ownerId: call.ownerId,
        runId: call.runId ?? null,
        callHash: input.callHash,
        account: call.account,
        tool: call.tool,
        call,
        origin: input.origin,
        rule: input.rule,
        ruleHash: input.ruleHash,
        reason: input.reason,
        client: input.client,
        script: input.script,
        status: "pending",
        createdAt: now,
        expiresAt: new Date(now.getTime() + this.ttls.pendingMs),
      })
      .run();
    return id;
  }

  consume(db: HeelQuery, approvalId: string, now: Date): void {
    const result = db
      .update(approvals)
      .set({ status: "executed", executedAt: now })
      .where(
        and(
          eq(approvals.id, approvalId),
          eq(approvals.status, "approved"),
          gt(approvals.expiresAt, now),
        ),
      )
      .run();
    // Executes once (I-54): anything but exactly one approved row fails the decision closed.
    if (result.changes !== 1) throw new Error(`approval ${approvalId} is no longer approved`);
  }

  standing(db: HeelQuery, call: Call, hash: string, now: Date): StandingApprovals {
    const rows = db
      .select()
      .from(standingApprovals)
      .where(
        and(
          eq(standingApprovals.orgId, call.orgId),
          eq(standingApprovals.agentId, call.agentId),
          isNull(standingApprovals.revokedAt),
          gt(standingApprovals.expiresAt, now),
        ),
      )
      .orderBy(standingApprovals.createdAt)
      .all();
    if (rows.length === 0) return { find: () => null };
    return {
      // The evaluator asks only for the owner rule that matched and would
      // ask, so a standing approval sits just above its parent rule and can
      // only turn that ask into allow (I-14, I-15). It binds to the rule's
      // content hash: an edited or deleted rule never matches it (I-16).
      find: (rule) => {
        const row = rows.find((r) =>
          standingCovers(r, {
            agentId: call.agentId,
            ruleHash: rule.hash,
            callHash: () => hash,
            runId: call.runId,
            account: call.account,
            repo: call.repo,
          }),
        );
        if (row === undefined) return null;
        return { id: row.id };
      },
    };
  }
}

/** The name of the user a column points at, as a correlated subquery. */
export function userNameOf(column: SQLiteColumn) {
  return sql<string | null>`(select name from users where users.id = ${column})`;
}

/** A request as the approval page and the pending list show it. */
export interface ApprovalRecord {
  row: ApprovalRow;
  status: ApprovalStatusView;
  agentName: string;
  decidedByName: string | null;
}

export function getApproval(
  db: HeelQuery,
  orgId: string,
  approvalId: string,
  now: Date,
): ApprovalRecord | null {
  const found = db
    .select({
      row: approvals,
      agentName: agents.name,
      decidedByName: userNameOf(approvals.decidedBy),
    })
    .from(approvals)
    .innerJoin(agents, eq(agents.id, approvals.agentId))
    .where(and(eq(approvals.orgId, orgId), eq(approvals.id, approvalId)))
    .get();
  if (found === undefined) return null;
  return { ...found, status: statusAt(found.row, now) };
}

/**
 * A request's stored status and expiry, by id alone. A pending one past its
 * expiry is not marked expired here.
 */
export function approvalStatusById(db: HeelQuery, approvalId: string) {
  return db
    .select({ status: approvals.status, expiresAt: approvals.expiresAt })
    .from(approvals)
    .where(eq(approvals.id, approvalId))
    .get();
}

/**
 * Read-only check-back for the agent that made the request. Another agent's request reads as unknown, so
 * ids can't be probed across agents. Never executes anything.
 */
export function approvalStatusForAgent(
  db: HeelQuery,
  agent: { orgId: string; agentId: string },
  approvalId: string,
  now: Date,
): ApprovalStatusView | null {
  const row = db
    .select({ status: approvals.status, expiresAt: approvals.expiresAt })
    .from(approvals)
    .where(
      and(
        eq(approvals.orgId, agent.orgId),
        eq(approvals.id, approvalId),
        eq(approvals.agentId, agent.agentId),
      ),
    )
    .get();
  if (row === undefined) return null;
  return statusAt(row, now);
}

/**
 * The user ids allowed to decide a request:
 * admins for an org ask; otherwise the account's approvers for the call's
 * repo, its general approvers, or its owner. An admin who isn't one of them
 * can't decide an account's ask.
 */
export function approverIds(
  db: HeelQuery,
  row: Pick<ApprovalRow, "orgId" | "account" | "origin"> & { call: Pick<Call, "repo"> },
): string[] {
  if (row.origin === "org") {
    return db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, row.orgId), eq(users.role, "admin"), isNull(users.disabledAt)))
      .all()
      .map((u) => u.id);
  }
  return accountApproverIds(db, row.orgId, row.account, row.call.repo);
}

/** Every request in the org from the last day, newest first: the admin socket's view. */
export function listOrgApprovals(db: HeelQuery, orgId: string, now: Date): ApprovalRecord[] {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return db
    .select({
      row: approvals,
      agentName: agents.name,
      decidedByName: userNameOf(approvals.decidedBy),
    })
    .from(approvals)
    .innerJoin(agents, eq(agents.id, approvals.agentId))
    .where(and(eq(approvals.orgId, orgId), gt(approvals.expiresAt, since)))
    .orderBy(desc(approvals.createdAt), desc(sql`approvals.rowid`))
    .all()
    .map((found) => ({ ...found, status: statusAt(found.row, now) }));
}

/** Requests this person may decide, newest first, including ones decided in the last day. */
export function listApprovalsFor(db: HeelQuery, approver: Approver, now: Date): ApprovalRecord[] {
  const approversByScope = new Map<string, string[]>();
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return (
    db
      .select({
        row: approvals,
        agentName: agents.name,
        decidedByName: userNameOf(approvals.decidedBy),
      })
      .from(approvals)
      .innerJoin(agents, eq(agents.id, approvals.agentId))
      .where(and(eq(approvals.orgId, approver.orgId), gt(approvals.expiresAt, since)))
      .orderBy(desc(approvals.createdAt), desc(sql`approvals.rowid`))
      .all()
      // One approver lookup per account and repo, not per request.
      .filter(({ row }) => {
        const key = `${row.origin} ${row.account} ${row.call.repo ?? ""}`;
        let ids = approversByScope.get(key);
        if (ids === undefined) {
          ids = approverIds(db, row);
          approversByScope.set(key, ids);
        }
        return ids.includes(approver.userId);
      })
      .map((found) => ({ ...found, status: statusAt(found.row, now) }))
  );
}
