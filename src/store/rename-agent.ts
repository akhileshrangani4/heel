import { and, eq, sql } from "drizzle-orm";
import type { Failure } from "../util/result.ts";
import { agentNameTaken, nameTakenMessage, retiredBy } from "./agent-names.ts";
import { liveAgent } from "./agents.ts";
import type { HeelDb, HeelTx } from "./db.ts";
import { countEvents } from "./schema/controls.ts";
import { agents, retiredAgentNames } from "./schema/org.ts";
import { type ProposedRule, ruleProposals } from "./schema/proposals.ts";

/**
 * Renaming an agent. Every record heel keeps about an agent (tokens, grants,
 * approvals, the audit log, workdirs) points at its id, so those carry over
 * as they are. Three things hold the name itself and change with it: the
 * agent row, heel's own pending rule suggestions for it, and the facts its
 * recent calls stored for count conditions. The old name stays reserved.
 */

export type RenamedAgent =
  | { ok: true; agentId: string; ownerId: string; from: string; to: string }
  | Failure<"not_found" | "revoked" | "name_taken" | "invalid_name">;

/**
 * Renames a live agent. A missing or revoked agent, the same name, or a name
 * that's taken (by any agent, revoked, or renamed away from) is refused
 * before anything is written. The caller has checked the name's form.
 */
export function renameAgentRow(
  db: HeelDb,
  input: { orgId: string; from: string; to: string },
  now: Date,
): RenamedAgent {
  const { orgId, from, to } = input;
  return db.transaction((tx): RenamedAgent => {
    const live = liveAgent(tx, orgId, from);
    if (!live.ok) return live;
    const agentId = live.agent.id;
    if (from === to) {
      return { ok: false, code: "invalid_name", message: `"${from}" already has that name` };
    }
    if (agentNameTaken(tx, orgId, to, agentId)) {
      return { ok: false, code: "name_taken", message: nameTakenMessage(to) };
    }
    // Taking back a name it had before: it's live again, so no longer retired.
    if (retiredBy(tx, orgId, to) === agentId) {
      tx.delete(retiredAgentNames)
        .where(and(eq(retiredAgentNames.orgId, orgId), eq(retiredAgentNames.name, to)))
        .run();
    }
    tx.insert(retiredAgentNames).values({ orgId, name: from, agentId, retiredAt: now }).run();
    tx.update(agents).set({ name: to }).where(eq(agents.id, agentId)).run();
    renameInSuggestions(tx, agentId, from, to);
    // A count condition re-checks these facts, so a rule moved to the new name keeps its count.
    tx.update(countEvents)
      .set({ fields: sql`json_set(${countEvents.fields}, '$.agent', ${to})` })
      .where(
        and(
          eq(countEvents.agentId, agentId),
          sql`json_extract(${countEvents.fields}, '$.agent') = ${from}`,
        ),
      )
      .run();
    return { ok: true, agentId, ownerId: live.agent.ownerId, from, to };
  });
}

/** heel's pending suggestions draft `agent: <name>`; they name the new one. */
function renameInSuggestions(tx: HeelTx, agentId: string, from: string, to: string): void {
  const pending = tx
    .select({ id: ruleProposals.id, rules: ruleProposals.rules })
    .from(ruleProposals)
    .where(
      and(
        eq(ruleProposals.agentId, agentId),
        eq(ruleProposals.origin, "heel"),
        eq(ruleProposals.status, "pending"),
      ),
    )
    .all();
  for (const proposal of pending) {
    const rules = proposal.rules.map((proposed) => renamedRule(proposed, from, to));
    tx.update(ruleProposals).set({ rules }).where(eq(ruleProposals.id, proposal.id)).run();
  }
}

/** Pure: the rule with `agent: from` as `agent: to`; any other rule as it is. */
function renamedRule(proposed: ProposedRule, from: string, to: string): ProposedRule {
  const match = proposed.rule["match"];
  if (typeof match !== "object" || match === null) return proposed;
  const conditions = match as Record<string, unknown>;
  if (conditions["agent"] !== from) return proposed;
  return { ...proposed, rule: { ...proposed.rule, match: { ...conditions, agent: to } } };
}
