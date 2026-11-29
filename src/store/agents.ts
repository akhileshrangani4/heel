import { and, eq, isNull } from "drizzle-orm";
import { overlaps } from "../gateway/work-root-paths.ts";
import { insertAgentToken, type NewAgentToken, revokeAgentTokens } from "./agent-tokens.ts";
import type { HeelDb, HeelQuery } from "./db.ts";
import { newId } from "./ids.ts";
import { agents, agentTokens, users } from "./schema/org.ts";

/**
 * Agents as heel stores them: a name, an owner, the directories its
 * `heel run` may use, and when it was revoked. src/gateway/agents.ts checks
 * names and paths and issues tokens before calling these.
 */

export type AgentErrorCode = "invalid_name" | "name_taken" | "not_found" | "revoked";

export class AgentError extends Error {
  override readonly name = "AgentError";
  readonly code: AgentErrorCode;
  constructor(code: AgentErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type AgentRow = typeof agents.$inferSelect;

/** The agent with this name, revoked or not. */
export function findAgentByName(db: HeelQuery, orgId: string, name: string): AgentRow | undefined {
  return db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
    .get();
}

/** The agent with this name; throws an AgentError when there is none or it is revoked. */
export function requireLiveAgent(db: HeelQuery, orgId: string, name: string): AgentRow {
  const agent = findAgentByName(db, orgId, name);
  if (!agent) throw new AgentError("not_found", `no agent named "${name}"`);
  if (agent.revokedAt) throw new AgentError("revoked", `agent "${name}" is revoked`);
  return agent;
}

/** A token for an agent the same call creates or picks out by name. */
export type AgentToken = Omit<NewAgentToken, "orgId" | "agentId">;

/**
 * Adds an agent with its first token and returns its id. A name already
 * used, even by a revoked agent, is refused.
 */
export function createAgent(
  db: HeelDb,
  agent: { orgId: string; ownerId: string; name: string },
  token: AgentToken,
  now: Date,
): string {
  return db.transaction((tx) => {
    // Names stay reserved after revocation so audit history keeps one meaning.
    if (findAgentByName(tx, agent.orgId, agent.name)) {
      throw new AgentError("name_taken", `an agent named "${agent.name}" already exists`);
    }
    const agentId = newId("agent");
    tx.insert(agents)
      .values({
        id: agentId,
        orgId: agent.orgId,
        ownerId: agent.ownerId,
        name: agent.name,
        createdAt: now,
        revokedAt: null,
      })
      .run();
    insertAgentToken(tx, { orgId: agent.orgId, agentId, ...token }, now);
    return agentId;
  });
}

/** Revokes a live agent's tokens and stores its new one; returns the agent. */
export function replaceAgentToken(
  db: HeelDb,
  orgId: string,
  name: string,
  token: AgentToken,
  now: Date,
): AgentRow {
  return db.transaction((tx) => {
    const agent = requireLiveAgent(tx, orgId, name);
    revokeAgentTokens(tx, agent.id, now);
    insertAgentToken(tx, { orgId, agentId: agent.id, ...token }, now);
    return agent;
  });
}

/** Revokes an agent and all its tokens. Irreversible: add a new agent instead. */
export function revokeAgent(db: HeelDb, orgId: string, name: string, now: Date): void {
  db.transaction((tx) => {
    const agent = requireLiveAgent(tx, orgId, name);
    tx.update(agents).set({ revokedAt: now }).where(eq(agents.id, agent.id)).run();
    revokeAgentTokens(tx, agent.id, now);
  });
}

export interface AgentSummary {
  id: string;
  name: string;
  ownerId: string;
  /** The owner's name, for people reading `heel agent list`. */
  owner: string;
  /**
   * When the agent's live static token stops working: null when it never
   * expires or there is none (`hasToken` says which).
   */
  tokenExpiresAt: Date | null;
  hasToken: boolean;
  createdAt: Date;
  revokedAt: Date | null;
}

export function listAgents(db: HeelDb, orgId: string): AgentSummary[] {
  const live = new Map(
    db
      .select({ agentId: agentTokens.agentId, expiresAt: agentTokens.expiresAt })
      .from(agentTokens)
      .where(
        and(
          eq(agentTokens.orgId, orgId),
          eq(agentTokens.kind, "static"),
          isNull(agentTokens.revokedAt),
        ),
      )
      .all()
      .map((t) => [t.agentId, t.expiresAt]),
  );
  return listAgentRows(db, orgId).map((row) => ({
    ...row,
    hasToken: live.has(row.id),
    tokenExpiresAt: live.get(row.id) ?? null,
  }));
}

function listAgentRows(db: HeelDb, orgId: string) {
  return db
    .select({
      id: agents.id,
      name: agents.name,
      ownerId: agents.ownerId,
      owner: users.name,
      createdAt: agents.createdAt,
      revokedAt: agents.revokedAt,
    })
    .from(agents)
    .innerJoin(users, eq(users.id, agents.ownerId))
    .where(eq(agents.orgId, orgId))
    .orderBy(agents.name)
    .all();
}

/**
 * The live agent's id, once no root overlaps a root of another owner's
 * agent: the root is writable in the sandbox. Throws an AgentError when the
 * agent is missing or revoked, or a root overlaps.
 */
export function checkWorkRootsFree(
  db: HeelQuery,
  orgId: string,
  name: string,
  workRoots: readonly string[],
): string {
  const agent = requireLiveAgent(db, orgId, name);
  const others = db
    .select({ ownerId: agents.ownerId, workRoots: agents.workRoots })
    .from(agents)
    .where(eq(agents.orgId, orgId))
    .all()
    .filter((a) => a.ownerId !== agent.ownerId)
    .flatMap((a) => a.workRoots);
  for (const root of workRoots) {
    if (others.some((other) => overlaps(root, other))) {
      throw new AgentError(
        "invalid_name",
        `not a usable work root: ${root} (it overlaps another owner's agent)`,
      );
    }
  }
  return agent.id;
}

/** Stores the directories a live agent's `heel run` may use, once `checkWorkRootsFree` passes. */
export function saveWorkRoots(db: HeelDb, orgId: string, name: string, workRoots: string[]): void {
  db.transaction((tx) => {
    const agentId = checkWorkRootsFree(tx, orgId, name, workRoots);
    tx.update(agents).set({ workRoots }).where(eq(agents.id, agentId)).run();
  });
}

/** An agent's work roots; empty for an unknown agent. */
export function workRootsOf(db: HeelDb, agentId: string): string[] {
  const row = db
    .select({ workRoots: agents.workRoots })
    .from(agents)
    .where(eq(agents.id, agentId))
    .get();
  return row?.workRoots ?? [];
}
