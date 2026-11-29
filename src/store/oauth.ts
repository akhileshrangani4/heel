import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { verifierMatches } from "../oauth/rules.ts";
import type { HeelDb, HeelTx } from "./db.ts";
import { newId } from "./ids.ts";
import { agents, agentTokens } from "./schema/org.ts";
import { oauthClients, oauthCodes } from "./schema/sign-in.ts";

/**
 * heel as the OAuth server of its own agent plane: registered clients, the
 * agents their connections act as, one-time codes, and trading a code or a
 * refresh token for a new token pair.
 */

export type ClientRow = typeof oauthClients.$inferSelect;
export type OAuthCodeInsert = typeof oauthCodes.$inferInsert;

/** The agent a new token pair is for. */
export interface TokenAgent {
  orgId: string;
  agentId: string;
}

function clientUsed(db: HeelDb, clientId: string): boolean {
  return (
    db.select({ id: agents.id }).from(agents).where(eq(agents.oauthClientId, clientId)).get() !==
      undefined ||
    db
      .select({ hash: oauthCodes.codeHash })
      .from(oauthCodes)
      .where(eq(oauthCodes.clientId, clientId))
      .get() !== undefined
  );
}

/** Drops clients registered before `before` that no agent and no code points at. */
export function pruneUnusedClients(db: HeelDb, orgId: string, before: Date): void {
  const old = db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(and(eq(oauthClients.orgId, orgId), lt(oauthClients.createdAt, before)))
    .all();
  for (const client of old) {
    if (!clientUsed(db, client.id))
      db.delete(oauthClients).where(eq(oauthClients.id, client.id)).run();
  }
}

/** How many clients registered after `since` no agent and no code points at. */
export function unusedClientsSince(db: HeelDb, orgId: string, since: Date): number {
  return db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(and(eq(oauthClients.orgId, orgId), gt(oauthClients.createdAt, since)))
    .all()
    .filter((client) => !clientUsed(db, client.id)).length;
}

export function addClient(db: HeelDb, row: ClientRow): void {
  db.insert(oauthClients).values(row).run();
}

export function findClient(db: HeelDb, orgId: string, clientId: string): ClientRow | null {
  return (
    db
      .select()
      .from(oauthClients)
      .where(and(eq(oauthClients.orgId, orgId), eq(oauthClients.id, clientId)))
      .get() ?? null
  );
}

/** A person's live (unrevoked) agent connected from this client, or null. */
export function clientAgent(
  db: HeelDb | HeelTx,
  input: { orgId: string; ownerId: string; clientId: string },
): { id: string; name: string } | null {
  return (
    db
      .select({ id: agents.id, name: agents.name })
      .from(agents)
      .where(
        and(
          eq(agents.orgId, input.orgId),
          eq(agents.ownerId, input.ownerId),
          eq(agents.oauthClientId, input.clientId),
          isNull(agents.revokedAt),
        ),
      )
      .get() ?? null
  );
}

export function agentNameTaken(db: HeelDb | HeelTx, orgId: string, name: string): boolean {
  return (
    db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
      .get() !== undefined
  );
}

/** Adds the agent a person's connection from a client acts as; returns its id. */
export function addClientAgent(
  tx: HeelTx,
  input: { orgId: string; ownerId: string; name: string; clientId: string; now: Date },
): string {
  const agentId = newId("agent");
  tx.insert(agents)
    .values({
      id: agentId,
      orgId: input.orgId,
      ownerId: input.ownerId,
      name: input.name,
      oauthClientId: input.clientId,
      createdAt: input.now,
    })
    .run();
  return agentId;
}

export function addOAuthCode(tx: HeelTx, row: OAuthCodeInsert): void {
  tx.insert(oauthCodes).values(row).run();
}

/**
 * Redeems a code in one immediate transaction. The code works once, before
 * it expires, for the client and redirect URI it was issued to, and only
 * with the verifier its challenge came from. It is marked used and `issue`
 * runs in the same transaction. Null, with nothing written, when it fails.
 */
export function redeemOAuthCode<T>(
  db: HeelDb,
  input: {
    orgId: string;
    codeHash: string;
    clientId: string;
    redirectUri: string;
    verifier: string;
    now: Date;
  },
  issue: (tx: HeelTx, agent: TokenAgent) => T,
): T | null {
  return db.transaction(
    (tx) => {
      const row = tx
        .select()
        .from(oauthCodes)
        .where(and(eq(oauthCodes.orgId, input.orgId), eq(oauthCodes.codeHash, input.codeHash)))
        .get();
      if (row === undefined || row.usedAt !== null) return null;
      if (row.expiresAt.getTime() <= input.now.getTime()) return null;
      if (row.clientId !== input.clientId || row.redirectUri !== input.redirectUri) return null;
      if (!verifierMatches(input.verifier, row.codeChallenge)) return null;
      tx.update(oauthCodes)
        .set({ usedAt: input.now })
        .where(eq(oauthCodes.codeHash, row.codeHash))
        .run();
      return issue(tx, { orgId: row.orgId, agentId: row.agentId });
    },
    { behavior: "immediate" },
  );
}

/**
 * Rotates a refresh token in one immediate transaction: a live one (not
 * revoked, its agent not revoked, not expired) is revoked and `issue` runs
 * in the same transaction, so a stolen one works at most once. Null, with
 * nothing written, when the token is unknown, used, revoked or expired.
 */
export function rotateRefreshToken<T>(
  db: HeelDb,
  input: { orgId: string; tokenHash: string; now: Date },
  issue: (tx: HeelTx, agent: TokenAgent) => T,
): T | null {
  return db.transaction(
    (tx) => {
      const row = tx
        .select({
          id: agentTokens.id,
          agentId: agentTokens.agentId,
          kind: agentTokens.kind,
          expiresAt: agentTokens.expiresAt,
          revokedAt: agentTokens.revokedAt,
          agentRevokedAt: agents.revokedAt,
        })
        .from(agentTokens)
        .innerJoin(agents, eq(agents.id, agentTokens.agentId))
        .where(and(eq(agentTokens.orgId, input.orgId), eq(agentTokens.tokenHash, input.tokenHash)))
        .get();
      const live =
        row !== undefined &&
        row.kind === "oauth_refresh" &&
        row.revokedAt === null &&
        row.agentRevokedAt === null &&
        row.expiresAt !== null &&
        row.expiresAt.getTime() > input.now.getTime();
      if (!live) return null;
      tx.update(agentTokens).set({ revokedAt: input.now }).where(eq(agentTokens.id, row.id)).run();
      return issue(tx, { orgId: input.orgId, agentId: row.agentId });
    },
    { behavior: "immediate" },
  );
}
