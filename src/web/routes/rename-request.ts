import type { Context } from "hono";
import { renameRules } from "../../core/rules/agent-rules.ts";
import { renameAgent } from "../../gateway/agents.ts";
import { newNameProblem } from "../../requests/rename.ts";
import { approveRequest, type RenameRequestRow } from "../../store/agent-requests.ts";
import { agentIsLive } from "../../store/agents.ts";
import { agentNameOf } from "../../store/directory.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { nameOf, type SignedInEnv } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import type { RenamePageProps } from "../ui/rename-request.ts";
import { stopScriptsOf } from "./rename-agent.ts";
import { requestHash } from "./request-view.ts";

/**
 * Rename requests on the human plane, beside connection requests: the same
 * page address, the same passkey endpoints and the same binding, a hash
 * over the request's kind and both names. The agent picked the name, so
 * unlike an owner's rename (docs/adr/0009) approving needs a passkey.
 */

/**
 * Why it can't be renamed as asked; checked when the page loads and again
 * on confirm. The agent must still be live and still have the name it asked
 * from (its owner may have renamed it since), and the new name still free.
 */
export function renameProblem(deps: HumanPlaneDeps, row: RenameRequestRow): string | null {
  const { from, to } = row.details;
  if (!agentIsLive(deps.db, deps.orgId, row.agentId)) {
    return "The agent that asked has been revoked. Reject this request.";
  }
  const current = agentNameOf(deps.db, deps.orgId, row.agentId);
  if (current !== from) return `It's called ${current} now, not ${from}. Reject this request.`;
  const problem = newNameProblem(deps.db, deps.orgId, row.agentId, from, to);
  if (problem === null) return null;
  if (problem.code === "name_taken")
    return `The name ${to} is taken: another agent has it or had it.`;
  return `${to} can't be an agent's name.`;
}

/** A rename request as its page shows it, from the names it stored. */
export function renameView(
  deps: HumanPlaneDeps,
  session: SessionView,
  row: RenameRequestRow,
  query: Record<string, string>,
  now: Date,
): RenamePageProps {
  const { from, to } = row.details;
  const owner = nameOf(deps, "user", row.ownerId);
  return {
    id: row.id,
    from,
    to,
    status: row.status,
    why: row.why,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    decision: decisionOf(deps, row),
    now,
    rules: renameRules(deps.rules.set, owner, from, to),
    problem: renameProblem(deps, row),
    hash: requestHash(row),
    reject: {
      action: `/requests/${encodeURIComponent(row.id)}/reject`,
      csrfToken: session.csrfToken,
    },
    // Only the outcome the request actually had, whatever the link says.
    approved: "approved" in query && row.status === "approved",
  };
}

function decisionOf(deps: HumanPlaneDeps, row: RenameRequestRow): RenamePageProps["decision"] {
  if (row.decidedBy === null || row.decidedAt === null) return null;
  return { by: nameOf(deps, "user", row.decidedBy), at: row.decidedAt };
}

/**
 * Renames the agent, once the passkey checked out: the names come from the
 * stored request, never the confirm body. The same path as an owner's
 * rename, so scripts stop and suggestions and count facts follow the name.
 */
export function confirmRename(
  c: Context<SignedInEnv>,
  deps: HumanPlaneDeps,
  session: SessionView,
  row: RenameRequestRow,
  now: Date,
): Response {
  const problem = renameProblem(deps, row);
  if (problem !== null) return c.json({ ok: false, message: problem }, 409);
  const { from, to } = row.details;
  const approved = approveRequest(deps.db, row, session.userId, now, () => {
    const renamed = renameAgent(deps.db, { orgId: deps.orgId, from, to }, now);
    if (!renamed.ok) return renamed;
    if (renamed.agentId !== row.agentId) {
      // Another agent took the old name between the check and now: never rename it.
      return { ok: false, code: "not_found", message: `It's no longer called ${from}.` } as const;
    }
    return { ok: true, accountId: null };
  });
  if (!approved.ok) return c.json({ ok: false, message: approved.message }, 409);
  stopScriptsOf(deps, row.agentId);
  deps.log.warn(
    { request: row.id, agent: to, from, by: session.userId },
    "agent renamed as it asked",
  );
  return c.json({ ok: true, next: `/requests/${encodeURIComponent(row.id)}?approved` });
}
