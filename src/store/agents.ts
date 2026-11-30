import { and, eq, isNull, type SQL } from "drizzle-orm";
import { overlaps } from "../gateway/work-root-paths.ts";
import type { Failure } from "../util/result.ts";
import { agentNameTaken, nameTakenMessage } from "./agent-names.ts";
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

/**
 * A refused agent change, thrown where a void change fails inside its
 * transaction (`revokeAgent`, `saveWorkRoots`) and by src/gateway/agents.ts.
 */
export class AgentError extends Error {
  override readonly name = "AgentError";
  readonly code: AgentErrorCode;
  constructor(code: AgentErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export type AgentRow = typeof agents.$inferSelect;

/** The agent with this name, revoked or not; null when there is none. */
export function findAgentByName(db: HeelQuery, orgId: string, name: string): AgentRow | null {
  return (
    db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
      .get() ?? null
  );
}

type LiveAgent = { ok: true; agent: AgentRow } | Failure<"not_found" | "revoked">;

/** The agent with this name, unless there is none or it is revoked. */
export function liveAgent(db: HeelQuery, orgId: string, name: string): LiveAgent {
  const agent = findAgentByName(db, orgId, name);
  if (!agent) return { ok: false, code: "not_found", message: `no agent named "${name}"` };
  if (agent.revokedAt) return { ok: false, code: "revoked", message: `agent "${name}" is revoked` };
  return { ok: true, agent };
}

/** A token for an agent the same call creates or picks out by name. */
export type AgentToken = Omit<NewAgentToken, "orgId" | "agentId">;

type CreatedAgent = { ok: true; agentId: string } | Failure<"name_taken">;

/**
 * Adds an agent with its first token and returns its id. A name already
 * used, even by a revoked agent or one renamed since, is refused before
 * anything is written.
 */
export function createAgent(
  db: HeelDb,
  agent: { orgId: string; ownerId: string; name: string },
  token: AgentToken,
  now: Date,
): CreatedAgent {
  return db.transaction((tx): CreatedAgent => {
    // Names stay reserved after revocation so audit history keeps one meaning.
    if (agentNameTaken(tx, agent.orgId, agent.name)) {
      return { ok: false, code: "name_taken", message: nameTakenMessage(agent.name) };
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
    return { ok: true, agentId };
  });
}

/**
 * Revokes a live agent's tokens and stores its new one; returns the agent.
 * A missing or revoked agent is refused before anything is written.
 */
export function replaceAgentToken(
  db: HeelDb,
  orgId: string,
  name: string,
  token: AgentToken,
  now: Date,
): LiveAgent {
  return db.transaction((tx): LiveAgent => {
    const live = liveAgent(tx, orgId, name);
    if (!live.ok) return live;
    revokeAgentTokens(tx, live.agent, now);
    insertAgentToken(tx, { orgId, agentId: live.agent.id, ...token }, now);
    return live;
  });
}

/**
 * Revokes an agent and all its tokens. Irreversible: add a new agent instead.
 * Throws an AgentError when the agent is missing or already revoked.
 */
export function revokeAgent(db: HeelDb, orgId: string, name: string, now: Date): void {
  db.transaction((tx) => {
    const live = liveAgent(tx, orgId, name);
    if (!live.ok) throw new AgentError(live.code, live.message);
    tx.update(agents).set({ revokedAt: now }).where(eq(agents.id, live.agent.id)).run();
    revokeAgentTokens(tx, live.agent, now);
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
 * agent: the root is writable in the sandbox. Refused when the agent is
 * missing or revoked, or a root overlaps.
 */
export function checkWorkRootsFree(
  db: HeelQuery,
  orgId: string,
  name: string,
  workRoots: readonly string[],
): { ok: true; agentId: string } | Failure<"not_found" | "revoked" | "invalid_name"> {
  const live = liveAgent(db, orgId, name);
  if (!live.ok) return live;
  const others = orgAgents(db, orgId)
    .filter((a) => a.ownerId !== live.agent.ownerId)
    .flatMap((a) => a.workRoots);
  const overlapping = workRoots.find((root) => others.some((other) => overlaps(root, other)));
  if (overlapping !== undefined) {
    return {
      ok: false,
      code: "invalid_name",
      message: `not a usable work root: ${overlapping} (it overlaps another owner's agent)`,
    };
  }
  return { ok: true, agentId: live.agent.id };
}

/**
 * Stores the directories a live agent's `heel run` may use, once
 * `checkWorkRootsFree` passes; throws an AgentError when it doesn't.
 */
export function saveWorkRoots(db: HeelDb, orgId: string, name: string, workRoots: string[]): void {
  db.transaction((tx) => {
    const free = checkWorkRootsFree(tx, orgId, name, workRoots);
    if (!free.ok) throw new AgentError(free.code, free.message);
    saveWorkRootsUnchecked(tx, orgId, free.agentId, workRoots);
  });
}

/**
 * Replaces an agent's work roots as given, without `checkWorkRootsFree`: for
 * removing one, which only takes power away, or roots already checked.
 */
export function saveWorkRootsUnchecked(
  db: HeelQuery,
  orgId: string,
  agentId: string,
  workRoots: string[],
): void {
  db.update(agents)
    .set({ workRoots })
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
    .run();
}

/** An agent's work roots; empty for an agent the org doesn't have. */
export function workRootsOf(db: HeelDb, orgId: string, agentId: string): string[] {
  const row = db
    .select({ workRoots: agents.workRoots })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
    .get();
  return row?.workRoots ?? [];
}

/** Every agent in an org, revoked ones too. */
export function orgAgents(db: HeelQuery, orgId: string): AgentRow[] {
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

/** Whether an org has an agent with this id that isn't revoked. */
export function agentIsLive(db: HeelDb, orgId: string, agentId: string): boolean {
  const agent = db
    .select({ revokedAt: agents.revokedAt })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
    .get();
  return agent !== undefined && agent.revokedAt === null;
}
