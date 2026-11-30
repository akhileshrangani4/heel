import { createHash, randomBytes } from "node:crypto";
import {
  type AgentTokenKind,
  findTokenByHash,
  insertAgentToken,
  tokenRevocations,
} from "../store/agent-tokens.ts";
import type { HeelDb, HeelTx } from "../store/db.ts";
import type { Failure } from "../util/result.ts";

/**
 * Per-agent bearer tokens.
 * A token is shown once when issued; heel keeps only its SHA-256 (I-03).
 * The `heel_` prefix lets secret scanners recognise a leaked token.
 */

const TOKEN_PREFIX = "heel_";
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^heel_[A-Za-z0-9_-]{43}$/;

/** Pure: true when `text` has the shape of a heel agent token. */
export function isAgentTokenShape(text: string): boolean {
  return TOKEN_PATTERN.test(text);
}

export function generateAgentToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
}

/** Pure: the stored form of a token, lower-case hex SHA-256. */
export function hashAgentToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export type BearerParse =
  | { kind: "token"; token: string }
  | { kind: "missing" }
  | { kind: "malformed" };

/**
 * Pure: reads an `Authorization` header value. Only `Bearer <heel token>` is
 * accepted; anything else, including a provider token, is malformed, so it
 * can never be mistaken for a credential to pass upstream.
 */
export function parseBearer(header: string | undefined): BearerParse {
  if (header === undefined || header.trim() === "") return { kind: "missing" };
  const match = /^Bearer[ ]+(\S+)[ ]*$/i.exec(header);
  const token = match?.[1];
  if (token === undefined || !isAgentTokenShape(token)) return { kind: "malformed" };
  return { kind: "token", token };
}

export type AgentAuthFailure = "missing" | "malformed" | "unknown" | "revoked" | "expired";

export interface AuthenticatedAgent {
  orgId: string;
  agentId: string;
  agentName: string;
  ownerId: string;
  tokenId: string;
  /** The MCP client the token last connected with, self-reported; absent when unknown. */
  clientName?: string | null;
  /** When a static token stops working; null or absent when it never does, and for OAuth tokens. */
  tokenExpiresAt?: Date | null;
}

export type AgentAuthResult = { ok: true; agent: AuthenticatedAgent } | Failure<AgentAuthFailure>;

/**
 * Resolves an `Authorization` header to an agent. Runs first on every agent
 * plane request: a missing, unknown or revoked token stops here, before any
 * rule, lookup or upstream is touched (I-03). A token is revoked when it, its
 * agent, or the agent's owner has been revoked or disabled. An OAuth access
 * token also stops at its expiry, and a refresh token never authenticates a
 * call: it only buys a new pair at the token endpoint.
 */
export function authenticateAgent(
  db: HeelDb,
  header: string | undefined,
  now: Date = new Date(),
): AgentAuthResult {
  const parsed = parseBearer(header);
  if (parsed.kind === "missing") {
    return { ok: false, code: "missing", message: "no agent token was sent" };
  }
  if (parsed.kind === "malformed") {
    return { ok: false, code: "malformed", message: "the agent token isn't a heel token" };
  }
  const row = findTokenByHash(db, hashAgentToken(parsed.token));
  if (!row || row.tokenKind === "oauth_refresh") {
    return { ok: false, code: "unknown", message: "heel issued no such agent token" };
  }
  if (row.tokenRevokedAt || row.agentRevokedAt || row.ownerDisabledAt) {
    return { ok: false, code: "revoked", message: "the agent token was revoked" };
  }
  if (row.tokenExpiresAt !== null && row.tokenExpiresAt.getTime() <= now.getTime()) {
    return { ok: false, code: "expired", message: "the agent token has expired" };
  }
  return {
    ok: true,
    agent: {
      orgId: row.orgId,
      agentId: row.agentId,
      agentName: row.agentName,
      ownerId: row.ownerId,
      tokenId: row.tokenId,
      clientName: row.clientName,
      tokenExpiresAt: expiryToActOn(row.tokenKind, row.tokenExpiresAt),
    },
  };
}

/**
 * OAuth access tokens are short-lived and renew themselves; only a static
 * token's expiry is something a person has to act on.
 */
function expiryToActOn(tokenKind: string, expiresAt: Date | null): Date | null {
  if (tokenKind === "static") return expiresAt;
  return null;
}

/**
 * Issues a new token for an agent inside `tx`; returns the plaintext once.
 * Static by default; OAuth tokens pass their kind and expiry, and a refreshed
 * pair the client name the agent last connected with.
 */
export function issueAgentToken(
  tx: HeelTx,
  agent: { orgId: string; agentId: string },
  now: Date,
  options: { kind?: AgentTokenKind; expiresAt?: Date; clientName?: string | null } = {},
): string {
  const token = generateAgentToken();
  insertAgentToken(
    tx,
    {
      orgId: agent.orgId,
      agentId: agent.agentId,
      tokenHash: hashAgentToken(token),
      kind: options.kind ?? "static",
      expiresAt: options.expiresAt ?? null,
      clientName: options.clientName ?? null,
    },
    now,
  );
  return token;
}

/**
 * Whether an agent a request authenticated earlier may still act: its token,
 * the agent and its owner unrevoked, the token unexpired. Code mode checks
 * it before each call of a script, since a script, a background one above
 * all, can outlive the request that started it.
 */
export function agentStillLive(
  db: HeelDb,
  agent: AuthenticatedAgent,
  now: Date = new Date(),
): boolean {
  const row = tokenRevocations(db, agent.tokenId);
  if (row === undefined) return false;
  if (row.tokenRevokedAt || row.agentRevokedAt || row.ownerDisabledAt) return false;
  return row.tokenExpiresAt === null || row.tokenExpiresAt.getTime() > now.getTime();
}
