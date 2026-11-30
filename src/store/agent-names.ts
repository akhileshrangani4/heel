import { and, eq } from "drizzle-orm";
import type { HeelQuery } from "./db.ts";
import { agents, retiredAgentNames } from "./schema/org.ts";

/**
 * Which agent names are taken. A name is taken while an agent has it, after
 * that agent is revoked, and after it was renamed away from it: rules and
 * audit rows that name it keep one meaning.
 */

/**
 * Whether no agent may take this name. `agentId` is the agent asking, for a
 * rename: it may take back a name it had itself.
 */
export function agentNameTaken(
  db: HeelQuery,
  orgId: string,
  name: string,
  agentId?: string,
): boolean {
  const current = db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
    .get();
  if (current !== undefined) return true;
  const retired = retiredBy(db, orgId, name);
  return retired !== null && retired !== agentId;
}

/** The id of the agent that was renamed away from this name; null when none was. */
export function retiredBy(db: HeelQuery, orgId: string, name: string): string | null {
  const row = db
    .select({ agentId: retiredAgentNames.agentId })
    .from(retiredAgentNames)
    .where(and(eq(retiredAgentNames.orgId, orgId), eq(retiredAgentNames.name, name)))
    .get();
  return row?.agentId ?? null;
}

/** Why a taken name is refused, the same wherever an agent is named. */
export function nameTakenMessage(name: string): string {
  return `the name "${name}" is taken: another agent has it or had it`;
}
