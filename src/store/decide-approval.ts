import { and, eq } from "drizzle-orm";
import {
  type DecisionIntent,
  type DecisionRefusal,
  decisionRefusal,
  statusAt,
} from "../core/approvals.ts";
import type { PauseScope } from "../core/call.ts";
import type { Failure } from "../util/result.ts";
import {
  type ApprovalRow,
  type Approver,
  approverIds,
  type SqliteApprovalStore,
} from "./approvals.ts";
import { appendAudit } from "./audit.ts";
import type { HeelDb, HeelQuery } from "./db.ts";
import type { PauseStore } from "./pauses.ts";
import { approvals } from "./schema/approvals.ts";
import { grantStanding, type StandingChoice } from "./standing.ts";

export interface DecideInput {
  approver: Approver;
  approvalId: string;
  /** The call hash the passkey assertion was bound to; must still match the request. */
  callHash: string;
  intent: DecisionIntent;
  /** Set for "approve as standing". */
  standing: StandingChoice | null;
  now: Date;
}

export type DecideResult =
  | { ok: true; status: "approved" | "denied"; standingApprovalId: string | null }
  | (Failure<DecisionRefusal | "not_found" | "hash_mismatch"> & { pauseScope?: PauseScope });

const REFUSALS: Record<DecisionRefusal, string> = {
  not_pending: "the request is no longer pending",
  paused: "a pause covers the request",
  not_approver: "the person deciding isn't an approver for the request",
  org_ask_cannot_stand: "an organization ask can't be approved as standing",
  no_run: "the request has no run id to approve for",
};

function grantChosen(
  tx: HeelQuery,
  row: ApprovalRow,
  choice: StandingChoice | null,
  approver: Approver,
  now: Date,
): string | null {
  if (choice === null) return null;
  return grantStanding(tx, row, choice, approver, now);
}

/**
 * Records a person's decision. Approving runs nothing
 * (I-53): it only lets the agent's identical re-send execute once. The whole
 * check-and-write runs in one `BEGIN IMMEDIATE` transaction with the pause
 * check, so a pause and an approval can't cross (I-61).
 */
export function decideApproval(
  db: HeelDb,
  store: SqliteApprovalStore,
  pauses: PauseStore,
  input: DecideInput,
): DecideResult {
  return db.transaction(
    (tx): DecideResult => {
      const { approver, now } = input;
      const row = tx
        .select()
        .from(approvals)
        .where(and(eq(approvals.orgId, approver.orgId), eq(approvals.id, input.approvalId)))
        .get();
      if (row === undefined) {
        return { ok: false, code: "not_found", message: "there is no such request" };
      }
      if (row.callHash !== input.callHash) {
        const message = "the request changed since the passkey check";
        return { ok: false, code: "hash_mismatch", message };
      }
      const call = row.call;
      const pauseScope = pauses.find(tx, {
        orgId: call.orgId,
        agentId: call.agentId,
        ownerId: call.ownerId,
        account: call.account,
        provider: call.provider,
      });
      const refusal = decisionRefusal({
        intent: input.intent,
        standing: input.standing !== null,
        runScoped: input.standing?.scope === "run",
        runId: row.runId,
        status: statusAt(row, now),
        origin: row.origin,
        paused: pauseScope !== null,
        isApprover: approverIds(tx, row).includes(approver.userId),
      });
      if (refusal !== null) {
        return {
          ok: false,
          code: refusal,
          message: REFUSALS[refusal],
          ...(refusal === "paused" && pauseScope !== null && { pauseScope }),
        };
      }

      if (input.intent === "deny") {
        // Keeps its original deadline: re-sends read `denied` until the pending TTL ends.
        tx.update(approvals)
          .set({ status: "denied", decidedAt: now, decidedBy: approver.userId })
          .where(eq(approvals.id, row.id))
          .run();
        appendAudit(
          tx,
          {
            kind: "approval_denied",
            call,
            callHash: row.callHash,
            approvalId: row.id,
            approverId: approver.userId,
          },
          now,
        );
        return { ok: true, status: "denied", standingApprovalId: null };
      }

      tx.update(approvals)
        .set({
          status: "approved",
          decidedAt: now,
          decidedBy: approver.userId,
          expiresAt: new Date(now.getTime() + store.ttls.approvedMs),
        })
        .where(eq(approvals.id, row.id))
        .run();
      const standingApprovalId = grantChosen(tx, row, input.standing, approver, now);
      appendAudit(
        tx,
        {
          kind: "approved",
          call,
          callHash: row.callHash,
          approvalId: row.id,
          approverId: approver.userId,
          ...(standingApprovalId !== null && { standingApprovalId }),
        },
        now,
      );
      return { ok: true, status: "approved", standingApprovalId };
    },
    { behavior: "immediate" },
  );
}
