import { and, desc, eq, isNull } from "drizzle-orm";
import {
  isStandingDuration,
  STANDING_DURATIONS,
  STANDING_MAX_MS,
  type StandingDuration,
} from "../core/approvals.ts";
import type { Call } from "../core/call.ts";
import type { Failure } from "../util/result.ts";
import { type ApprovalRow, type Approver, userNameOf } from "./approvals.ts";
import type { HeelQuery } from "./db.ts";
import { newId } from "./ids.ts";
import {
  approvals,
  STANDING_SCOPES,
  type StandingScope,
  standingApprovals,
} from "./schema/approvals.ts";
import { agents } from "./schema/org.ts";

export type { StandingScope };
export type StandingRow = typeof standingApprovals.$inferSelect;

export interface StandingChoice {
  scope: StandingScope;
  duration: StandingDuration;
}

export function isStandingScope(value: unknown): value is StandingScope {
  return (STANDING_SCOPES as readonly unknown[]).includes(value);
}

/** The longest a run-scoped standing approval lasts. */
export const RUN_SCOPE_MAX_MS = 24 * 60 * 60_000;

const LONGEST_MS: Record<StandingScope, number> = {
  exact_call: STANDING_MAX_MS,
  rule: STANDING_MAX_MS,
  run: RUN_SCOPE_MAX_MS,
};

/** What a grant holds to besides its rule: the exact call, or the run. */
function pinnedTo(
  scope: StandingScope,
  row: ApprovalRow,
): { callHash: string | null; runId: string | null } {
  if (scope === "exact_call") return { callHash: row.callHash, runId: null };
  if (scope === "run") return { callHash: null, runId: row.runId };
  return { callHash: null, runId: null };
}

export function grantStanding(
  tx: HeelQuery,
  row: ApprovalRow,
  choice: StandingChoice,
  approver: Approver,
  now: Date,
): string {
  // A run grant needs the run it names; without one it would match nothing.
  if (choice.scope === "run" && row.runId === null) {
    throw new TypeError("a run-scoped standing approval needs a request with a run id");
  }
  // Callers validate the choice; this keeps a bad value from writing an invalid expiry.
  if (!isStandingDuration(choice.duration)) {
    throw new TypeError(`not a standing duration: ${String(choice.duration)}`);
  }
  const id = newId("standingApproval");
  // A run id is the agent's own word, and it can reuse one; a run grant
  // lasts at most a day however long the person picked.
  const durationMs = Math.min(STANDING_DURATIONS[choice.duration], LONGEST_MS[choice.scope]);
  tx.insert(standingApprovals)
    .values({
      id,
      orgId: row.orgId,
      agentId: row.agentId,
      approvalId: row.id,
      scope: choice.scope,
      ...pinnedTo(choice.scope, row),
      account: row.account,
      repo: row.call.repo ?? null,
      rule: row.rule,
      ruleHash: row.ruleHash,
      createdBy: approver.userId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + durationMs),
    })
    .run();
  return id;
}

export interface StandingRecord {
  row: StandingRow;
  agentName: string;
  account: string;
  /** The action or tool an exact-call approval covers. */
  covers: string;
  createdByName: string;
  revokedByName: string | null;
  ownerId: string;
  /** The call whose approval granted it, for pause checks. */
  call: Call;
}

/** Every standing approval in the org, newest first; callers filter by who may see it. */
export function listStanding(db: HeelQuery, orgId: string): StandingRecord[] {
  return db
    .select({
      row: standingApprovals,
      agentName: agents.name,
      account: approvals.account,
      call: approvals.call,
      createdByName: userNameOf(standingApprovals.createdBy),
      revokedByName: userNameOf(standingApprovals.revokedBy),
      ownerId: agents.ownerId,
    })
    .from(standingApprovals)
    .innerJoin(agents, eq(agents.id, standingApprovals.agentId))
    .innerJoin(approvals, eq(approvals.id, standingApprovals.approvalId))
    .where(eq(standingApprovals.orgId, orgId))
    .orderBy(desc(standingApprovals.createdAt))
    .all()
    .map(({ call, createdByName, ...rest }) => ({
      ...rest,
      call,
      covers: call.action ?? call.tool,
      createdByName: createdByName ?? "unknown",
    }));
}

export type RevokeResult = { ok: true } | Failure<"not_found" | "already_revoked">;

/** Revoking only tightens, so it needs no passkey; it takes effect on the next call. */
export function revokeStanding(
  db: HeelQuery,
  orgId: string,
  standingId: string,
  revokedBy: string | null,
  now: Date,
): RevokeResult {
  const result = db
    .update(standingApprovals)
    .set({ revokedAt: now, revokedBy })
    .where(
      and(
        eq(standingApprovals.orgId, orgId),
        eq(standingApprovals.id, standingId),
        isNull(standingApprovals.revokedAt),
      ),
    )
    .run();
  if (result.changes === 1) return { ok: true };
  const exists = db
    .select({ id: standingApprovals.id })
    .from(standingApprovals)
    .where(and(eq(standingApprovals.orgId, orgId), eq(standingApprovals.id, standingId)))
    .get();
  if (exists === undefined) {
    return { ok: false, code: "not_found", message: `no standing approval "${standingId}"` };
  }
  const message = `standing approval "${standingId}" is already revoked`;
  return { ok: false, code: "already_revoked", message };
}
