import { Hono } from "hono";
import { renameEffect } from "../../core/rules/agent-rules.ts";
import { isValidAgentName, renameAgent } from "../../gateway/agents.ts";
import { agentNameTaken } from "../../store/agent-names.ts";
import { findAgentByName } from "../../store/agents.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  formField,
  nameOf,
  renderPage,
  requireCsrfField,
  requireSession,
  type SignedInEnv,
  viewerOf,
} from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { renameConfirmPage, renameRefusedPage, renameWarning } from "../ui/rename-agent.ts";

/**
 * `POST /agents/:name/rename`, from the agent's menu on the Agents page, as
 * `heel agent rename` does on the host. A plain form, no passkey: the agent
 * keeps its id, so its tokens, grants and history carry over. Rules match
 * agents by name, so the dialog says which rules stop applying, and a new
 * name that rules already use gets a second look at exactly what changes.
 * Only an agent's owner renames it, as only the owner gets it a new token.
 */
export function renameAgentRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);

  /** The viewer's own live agent by this name, or null. */
  function own(session: SessionView, name: string) {
    const row = findAgentByName(deps.db, deps.orgId, name);
    if (row === null || row.revokedAt !== null || row.ownerId !== session.userId) return null;
    return row;
  }

  function page(session: SessionView, body: Parameters<typeof renderPage>[1]["body"]) {
    return { title: "Rename agent", viewer: viewerOf(session), current: "agents" as const, body };
  }

  app.post("/agents/:name/rename", signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const name = c.req.param("name");
    const agent = own(session, name);
    if (agent === null) return c.text("There's no live agent of yours by that name.", 404);
    const to = ((await formField(c, "to")) ?? "").trim();
    const owner = nameOf(deps, "user", agent.ownerId);
    const effect = renameEffect(deps.rules.set, owner, name, to);
    const warning = renameWarning(effect, name, to);
    // A name that will be refused gets no second look: renameAgent says why.
    const usable = isValidAgentName(to) && !agentNameTaken(deps.db, deps.orgId, to, agent.id);
    if (usable && effect.start > 0 && (await formField(c, "confirmed")) !== warning) {
      const body = renameConfirmPage({ from: name, to, warning, csrfToken: session.csrfToken });
      return renderPage(c, page(session, body));
    }
    const renamed = renameAgent(deps.db, { orgId: deps.orgId, from: name, to }, deps.now());
    if (!renamed.ok)
      return renderPage(c, page(session, renameRefusedPage(name, renamed.message)), 400);
    stopScriptsOf(deps, agent.id);
    deps.log.info({ agent: to, from: name, by: session.userId }, "agent renamed from the web app");
    return c.redirect("/agents?renamed", 303);
  });

  return app;
}

/** Scripts hold the agent as it was when they started, name included, so a rename stops them. */
export function stopScriptsOf(deps: HumanPlaneDeps, agentId: string): void {
  for (const script of deps.background?.list(null) ?? []) {
    if (script.agentId === agentId) deps.background?.stop(script.id);
  }
}
