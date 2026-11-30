import { and, desc, eq, gt, gte, lt } from "drizzle-orm";
import { saveWorkRootsUnchecked } from "./agents.ts";
import type { HeelDb } from "./db.ts";
import { agents, users } from "./schema/org.ts";
import {
  type ProposedHide,
  type ProposedRule,
  type ProposedWorkdir,
  ruleProposals,
} from "./schema/proposals.ts";

/**
 * Rule proposals as heel stores them. src/proposals/rules.ts checks what an
 * agent proposes, and src/proposals/decide.ts applies or rejects it. Rows
 * are never changed once decided, so they are the change history too.
 */

export type { AgentRequestStatus, RuleProposalStatus } from "./schema/proposals.ts";
export type { ProposedHide, ProposedRule, ProposedWorkdir };
export type ProposalRow = typeof ruleProposals.$inferSelect;

/** A checked proposal to store, waiting for its owner until `expiresAt`. */
export type NewProposal = Pick<
  ProposalRow,
  | "id"
  | "orgId"
  | "ownerId"
  | "agentId"
  | "rules"
  | "hide"
  | "workdirs"
  | "reason"
  | "origin"
  | "expiresAt"
>;

/**
 * Stores a pending proposal. An agent's new proposal replaces its pending one.
 * heel's suggestions stand on their own: they neither replace an agent's
 * proposal nor each other.
 */
export function saveProposal(db: HeelDb, proposal: NewProposal, now: Date): void {
  db.transaction((tx) => {
    if (proposal.origin === "agent") {
      tx.update(ruleProposals)
        .set({ status: "superseded", decidedAt: now })
        .where(
          and(
            eq(ruleProposals.orgId, proposal.orgId),
            eq(ruleProposals.agentId, proposal.agentId),
            eq(ruleProposals.origin, "agent"),
            eq(ruleProposals.status, "pending"),
          ),
        )
        .run();
    }
    tx.insert(ruleProposals)
      .values({ ...proposal, status: "pending", createdAt: now })
      .run();
  });
}

/** Marks pending proposals past their time as expired, in every org. */
export function expireProposals(db: HeelDb, now: Date): void {
  db.update(ruleProposals)
    .set({ status: "expired", decidedAt: now })
    .where(and(eq(ruleProposals.status, "pending"), lt(ruleProposals.expiresAt, now)))
    .run();
}

/** An owner's pending proposals, newest first. */
export function pendingProposals(
  db: HeelDb,
  orgId: string,
  ownerId: string,
  now: Date,
): ProposalRow[] {
  expireProposals(db, now);
  return db
    .select()
    .from(ruleProposals)
    .where(
      and(
        eq(ruleProposals.orgId, orgId),
        eq(ruleProposals.ownerId, ownerId),
        eq(ruleProposals.status, "pending"),
      ),
    )
    .orderBy(desc(ruleProposals.createdAt))
    .all();
}

/** A pending proposal with its agent's and owner's names, for `heel status` and `heel tui`. */
export interface PendingProposal {
  row: ProposalRow;
  agentName: string;
  ownerName: string;
}

/** Every pending proposal in the org, newest first. */
export function orgPendingProposals(db: HeelDb, orgId: string, now: Date): PendingProposal[] {
  expireProposals(db, now);
  return db
    .select({ row: ruleProposals, agentName: agents.name, ownerName: users.name })
    .from(ruleProposals)
    .innerJoin(agents, eq(agents.id, ruleProposals.agentId))
    .innerJoin(users, eq(users.id, ruleProposals.ownerId))
    .where(and(eq(ruleProposals.orgId, orgId), eq(ruleProposals.status, "pending")))
    .orderBy(desc(ruleProposals.createdAt))
    .all();
}

export function findProposal(db: HeelDb, orgId: string, id: string): ProposalRow | null {
  return (
    db
      .select()
      .from(ruleProposals)
      .where(and(eq(ruleProposals.orgId, orgId), eq(ruleProposals.id, id)))
      .get() ?? null
  );
}

/**
 * Marks a waiting proposal applied, and gives its agent the work roots it
 * proposed, as one change. `workRoots` null leaves the agent's as they are.
 * `requestId` is the connection request approved with it under one passkey.
 * Throws when the proposal no longer waits, so a caller's transaction rolls back.
 */
export function markProposalApplied(
  db: HeelDb,
  proposal: Pick<ProposalRow, "id" | "orgId" | "agentId">,
  workRoots: string[] | null,
  by: string,
  now: Date,
  requestId: string | null = null,
): void {
  db.transaction((tx) => {
    if (workRoots !== null) saveWorkRootsUnchecked(tx, proposal.orgId, proposal.agentId, workRoots);
    const marked = tx
      .update(ruleProposals)
      .set({ status: "applied", decidedBy: by, decidedAt: now, requestId })
      .where(
        and(
          eq(ruleProposals.orgId, proposal.orgId),
          eq(ruleProposals.id, proposal.id),
          eq(ruleProposals.status, "pending"),
        ),
      )
      .run();
    if (marked.changes !== 1) throw new Error("the proposal is no longer waiting");
  });
}

/** The agent's own proposal that still waits for its owner, if any: an agent has at most one. */
export function waitingAgentProposal(
  db: HeelDb,
  orgId: string,
  agentId: string,
  now: Date,
): ProposalRow | null {
  return (
    db
      .select()
      .from(ruleProposals)
      .where(
        and(
          eq(ruleProposals.orgId, orgId),
          eq(ruleProposals.agentId, agentId),
          eq(ruleProposals.origin, "agent"),
          eq(ruleProposals.status, "pending"),
          gt(ruleProposals.expiresAt, now),
        ),
      )
      .orderBy(desc(ruleProposals.createdAt))
      .get() ?? null
  );
}

/** The agent's own proposals its owner added since `since`, newest first. */
export function agentProposalsAppliedSince(
  db: HeelDb,
  orgId: string,
  agentId: string,
  since: Date,
): ProposalRow[] {
  return db
    .select()
    .from(ruleProposals)
    .where(
      and(
        eq(ruleProposals.orgId, orgId),
        eq(ruleProposals.agentId, agentId),
        eq(ruleProposals.origin, "agent"),
        eq(ruleProposals.status, "applied"),
        gte(ruleProposals.decidedAt, since),
      ),
    )
    .orderBy(desc(ruleProposals.decidedAt))
    .all();
}

/** Marks a proposal rejected, if it is still pending. */
export function markProposalRejected(
  db: HeelDb,
  proposal: Pick<ProposalRow, "id" | "orgId">,
  by: string,
  now: Date,
): void {
  db.update(ruleProposals)
    .set({ status: "rejected", decidedBy: by, decidedAt: now })
    .where(
      and(
        eq(ruleProposals.orgId, proposal.orgId),
        eq(ruleProposals.id, proposal.id),
        eq(ruleProposals.status, "pending"),
      ),
    )
    .run();
}
