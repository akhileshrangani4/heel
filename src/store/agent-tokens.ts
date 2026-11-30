import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import type { HeelDb, HeelQuery, HeelTx } from "./db.ts";
import { newId } from "./ids.ts";
import { type AgentTokenKind, agents, agentTokens, users } from "./schema/org.ts";

/**
 * Agent bearer tokens as heel stores them: only each token's hash, with its
 * agent, kind and expiry. src/gateway/agent-tokens.ts makes the tokens and
 * decides whether one lets a request in.
 */

export type { AgentTokenKind };

/** A token to store; the plaintext stays with the caller, who shows it once. */
export interface NewAgentToken {
  orgId: string;
  agentId: string;
  tokenHash: string;
  kind: AgentTokenKind;
  expiresAt: Date | null;
  /** The MCP client the token starts out with; null until a request names one. */
  clientName?: string | null;
}

export function insertAgentToken(db: HeelQuery, token: NewAgentToken, now: Date): void {
  db.insert(agentTokens)
    .values({
      id: newId("agentToken"),
      orgId: token.orgId,
      agentId: token.agentId,
      tokenHash: token.tokenHash,
      kind: token.kind,
      expiresAt: token.expiresAt,
      clientName: token.clientName ?? null,
      createdAt: now,
      revokedAt: null,
    })
    .run();
}

export function revokeAgentTokens(
  tx: HeelTx,
  agent: { orgId: string; id: string },
  now: Date,
): void {
  tx.update(agentTokens)
    .set({ revokedAt: now })
    .where(
      and(
        eq(agentTokens.orgId, agent.orgId),
        eq(agentTokens.agentId, agent.id),
        isNull(agentTokens.revokedAt),
      ),
    )
    .run();
}

/**
 * The token with this hash, with its agent and the agent's owner, revoked or
 * not; undefined for a hash heel never issued.
 * Any org's: the token is how heel learns the org.
 */
export function findTokenByHash(db: HeelDb, tokenHash: string) {
  return db
    .select({
      tokenId: agentTokens.id,
      tokenRevokedAt: agentTokens.revokedAt,
      tokenKind: agentTokens.kind,
      tokenExpiresAt: agentTokens.expiresAt,
      orgId: agents.orgId,
      agentId: agents.id,
      agentName: agents.name,
      agentRevokedAt: agents.revokedAt,
      ownerId: agents.ownerId,
      ownerDisabledAt: users.disabledAt,
      clientName: agentTokens.clientName,
    })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .innerJoin(users, eq(users.id, agents.ownerId))
    .where(eq(agentTokens.tokenHash, tokenHash))
    .get();
}

/**
 * When a token, its agent and the agent's owner were revoked or disabled,
 * and when the token expires.
 * Any org's: the id is of a token heel already found by its hash.
 */
export function tokenRevocations(db: HeelDb, tokenId: string) {
  return db
    .select({
      tokenRevokedAt: agentTokens.revokedAt,
      tokenExpiresAt: agentTokens.expiresAt,
      agentRevokedAt: agents.revokedAt,
      ownerDisabledAt: users.disabledAt,
    })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .innerJoin(users, eq(users.id, agents.ownerId))
    .where(eq(agentTokens.id, tokenId))
    .get();
}

/**
 * Records the MCP client a token last connected with, as the client names itself.
 * Any org's: the id is of a token heel already found by its hash.
 */
export function setTokenClientName(db: HeelDb, tokenId: string, clientName: string): void {
  db.update(agentTokens).set({ clientName }).where(eq(agentTokens.id, tokenId)).run();
}

/**
 * The MCP client an agent's newest named token last connected with, or null
 * when none has named one.
 */
export function latestClientName(
  db: HeelQuery,
  agent: { orgId: string; agentId: string },
): string | null {
  const row = db
    .select({ clientName: agentTokens.clientName })
    .from(agentTokens)
    .where(
      and(
        eq(agentTokens.orgId, agent.orgId),
        eq(agentTokens.agentId, agent.agentId),
        isNotNull(agentTokens.clientName),
      ),
    )
    .orderBy(desc(agentTokens.createdAt))
    .limit(1)
    .get();
  return row?.clientName ?? null;
}

/** The agent a stored token belongs to, as a request authenticated with it would see it. */
export interface TokenAgent {
  orgId: string;
  agentId: string;
  agentName: string;
  ownerId: string;
  tokenId: string;
  clientName: string | null;
}

/**
 * The agent a stored token belongs to, revoked or not; null for an unknown token.
 * Any org's: the id is of a token heel already found by its hash.
 */
export function agentOfToken(db: HeelDb, tokenId: string): TokenAgent | null {
  const row = db
    .select({
      orgId: agents.orgId,
      agentId: agents.id,
      agentName: agents.name,
      ownerId: agents.ownerId,
      clientName: agentTokens.clientName,
    })
    .from(agentTokens)
    .innerJoin(agents, eq(agents.id, agentTokens.agentId))
    .where(eq(agentTokens.id, tokenId))
    .get();
  if (row === undefined) return null;
  return { ...row, tokenId };
}
