import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { isValidAgentName } from "../gateway/agents.ts";
import type { HeelDb, HeelTx } from "../store/db.ts";
import { newId } from "../store/ids.ts";
import { agents } from "../store/schema/org.ts";
import { oauthClients, oauthCodes } from "../store/schema/sign-in.ts";
import { agentNameFor, redirectUriProblem } from "./rules.ts";

/**
 * OAuth clients: registering one, and the agent a person's connection from it
 * acts as. tokens.ts trades codes and refresh tokens for token pairs.
 */

export type ClientRow = typeof oauthClients.$inferSelect;

export class OAuthError extends Error {
  override readonly name = "OAuthError";
  /** The RFC 6749 / 7591 error code returned to the client. */
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** A registered client nobody connected with is dropped after this. */
const UNUSED_CLIENT_MS = 24 * 60 * 60 * 1000;
/**
 * At most this many clients registered in the last day and never used: with
 * heel on the public internet (a Cloudflare tunnel), registration is
 * open to anyone, and each one is a row.
 */
export const MAX_UNUSED_CLIENTS = 50;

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

/** Drops clients registered over a day ago that no agent and no code points at. */
function pruneUnusedClients(db: HeelDb, orgId: string, now: Date): void {
  const old = db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(
      and(
        eq(oauthClients.orgId, orgId),
        lt(oauthClients.createdAt, new Date(now.getTime() - UNUSED_CLIENT_MS)),
      ),
    )
    .all();
  for (const client of old) {
    if (!clientUsed(db, client.id))
      db.delete(oauthClients).where(eq(oauthClients.id, client.id)).run();
  }
}

/** Dynamic client registration (RFC 7591), for public clients only. */
export function registerClient(
  db: HeelDb,
  input: { orgId: string; name: string; redirectUris: readonly string[]; now: Date },
): ClientRow {
  if (input.redirectUris.length === 0 || input.redirectUris.length > 5) {
    throw new OAuthError("invalid_redirect_uri", "register 1 to 5 redirect URIs");
  }
  for (const uri of input.redirectUris) {
    const problem = redirectUriProblem(uri);
    if (problem !== null) throw new OAuthError("invalid_redirect_uri", `${uri}: ${problem}`);
  }
  pruneUnusedClients(db, input.orgId, input.now);
  const recent = db
    .select({ id: oauthClients.id })
    .from(oauthClients)
    .where(
      and(
        eq(oauthClients.orgId, input.orgId),
        gt(oauthClients.createdAt, new Date(input.now.getTime() - UNUSED_CLIENT_MS)),
      ),
    )
    .all()
    .filter((client) => !clientUsed(db, client.id));
  if (recent.length >= MAX_UNUSED_CLIENTS) {
    throw new OAuthError(
      "temporarily_unavailable",
      "too many clients registered without being used; try again later",
    );
  }
  const row: ClientRow = {
    id: newId("oauthClient"),
    orgId: input.orgId,
    name: input.name.trim().slice(0, 80) || "MCP client",
    redirectUris: [...input.redirectUris],
    createdAt: input.now,
  };
  db.insert(oauthClients).values(row).run();
  return row;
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
  const existing = tx
    .select({ name: agents.name })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, input.orgId),
        eq(agents.ownerId, input.ownerId),
        eq(agents.oauthClientId, input.client.id),
        isNull(agents.revokedAt),
      ),
    )
    .get();
  if (existing !== undefined) return { name: existing.name, existing: true };
  const base = agentNameFor(input.client.name);
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!isValidAgentName(name)) continue;
    const taken = tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, input.orgId), eq(agents.name, name)))
      .get();
    if (taken === undefined) return { name, existing: false };
  }
  return null;
}

/**
 * The agent a person's connection from this client acts as. Connecting the
 * same client again reuses its agent, so its history, counts and grants
 * carry over; otherwise a new agent is named after the client ("claude",
 * then "claude-2", …).
 */
export function agentForClient(
  tx: HeelTx,
  input: { orgId: string; ownerId: string; client: ClientRow; now: Date },
): { agentId: string; name: string } {
  const existing = tx
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, input.orgId),
        eq(agents.ownerId, input.ownerId),
        eq(agents.oauthClientId, input.client.id),
        isNull(agents.revokedAt),
      ),
    )
    .get();
  if (existing !== undefined) return { agentId: existing.id, name: existing.name };
  const base = agentNameFor(input.client.name);
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!isValidAgentName(name)) continue;
    const taken = tx
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.orgId, input.orgId), eq(agents.name, name)))
      .get();
    if (taken !== undefined) continue;
    const agentId = newId("agent");
    tx.insert(agents)
      .values({
        id: agentId,
        orgId: input.orgId,
        ownerId: input.ownerId,
        name,
        oauthClientId: input.client.id,
        createdAt: input.now,
      })
      .run();
    return { agentId, name };
  }
  throw new OAuthError("server_error", "no free agent name for this client");
}
