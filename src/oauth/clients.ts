import { isValidAgentName, NAME_FORM } from "../gateway/agents.ts";
import { agentNameTaken, nameTakenMessage } from "../store/agent-names.ts";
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
 * free name from what the client calls itself. The consent page fills its
 * name field with this, and the person may change it.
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
    if (!agentNameTaken(tx, input.orgId, name)) return { name, existing: false };
  }
  return null;
}

/** Why an agent can't take this name, the same checks as `heel agent add`; null when it can. */
export function agentNameProblem(
  db: HeelTx | HeelDb,
  orgId: string,
  name: string,
): Failure<"invalid_name" | "name_taken"> | null {
  if (!isValidAgentName(name)) return { ok: false, code: "invalid_name", message: NAME_FORM };
  if (agentNameTaken(db, orgId, name)) {
    return { ok: false, code: "name_taken", message: nameTakenMessage(name) };
  }
  return null;
}

/**
 * The agent a person's connection from this client acts as, named exactly
 * as the person's passkey signed. Connecting the same client again reuses
 * its agent, so its history, counts and grants carry over. Nothing is
 * written when the name is refused, so the caller's transaction commits
 * nothing.
 */
export function agentForClient(
  tx: HeelTx,
  input: { orgId: string; ownerId: string; client: ClientRow; name: string; now: Date },
):
  | { ok: true; agentId: string; name: string }
  | Failure<"invalid_name" | "name_taken" | "agent_changed"> {
  const existing = clientAgent(tx, {
    orgId: input.orgId,
    ownerId: input.ownerId,
    clientId: input.client.id,
  });
  if (existing !== null) {
    if (existing.name === input.name) {
      return { ok: true, agentId: existing.id, name: existing.name };
    }
    return {
      ok: false,
      code: "agent_changed",
      message: `This app now connects as ${existing.name}. Reload the page and try again.`,
    };
  }
  const problem = agentNameProblem(tx, input.orgId, input.name);
  if (problem !== null) return problem;
  const agentId = addClientAgent(tx, {
    orgId: input.orgId,
    ownerId: input.ownerId,
    name: input.name,
    clientId: input.client.id,
    now: input.now,
  });
  return { ok: true, agentId, name: input.name };
}
