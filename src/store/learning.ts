import { and, eq, gt, gte, inArray, isNull, type SQL } from "drizzle-orm";
import type { AuditKind } from "../core/audit.ts";
import type { Call } from "../core/call.ts";
import { type HistoryGroup, summarizeDecisions } from "../core/history.ts";
import {
  type DecidedCall,
  kindKeyOf,
  LEARNING_WINDOW_DAYS,
  type LearnedRule,
  type LearningThreshold,
  learnedKey,
  learnRules,
} from "../core/learning.ts";
import type { RuleSet } from "../core/rules/evaluate.ts";
import { type ProposeOutcome, proposeRules } from "../proposals/rules.ts";
import type { HeelDb } from "./db.ts";
import { expireProposals } from "./proposals.ts";
import { approvals, standingApprovals } from "./schema/approvals.ts";
import { auditLog } from "./schema/audit.ts";
import { agents, users } from "./schema/org.ts";
import { ruleProposals } from "./schema/proposals.ts";
import { learningDismissals } from "./schema/rules.ts";

/**
 * Where heel's rule suggestions come from: what a person
 * decided on their own agents' requests, as the audit log recorded each
 * decision, with the call the request stored. Org asks are left out: they go
 * to admins, and an owner rule can't answer them.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface LearningDeps {
  db: HeelDb;
  rules: RuleSet | null;
  /** Null when heel.yaml turns learning off. */
  threshold: LearningThreshold | null;
}

/** A person, in the org whose decisions, proposals and approvals are theirs. */
export interface Person {
  orgId: string;
  userId: string;
}

function nameOf(db: HeelDb, who: Person): { name: string } | undefined {
  return db
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.orgId, who.orgId), eq(users.id, who.userId)))
    .get();
}

function onlyAgent(agentId: string | undefined): SQL | undefined {
  if (agentId === undefined) return undefined;
  return eq(approvals.agentId, agentId);
}

function decisionOf(kind: AuditKind): "approved" | "denied" {
  if (kind === "approved") return "approved";
  return "denied";
}

/** What a person decided for their own agents since `since`; one agent's with `agentId`. */
function decidedBy(
  db: HeelDb,
  who: Person,
  since: Date,
  rules: RuleSet | null,
  owner: string,
  agentId?: string,
) {
  const ownRules = rules?.owners.get(owner)?.rules ?? [];
  return db
    .select({
      kind: auditLog.kind,
      at: auditLog.at,
      call: approvals.call,
      ruleHash: approvals.ruleHash,
      agentName: agents.name,
    })
    .from(auditLog)
    .innerJoin(approvals, eq(approvals.id, auditLog.approvalId))
    .innerJoin(agents, eq(agents.id, approvals.agentId))
    .where(
      and(
        eq(auditLog.orgId, who.orgId),
        inArray(auditLog.kind, ["approved", "approval_denied"]),
        eq(auditLog.approverId, who.userId),
        gte(auditLog.at, since),
        eq(approvals.ownerId, who.userId),
        eq(approvals.origin, "owner"),
        onlyAgent(agentId),
      ),
    )
    .all()
    .map(
      (row): DecidedCall => ({
        agentName: row.agentName,
        decision: decisionOf(row.kind),
        at: row.at,
        call: row.call as Call,
        askedBy: ownRules.find((rule) => rule.hash === row.ruleHash) ?? null,
      }),
    );
}

/** Kind keys this person dismissed, or rejected as one of heel's proposals. */
function dismissed(db: HeelDb, userId: string): Set<string> {
  return new Set(
    db
      .select({ key: learningDismissals.key })
      .from(learningDismissals)
      .where(eq(learningDismissals.userId, userId))
      .all()
      .map((row) => row.key),
  );
}

/** Kind keys waiting as one of heel's proposals. */
function pendingKinds(db: HeelDb, who: Person, now: Date): Set<string> {
  expireProposals(db, now);
  const keys = new Set<string>();
  const pending = db
    .select({ agentId: ruleProposals.agentId, rules: ruleProposals.rules })
    .from(ruleProposals)
    .where(
      and(
        eq(ruleProposals.orgId, who.orgId),
        eq(ruleProposals.ownerId, who.userId),
        eq(ruleProposals.origin, "heel"),
        eq(ruleProposals.status, "pending"),
      ),
    )
    .all();
  for (const proposal of pending) {
    for (const { rule } of proposal.rules) {
      keys.add(kindKeyOf(proposal.agentId, rule as LearnedRule["rule"]));
    }
  }
  return keys;
}

function learned(
  deps: LearningDeps,
  who: Person,
  now: Date,
  options: { skipPending: boolean; limit?: number; agentId?: string },
): LearnedRule[] {
  if (deps.threshold === null) return [];
  const user = nameOf(deps.db, who);
  if (user === undefined) return [];
  const since = new Date(now.getTime() - LEARNING_WINDOW_DAYS * DAY_MS);
  const skip = dismissed(deps.db, who.userId);
  if (options.skipPending) for (const key of pendingKinds(deps.db, who, now)) skip.add(key);
  return learnRules(decidedBy(deps.db, who, since, deps.rules, user.name), {
    owner: user.name,
    rules: deps.rules,
    threshold: deps.threshold,
    now,
    skip,
    ...(options.limit !== undefined && { limit: options.limit }),
    ...(options.agentId !== undefined && { agentId: options.agentId }),
    standing: (agentId, ruleHash) =>
      deps.db
        .select({ id: standingApprovals.id })
        .from(standingApprovals)
        .where(
          and(
            eq(standingApprovals.orgId, who.orgId),
            eq(standingApprovals.agentId, agentId),
            eq(standingApprovals.ruleHash, ruleHash),
            isNull(standingApprovals.revokedAt),
            gt(standingApprovals.expiresAt, now),
          ),
        )
        .get() !== undefined,
  });
}

/** The rules heel suggests to this person now; none when learning is off. */
export function suggestionsFor(deps: LearningDeps, who: Person, now: Date): LearnedRule[] {
  return learned(deps, who, now, { skipPending: true });
}

/** The same, for one of their agents only (`heel_history`). */
export function suggestionsForAgent(
  deps: LearningDeps,
  who: Person,
  agentId: string,
  now: Date,
): LearnedRule[] {
  return learned(deps, who, now, { skipPending: true, agentId });
}

function offered(
  deps: LearningDeps,
  who: Person,
  now: Date,
  agentId: string | undefined,
): LearnedRule[] {
  if (agentId === undefined) return suggestionsFor(deps, who, now);
  return suggestionsForAgent(deps, who, agentId, now);
}

/**
 * Whether heel would still suggest this proposed rule, checked again when the
 * person adds it: a decision since, or a changed rule, can make it wrong.
 */
export function stillSuggested(
  deps: LearningDeps,
  who: Person,
  agentId: string,
  rule: Record<string, unknown>,
  now: Date,
): boolean {
  const key = learnedKey(agentId, rule);
  return learned(deps, who, now, { skipPending: false, limit: Number.POSITIVE_INFINITY }).some(
    (s) => s.key === key,
  );
}

/**
 * Turns a suggestion into a proposal the person adds with a passkey. The rule
 * is drafted again here from the key alone, never taken from the request.
 * Null when there's no such suggestion now.
 */
export function proposeSuggestion(
  deps: LearningDeps,
  who: Person,
  key: string,
  now: Date,
  /** When an agent asks: only among its own suggestions. */
  agentId?: string,
): ProposeOutcome | null {
  const found = offered(deps, who, now, agentId).find((s) => s.key === key);
  if (found === undefined) return null;
  return proposeRules(
    deps.db,
    { orgId: who.orgId, ownerId: who.userId, agentId: found.agentId },
    {
      rules: [{ rule: found.rule, why: `You ${found.evidence}.` }],
      reason: `heel suggested this from your decisions: ${found.evidence}.`,
    },
    now,
    { by: "heel", before: found.before },
  );
}

function remember(db: HeelDb, userId: string, key: string, now: Date): void {
  db.insert(learningDismissals).values({ userId, key, createdAt: now }).onConflictDoNothing().run();
}

/** Stops offering a suggestion, and others of its kind. True when it was on offer. */
export function dismissSuggestion(
  deps: LearningDeps,
  who: Person,
  key: string,
  now: Date,
): boolean {
  const found = suggestionsFor(deps, who, now).find((s) => s.key === key);
  if (found === undefined) return false;
  remember(deps.db, who.userId, found.kindKey, now);
  return true;
}

/** A rejected heel proposal counts as dismissed, so the same suggestion doesn't come straight back. */
export function rememberRejected(
  db: HeelDb,
  proposal: {
    ownerId: string;
    agentId: string;
    origin: string;
    rules: readonly { rule: Record<string, unknown> }[];
  },
  now: Date,
): void {
  if (proposal.origin !== "heel") return;
  for (const { rule } of proposal.rules) {
    remember(db, proposal.ownerId, kindKeyOf(proposal.agentId, rule as LearnedRule["rule"]), now);
  }
}

/**
 * What `heel_history` tells an agent: its own requests its owner
 * decided, grouped, and the rules heel would suggest for it. Only this agent's
 * calls, and nothing about the owner's rules file, their approvals of other
 * agents, or what a call carried.
 */
export function historyFor(
  deps: LearningDeps,
  agent: { orgId: string; agentId: string; ownerId: string },
  now: Date,
): { decisions: HistoryGroup[]; suggestions: LearnedRule[] } {
  const owner = { orgId: agent.orgId, userId: agent.ownerId };
  const user = nameOf(deps.db, owner);
  if (user === undefined) return { decisions: [], suggestions: [] };
  const since = new Date(now.getTime() - LEARNING_WINDOW_DAYS * DAY_MS);
  const own = decidedBy(deps.db, owner, since, deps.rules, user.name, agent.agentId);
  return {
    decisions: summarizeDecisions(own, now),
    suggestions: suggestionsForAgent(deps, owner, agent.agentId, now),
  };
}
