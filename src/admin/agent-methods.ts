import {
  addAgent,
  renameAgent,
  rotateAgentToken,
  setWorkRoots,
  workRootsByName,
} from "../gateway/agents.ts";
import { findTokenByHash } from "../store/agent-tokens.ts";
import { type AgentErrorCode, findAgentByName, listAgents, revokeAgent } from "../store/agents.ts";
import type { HeelDb } from "../store/db.ts";
import { type AdminDeps, type AdminMethodHandlers, resolveOwner } from "./deps.ts";
import type { AdminErrorCode } from "./protocol.ts";

export const AGENT_ERROR_CODES: Record<AgentErrorCode, AdminErrorCode> = {
  invalid_name: "invalid",
  name_taken: "conflict",
  not_found: "not_found",
  revoked: "conflict",
};

/** Stops a revoked or rotated agent's background scripts. */
function stopScriptsOf(deps: AdminDeps, db: HeelDb, orgId: string, name: string): void {
  const agent = findAgentByName(db, orgId, name);
  if (agent !== null) deps.backgroundScripts?.stopAgent(agent.id);
}

/** Paths no agent may work in: heel's home and every other file of its state, when known. */
function protectedPaths(deps: AdminDeps): string[] {
  if (deps.statePaths !== undefined) return [...deps.statePaths];
  if (deps.home === undefined) return [];
  return [deps.home];
}

/** `heel agent`, and the background scripts `heel status` lists. */
export function agentMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    "agent.add": (request) => {
      const owner = resolveOwner(db, orgId, request.params.owner);
      if (!owner.ok) return owner;
      const { name, expiresInDays } = request.params;
      return addAgent(
        db,
        {
          orgId,
          ownerId: owner.ownerId,
          name,
          ...(expiresInDays !== undefined && { expiresInDays }),
        },
        now,
      );
    },
    "agent.workdirs": (request) =>
      setWorkRoots(db, orgId, request.params.name, request.params.workRoots, protectedPaths(deps)),
    "agent.workdirs.list": (request) => workRootsByName(db, orgId, request.params.name),
    "agent.rotate": (request) => {
      const rotated = rotateAgentToken(
        db,
        orgId,
        request.params.name,
        now,
        request.params.expiresInDays,
      );
      // Scripts started with the old token stop now, rather than at their next call.
      stopScriptsOf(deps, db, orgId, request.params.name);
      return rotated;
    },
    "agent.revoke": (request) => {
      revokeAgent(db, orgId, request.params.name, now);
      stopScriptsOf(deps, db, orgId, request.params.name);
      return { name: request.params.name, revoked: true };
    },
    "agent.rename": (request) => {
      const { name, to } = request.params;
      const renamed = renameAgent(db, { orgId, from: name, to }, now);
      if (!renamed.ok) {
        return { ok: false, code: AGENT_ERROR_CODES[renamed.code], message: renamed.message };
      }
      // Scripts hold the agent as it was when they started, name included.
      deps.backgroundScripts?.stopAgent(renamed.agentId);
      return { name: renamed.from, to: renamed.to };
    },
    "agent.tokenOwner": (request) => {
      const row = findTokenByHash(db, request.params.tokenHash);
      if (row === undefined || row.orgId !== orgId || row.tokenKind !== "static") {
        return { name: null };
      }
      return { name: row.agentName };
    },
    "scripts.list": () => deps.backgroundScripts?.list() ?? [],
    "agent.list": () =>
      listAgents(db, orgId).map((agent) => ({
        ...agent,
        tokenExpiresAt: agent.tokenExpiresAt?.toISOString() ?? null,
        createdAt: agent.createdAt.toISOString(),
        revokedAt: agent.revokedAt?.toISOString() ?? null,
      })),
  } satisfies Partial<AdminMethodHandlers>;
}
