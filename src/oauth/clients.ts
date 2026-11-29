import { isValidAgentName } from "../gateway/agents.ts";
import { findAgentByName } from "../store/agents.ts";
import type { HeelDb, HeelTx } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import {
  addClient,
  addClientAgent,
  type ClientRow,
  clientAgent,
  pruneUnusedClients,
  unusedClientsSince,
} from "../store/oauth.ts";
import type { Failure } from "../util/result.ts";
import { agentNameFor, redirectUriProblem } from "./rules.ts";

/**
 * OAuth clients: registering one, and the agent a person's connection from it
 * acts as. tokens.ts trades codes and refresh tokens for token pairs.
 */

/** A registered client nobody connected with is dropped after this. */
const UNUSED_CLIENT_MS = 24 * 60 * 60 * 1000;
/**
 * At most this many clients registered in the last day and never used: with
 * heel on the public internet (a Cloudflare tunnel), registration is
 * open to anyone, and each one is a row.
 */
export const MAX_UNUSED_CLIENTS = 50;

/**
 * Dynamic client registration (RFC 7591), for public clients only. A
 * failure's code is the RFC 7591 error the client is sent.
 */
export function registerClient(
  db: HeelDb,
  input: { orgId: string; name: string; redirectUris: readonly string[]; now: Date },
): { ok: true; client: ClientRow } | Failure<"invalid_redirect_uri" | "temporarily_unavailable"> {
  if (input.redirectUris.length === 0 || input.redirectUris.length > 5) {
    return { ok: false, code: "invalid_redirect_uri", message: "register 1 to 5 redirect URIs" };
  }
  for (const uri of input.redirectUris) {
    const problem = redirectUriProblem(uri);
    if (problem !== null) {
      return { ok: false, code: "invalid_redirect_uri", message: `${uri}: ${problem}` };
    }
  }
  const dayAgo = new Date(input.now.getTime() - UNUSED_CLIENT_MS);
  pruneUnusedClients(db, input.orgId, dayAgo);
  if (unusedClientsSince(db, input.orgId, dayAgo) >= MAX_UNUSED_CLIENTS) {
    return {
      ok: false,
      code: "temporarily_unavailable",
      message: "too many clients registered without being used; try again later",
    };
  }
  const row: ClientRow = {
    id: newId("oauthClient"),
    orgId: input.orgId,
    name: input.name.trim().slice(0, 80) || "MCP client",
    redirectUris: [...input.redirectUris],
    createdAt: input.now,
  };
  addClient(db, row);
  return { ok: true, client: row };
}

/** The nth name tried for a client's agent: "claude", then "claude-2", "claude-3". */
function nthName(base: string, n: number): string {
  if (n === 1) return base;
  return `${base}-${n}`;
}

/**
 * The agent a connection will act as, without creating it: this client's
 * live agent for the person if there is one (`existing`), else the first
 * free name from what the client calls itself. The consent page shows this,
 * so what the person approves is the agent they get.
 */
export function plannedAgentForClient(
  tx: HeelTx | HeelDb,
  input: { orgId: string; ownerId: string; client: ClientRow },
): { name: string; existing: boolean } | null {
  const existing = clientAgent(tx, {
    orgId: input.orgId,
    ownerId: input.ownerId,
    clientId: input.client.id,
  });
  if (existing !== null) return { name: existing.name, existing: true };
  const base = agentNameFor(input.client.name);
  for (let n = 1; n < 100; n++) {
    const name = nthName(base, n);
    if (!isValidAgentName(name)) continue;
    if (findAgentByName(tx, input.orgId, name) === null) return { name, existing: false };
  }
  return null;
}

/**
 * The agent a person's connection from this client acts as. Connecting the
 * same client again reuses its agent, so its history, counts and grants
 * carry over; otherwise a new agent is named after the client ("claude",
 * then "claude-2", …). It runs in the caller's transaction, so running out
 * of names throws: the consent page already found a free one.
 */
export function agentForClient(
  tx: HeelTx,
  input: { orgId: string; ownerId: string; client: ClientRow; now: Date },
): { agentId: string; name: string } {
  const existing = clientAgent(tx, {
    orgId: input.orgId,
    ownerId: input.ownerId,
    clientId: input.client.id,
  });
  if (existing !== null) return { agentId: existing.id, name: existing.name };
  const base = agentNameFor(input.client.name);
  for (let n = 1; n < 100; n++) {
    const name = nthName(base, n);
    if (!isValidAgentName(name)) continue;
    if (findAgentByName(tx, input.orgId, name) !== null) continue;
    const agentId = addClientAgent(tx, {
      orgId: input.orgId,
      ownerId: input.ownerId,
      name,
      clientId: input.client.id,
      now: input.now,
    });
    return { agentId, name };
  }
  throw new Error("no free agent name for this client");
}
