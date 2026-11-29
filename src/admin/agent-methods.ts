import { and, eq } from "drizzle-orm";
import { addAgent, rotateAgentToken, setWorkRoots, workRootsByName } from "../gateway/agents.ts";
import { listAgents, revokeAgent } from "../store/agents.ts";
import type { HeelDb } from "../store/db.ts";
import { agents } from "../store/schema/org.ts";
import { type AdminDeps, type AdminMethodHandlers, resolveOwner } from "./deps.ts";

/** Stops a revoked or rotated agent's background scripts. */
function stopScriptsOf(deps: AdminDeps, db: HeelDb, orgId: string, name: string): void {
  const agent = db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.name, name)))
    .get();
  if (agent !== undefined) deps.backgroundScripts?.stopAgent(agent.id);
}

/** `heel agent`, and the background scripts `heel status` lists. */
export function agentMethods(deps: AdminDeps, now: Date) {
  const { db, orgId } = deps;
  return {
    "agent.add": (request) => {
      const ownerId = resolveOwner(db, orgId, request.params.owner);
      const { name, expiresInDays } = request.params;
      return addAgent(
        db,
        { orgId, ownerId, name, ...(expiresInDays === undefined ? {} : { expiresInDays }) },
        now,
      );
    },
    "agent.workdirs": (request) =>
      setWorkRoots(
        db,
        orgId,
        request.params.name,
        request.params.workRoots,
        deps.home === undefined ? [] : [deps.home],
      ),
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
