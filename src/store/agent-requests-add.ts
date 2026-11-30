import { and, count, eq, gt } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import type { HeelDb } from "./db.ts";
import {
  type AgentRequestDetails,
  agentRequests,
  type ConnectionRequestDetails,
  type RenameRequestDetails,
} from "./schema/proposals.ts";

/** A request to store, already checked and cleaned. */
export type NewRequest = {
  id: string;
  orgId: string;
  ownerId: string;
  agentId: string;
  why: string | null;
  expiresAt: Date;
} & (
  | { kind: "connection"; details: ConnectionRequestDetails }
  | { kind: "rename"; details: RenameRequestDetails }
);

/** How many requests one agent may have waiting, and make in an hour. */
export interface RequestLimits {
  pending: number;
  perHour: number;
}

/** A stored request, or why the agent can't ask now. */
export type AddedRequest =
  | { ok: true; requestId: string; expiresAt: Date }
  | Failure<"too_many_requests" | "too_many_waiting">;

/**
 * Whether a waiting request asks for the same thing, so the new one
 * replaces it: a connection by the same name, or any earlier rename.
 */
function sameAsk(
  waiting: { kind: string; details: AgentRequestDetails },
  request: NewRequest,
): boolean {
  if (waiting.kind !== request.kind) return false;
  if (request.kind === "rename") return true;
  return (waiting.details as ConnectionRequestDetails).alias === request.details.alias;
}

/**
 * Stores a waiting request. An earlier waiting request from the same agent
 * for the same thing is replaced. Refused when the agent has already asked
 * `perHour` times in the last hour, replaced ones included, or has `pending`
 * other requests waiting. The counts cover every kind.
 */
export function addRequest(
  db: HeelDb,
  request: NewRequest,
  limits: RequestLimits,
  now: Date,
): AddedRequest {
  const { id, expiresAt } = request;
  return db.transaction((tx): AddedRequest => {
    const waiting = tx
      .select({ id: agentRequests.id, kind: agentRequests.kind, details: agentRequests.details })
      .from(agentRequests)
      .where(
        and(
          eq(agentRequests.orgId, request.orgId),
          eq(agentRequests.agentId, request.agentId),
          eq(agentRequests.status, "pending"),
        ),
      )
      .all();
    const lastHour =
      tx
        .select({ n: count() })
        .from(agentRequests)
        .where(
          and(
            eq(agentRequests.orgId, request.orgId),
            eq(agentRequests.agentId, request.agentId),
            gt(agentRequests.createdAt, new Date(now.getTime() - 60 * 60 * 1000)),
          ),
        )
        .get()?.n ?? 0;
    if (lastHour >= limits.perHour) {
      return {
        ok: false,
        code: "too_many_requests",
        message: `you've asked ${limits.perHour} times in the last hour; wait for your owner`,
      };
    }
    const replaced = waiting.filter((r) => sameAsk(r, request)).map((r) => r.id);
    if (waiting.length - replaced.length >= limits.pending) {
      return {
        ok: false,
        code: "too_many_waiting",
        message: `you already have ${limits.pending} requests waiting for your owner; wait for them to decide`,
      };
    }
    for (const old of replaced) {
      tx.update(agentRequests)
        .set({ status: "superseded", decidedAt: now })
        .where(and(eq(agentRequests.orgId, request.orgId), eq(agentRequests.id, old)))
        .run();
    }
    tx.insert(agentRequests)
      .values({
        id,
        orgId: request.orgId,
        ownerId: request.ownerId,
        agentId: request.agentId,
        kind: request.kind,
        details: request.details,
        why: request.why,
        status: "pending",
        createdAt: now,
        expiresAt,
      })
      .run();
    return { ok: true, requestId: id, expiresAt };
  });
}
