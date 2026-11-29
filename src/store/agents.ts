import { and, eq, type SQL } from "drizzle-orm";
import type { HeelDb } from "./db.ts";
import { agents } from "./schema/org.ts";

/** What the web pages read and change about agents. */

export type AgentRow = typeof agents.$inferSelect;

/** Every agent in an org, revoked ones too. */
export function orgAgents(db: HeelDb, orgId: string): AgentRow[] {
  return db.select().from(agents).where(eq(agents.orgId, orgId)).all();
}

/** Agents' ids and names in an org; only one owner's when `ownerId` is given. */
export function agentNames(
  db: HeelDb,
  orgId: string,
  ownerId: string | null,
): { id: string; name: string }[] {
  const conditions: SQL[] = [eq(agents.orgId, orgId)];
  if (ownerId !== null) conditions.push(eq(agents.ownerId, ownerId));
  return db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(and(...conditions))
    .all();
}

/** Who owns an agent in an org; null when there is no such agent. */
export function agentOwner(db: HeelDb, orgId: string, agentId: string): string | null {
  const row = db
    .select({ ownerId: agents.ownerId })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
    .get();
  return row?.ownerId ?? null;
}

/** The agent named `name` in an org, live or revoked; null when there is none. */
export function findAgentNamed(
  db: HeelDb,
  orgId: string,
  name: string,
): { id: string; ownerId: string; revokedAt: Date | null } | null {
  return (
    db
      .select({ id: agents.id, ownerId: agents.ownerId, revokedAt: agents.revokedAt })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
      .get() ?? null
  );
}

/** Whether an agent exists, by id, and isn't revoked. */
export function agentIsLive(db: HeelDb, agentId: string): boolean {
  const agent = db
    .select({ revokedAt: agents.revokedAt })
    .from(agents)
    .where(eq(agents.id, agentId))
    .get();
  return agent !== undefined && agent.revokedAt === null;
}

/** Replaces an agent's workdirs as given, unchecked: for removing one, which only takes power away. */
export function saveWorkRoots(db: HeelDb, agentId: string, workRoots: string[]): void {
  db.update(agents).set({ workRoots }).where(eq(agents.id, agentId)).run();
}
