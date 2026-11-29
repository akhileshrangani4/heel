import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { hashAgentToken, issueAgentToken } from "../gateway/agent-tokens.ts";
import type { HeelDb, HeelTx } from "../store/db.ts";
import { agents, agentTokens } from "../store/schema/org.ts";
import { oauthCodes } from "../store/schema/sign-in.ts";
import { OAuthError } from "./clients.ts";
import {
  ACCESS_TOKEN_TTL_MS,
  CODE_TTL_MS,
  REFRESH_TOKEN_TTL_MS,
  verifierMatches,
} from "./rules.ts";

/**
 * OAuth codes and token pairs. Access and refresh tokens are
 * ordinary heel agent tokens with a kind and an expiry, so revoking an agent
 * (`heel agent revoke`) cuts off its OAuth tokens too.
 */

function hashCode(code: string): string {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

/** Issues a one-time code for an agent, bound to the redirect URI and PKCE challenge. */
export function issueCode(
  tx: HeelTx,
  input: {
    orgId: string;
    clientId: string;
    agentId: string;
    redirectUri: string;
    codeChallenge: string;
    now: Date;
  },
): string {
  const code = randomBytes(32).toString("base64url");
  tx.insert(oauthCodes)
    .values({
      codeHash: hashCode(code),
      orgId: input.orgId,
      clientId: input.clientId,
      agentId: input.agentId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      createdAt: input.now,
      expiresAt: new Date(input.now.getTime() + CODE_TTL_MS),
    })
    .run();
  return code;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

function issuePair(tx: HeelTx, agent: { orgId: string; agentId: string }, now: Date): TokenPair {
  return {
    accessToken: issueAgentToken(tx, agent, now, {
      kind: "oauth_access",
      expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_MS),
    }),
    refreshToken: issueAgentToken(tx, agent, now, {
      kind: "oauth_refresh",
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
    }),
    expiresInSeconds: ACCESS_TOKEN_TTL_MS / 1_000,
  };
}

/**
 * Trades a code for a token pair. The code works once, within a minute, for
 * the client and redirect URI it was issued to, and only with the verifier
 * its challenge came from.
 */
export function redeemCode(
  db: HeelDb,
  input: {
    orgId: string;
    clientId: string;
    code: string;
    redirectUri: string;
    verifier: string;
    now: Date;
  },
): TokenPair {
  return db.transaction(
    (tx) => {
      const row = tx
        .select()
        .from(oauthCodes)
        .where(
          and(eq(oauthCodes.orgId, input.orgId), eq(oauthCodes.codeHash, hashCode(input.code))),
        )
        .get();
      const invalid = new OAuthError(
        "invalid_grant",
        "the code is unknown, used, expired or not yours",
      );
      if (row === undefined || row.usedAt !== null) throw invalid;
      if (row.expiresAt.getTime() <= input.now.getTime()) throw invalid;
      if (row.clientId !== input.clientId || row.redirectUri !== input.redirectUri) throw invalid;
      if (!verifierMatches(input.verifier, row.codeChallenge)) throw invalid;
      tx.update(oauthCodes)
        .set({ usedAt: input.now })
        .where(eq(oauthCodes.codeHash, row.codeHash))
        .run();
      return issuePair(tx, { orgId: row.orgId, agentId: row.agentId }, input.now);
    },
    { behavior: "immediate" },
  );
}

/**
 * Trades a refresh token for a new pair. The old refresh token is revoked in
 * the same transaction (rotation), so a stolen one works at most once.
 */
export function refreshTokens(
  db: HeelDb,
  input: { orgId: string; refreshToken: string; now: Date },
): TokenPair {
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
        .where(
          and(
            eq(agentTokens.orgId, input.orgId),
            eq(agentTokens.tokenHash, hashAgentToken(input.refreshToken)),
          ),
        )
        .get();
      const live =
        row !== undefined &&
        row.kind === "oauth_refresh" &&
        row.revokedAt === null &&
        row.agentRevokedAt === null &&
        row.expiresAt !== null &&
        row.expiresAt.getTime() > input.now.getTime();
      if (!live)
        throw new OAuthError(
          "invalid_grant",
          "the refresh token is unknown, used, revoked or expired",
        );
      tx.update(agentTokens).set({ revokedAt: input.now }).where(eq(agentTokens.id, row.id)).run();
      return issuePair(tx, { orgId: input.orgId, agentId: row.agentId }, input.now);
    },
    { behavior: "immediate" },
  );
}
