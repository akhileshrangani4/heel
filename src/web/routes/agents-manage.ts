import { rulesNamingAgent } from "../../core/rules/agent-rules.ts";
import type { AgentActivity } from "../../store/activity.ts";
import { type AgentSummary, listAgents, workRootsOf } from "../../store/agents.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import type { SessionView } from "../sessions.ts";

/**
 * What the Agents page needs to manage agents: each one's workdirs, the
 * rules that name it (for its rename dialog), its token's expiry, and the
 * notice for what was just done.
 */

/** The folders an agent may work in; none once it's revoked. */
function liveWorkRoots(deps: HumanPlaneDeps, agent: AgentActivity): string[] {
  if (agent.revoked) return [];
  return workRootsOf(deps.db, deps.orgId, agent.agentId);
}

/** When an agent's token expires, `never`, or null without one. */
function tokenExpiry(agent: AgentSummary): Date | "never" | null {
  if (agent.hasToken) return agent.tokenExpiresAt ?? "never";
  return null;
}

/** What an agent change from the web app did, for the notice on Agents. */
function doneMessage(query: Record<string, string>): string | null {
  if ("revoked" in query) return "Revoked.";
  if ("renamed" in query) return "Renamed.";
  if ("workdir-added" in query) return "Folder added.";
  if ("workdir-removed" in query) return "Folder removed.";
  return null;
}

export function manageProps(
  deps: HumanPlaneDeps,
  session: SessionView,
  list: readonly AgentActivity[],
  query: Record<string, string>,
) {
  return {
    csrfToken: session.csrfToken,
    viewerId: session.userId,
    admin: session.role === "admin",
    workRoots: new Map(list.map((a) => [a.agentId, liveWorkRoots(deps, a)])),
    naming: new Map(
      list.map((a) => [a.agentId, rulesNamingAgent(deps.rules.set, a.owner, a.name)]),
    ),
    done: doneMessage(query),
  };
}

/** Each agent's static token expiry, by agent id. */
export function tokenExpiries(deps: HumanPlaneDeps): Map<string, Date | "never" | null> {
  return new Map(listAgents(deps.db, deps.orgId).map((a) => [a.id, tokenExpiry(a)]));
}
