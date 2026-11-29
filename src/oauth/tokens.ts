import { createHash, randomBytes } from "node:crypto";
import { hashAgentToken, issueAgentToken } from "../gateway/agent-tokens.ts";
import type { HeelDb, HeelTx } from "../store/db.ts";
import {
  addOAuthCode,
  redeemOAuthCode,
  rotateRefreshToken,
  type TokenAgent,
} from "../store/oauth.ts";
import { OAuthError } from "./clients.ts";
import { ACCESS_TOKEN_TTL_MS, CODE_TTL_MS, REFRESH_TOKEN_TTL_MS } from "./rules.ts";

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
  addOAuthCode(tx, {
    codeHash: hashCode(code),
    orgId: input.orgId,
    clientId: input.clientId,
    agentId: input.agentId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    createdAt: input.now,
    expiresAt: new Date(input.now.getTime() + CODE_TTL_MS),
  });
  return code;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

function issuePair(tx: HeelTx, agent: TokenAgent, now: Date): TokenPair {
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
  const pair = redeemOAuthCode(
    db,
    {
      orgId: input.orgId,
      codeHash: hashCode(input.code),
      clientId: input.clientId,
      redirectUri: input.redirectUri,
      verifier: input.verifier,
      now: input.now,
    },
    (tx, agent) => issuePair(tx, agent, input.now),
  );
  if (pair === null) {
    throw new OAuthError("invalid_grant", "the code is unknown, used, expired or not yours");
  }
  return pair;
}

/**
 * Trades a refresh token for a new pair. The old refresh token is revoked in
 * the same transaction (rotation), so a stolen one works at most once.
 */
export function refreshTokens(
  db: HeelDb,
  input: { orgId: string; refreshToken: string; now: Date },
): TokenPair {
  const pair = rotateRefreshToken(
    db,
    { orgId: input.orgId, tokenHash: hashAgentToken(input.refreshToken), now: input.now },
    (tx, agent) => issuePair(tx, agent, input.now),
  );
  if (pair === null) {
    throw new OAuthError("invalid_grant", "the refresh token is unknown, used, revoked or expired");
  }
  return pair;
}
