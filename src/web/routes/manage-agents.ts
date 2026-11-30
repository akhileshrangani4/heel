import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import {
  addAgent,
  checkedWorkRoots,
  isValidAgentName,
  rotateAgentToken,
  setWorkRoots,
  workRootsByName,
} from "../../gateway/agents.ts";
import { agentNameTaken } from "../../store/agent-names.ts";
import {
  AgentError,
  findAgentByName,
  revokeAgent,
  saveWorkRootsUnchecked,
} from "../../store/agents.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  formField,
  jsonBody,
  passkeyChallenge,
  passkeyFailed,
  renderPage,
  requireCsrfField,
  requireCsrfHeader,
  requireSession,
  type SignedInEnv,
  stringField,
  verifiedBinding,
  viewerOf,
} from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { newTokenPage } from "../ui/manage-agents.ts";

/**
 * Agents from the web app, as `heel agent` does them on the
 * host. What gives power asks for a passkey: adding an agent, a new token,
 * a new workdir. What only takes power away is a plain form: revoking an
 * agent, removing a workdir. Renaming is a plain form too
 * (routes/rename-agent.ts). Members manage their own agents; admins anyone's.
 *
 * - `POST /agents/manage/challenge` then `POST /agents/manage/confirm`: add,
 *   new token, or add a workdir. What happens comes from the signed challenge.
 * - `GET /agents/token/:id`: a new token, shown once to whoever made it.
 * - `POST /agents/:name/revoke`, `POST /agents/:name/workdirs/remove`.
 */

/** How long a new token waits to be seen. It's shown once, then gone. */
const TOKEN_VIEW_MS = 5 * 60 * 1000;
const TOKEN_DAYS = new Set(["30", "90", "365", "never"]);

/** A token's lifetime in days; null for one that never expires. */
function tokenDays(days: string | undefined): number | null {
  if (days === "never") return null;
  return Number(days);
}

interface PendingToken {
  userId: string;
  name: string;
  token: string;
  expiresAt: string | null;
  until: number;
}

export function manageAgentRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);
  // In memory only: a token is never stored or put in a URL, and a restart drops it.
  const tokens = new Map<string, PendingToken>();
  const protectedPaths = (): string[] => {
    const paths = [...(deps.statePaths ?? [])];
    if (deps.ruleFiles !== undefined) paths.push(deps.ruleFiles.paths.home);
    return paths;
  };

  /**
   * The live agent by name that this person may manage, or null. Admins may
   * revoke anyone's agent or remove a workdir, but a new token or workdir
   * only for their own (`own`): a new token would hand them a working
   * credential for another person's agent, quietly ending that person's.
   */
  function mine(session: SessionView, name: string, own = false) {
    const row = findAgentByName(deps.db, deps.orgId, name);
    if (row === null || row.revokedAt !== null) return null;
    if (row.ownerId === session.userId || (!own && session.role === "admin")) return row;
    return null;
  }

  /** The agent a signed change names, while it's still this person's own. */
  function signedAgent(session: SessionView, name: string | undefined) {
    if (typeof name === "string") return mine(session, name, true);
    return null;
  }

  /** The new token: once, to whoever made it, while it's fresh. */
  function shownToken(session: SessionView, pending: PendingToken | undefined) {
    if (
      pending !== undefined &&
      pending.userId === session.userId &&
      pending.until >= deps.now().getTime()
    ) {
      return {
        name: pending.name,
        token: pending.token,
        expiresAt: pending.expiresAt,
        mcpUrl: deps.agentMcpUrl ?? null,
      };
    }
    return null;
  }

  function stopScriptsOf(agentId: string): void {
    for (const script of deps.background?.list(null) ?? []) {
      if (script.agentId === agentId) deps.background?.stop(script.id);
    }
  }

  function keep(
    session: SessionView,
    issued: { name: string; token: string; expiresAt: string | null },
  ) {
    const now = deps.now().getTime();
    for (const [id, pending] of tokens) if (pending.until < now) tokens.delete(id);
    const id = randomBytes(18).toString("base64url");
    tokens.set(id, { userId: session.userId, ...issued, until: now + TOKEN_VIEW_MS });
    return id;
  }

  /** What a request asks for, checked; the binding the passkey signs. */
  function intentOf(session: SessionView, body: Record<string, unknown> | null) {
    const op = stringField(body, "op") ?? "";
    const name = (stringField(body, "name") ?? "").trim();
    if (op === "add") {
      // Checked before the passkey, so a bad name doesn't use up a tap.
      if (!isValidAgentName(name)) {
        return {
          problem:
            "An agent's name is 1 to 64 letters, digits, '.', '_' or '-', starting with a letter or digit.",
        };
      }
      if (agentNameTaken(deps.db, deps.orgId, name))
        return { problem: `An agent named ${name} already exists (or did).` };
      const days = stringField(body, "days") ?? "90";
      if (!TOKEN_DAYS.has(days)) return { problem: "Pick how long the token lasts." };
      return { binding: { op, name, days } };
    }
    if (mine(session, name, true) === null)
      return { problem: "There's no live agent of yours by that name." };
    if (op === "rotate") {
      const days = stringField(body, "days") ?? "90";
      if (!TOKEN_DAYS.has(days)) return { problem: "Pick how long the token lasts." };
      return { binding: { op, name, days } };
    }
    if (op === "workdir") {
      const path = (stringField(body, "path") ?? "").trim();
      try {
        // As it would be stored, symlinks followed: that's what's signed and shown.
        const roots = checkedWorkRoots(
          deps.db,
          deps.orgId,
          name,
          [...workRootsByName(deps.db, deps.orgId, name).workRoots, path],
          protectedPaths(),
        ).workRoots;
        return { binding: { op, name, path: roots.at(-1) ?? path } };
      } catch (error) {
        if (error instanceof AgentError) return { problem: error.message };
        throw error;
      }
    }
    return { problem: "Unknown change." };
  }

  app.post("/agents/manage/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const intent = intentOf(session, await jsonBody(c));
    if ("problem" in intent) return c.json({ ok: false, message: intent.problem }, 400);
    return passkeyChallenge(c, deps, "manage", intent.binding);
  });

  app.post("/agents/manage/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const binding = await verifiedBinding(c, deps, "manage");
    if (binding === null) return passkeyFailed(c);
    // What to do comes from the signed challenge, never from this body.
    const { op, name, days, path } = binding;
    const now = deps.now();
    const expires = tokenDays(days);
    try {
      if (op === "add" && typeof name === "string") {
        const issued = addAgent(
          deps.db,
          { orgId: deps.orgId, ownerId: session.userId, name, expiresInDays: expires },
          now,
        );
        deps.log.info({ agent: name, by: session.userId }, "agent added from the web app");
        return c.json({ ok: true, next: `/agents/token/${keep(session, issued)}` });
      }
      const agent = signedAgent(session, name);
      if (op === "rotate" && typeof name === "string" && agent !== null) {
        const issued = rotateAgentToken(deps.db, deps.orgId, name, now, expires);
        // Scripts started with the old token stop now, as `heel agent rotate` does.
        stopScriptsOf(agent.id);
        deps.log.info({ agent: name, by: session.userId }, "agent token replaced from the web app");
        return c.json({ ok: true, next: `/agents/token/${keep(session, issued)}` });
      }
      if (
        op === "workdir" &&
        typeof name === "string" &&
        typeof path === "string" &&
        agent !== null
      ) {
        // Checked again as it would be stored now: a symlink swapped in after the passkey
        // was asked for would point somewhere else than what was signed.
        const roots = checkedWorkRoots(
          deps.db,
          deps.orgId,
          name,
          [...workRootsByName(deps.db, deps.orgId, name).workRoots, path],
          protectedPaths(),
        ).workRoots;
        if (roots.at(-1) !== path) {
          return c.json(
            { ok: false, message: "That folder changed since you approved it. Nothing was added." },
            409,
          );
        }
        setWorkRoots(deps.db, deps.orgId, name, roots, protectedPaths());
        deps.log.info({ agent: name, by: session.userId }, "workdir added from the web app");
        return c.json({ ok: true, next: "/agents?workdir-added" });
      }
    } catch (error) {
      if (error instanceof AgentError) return c.json({ ok: false, message: error.message }, 409);
      throw error;
    }
    return c.json({ ok: false, message: "That change isn't yours to make." }, 409);
  });

  app.get("/agents/token/:id", signedIn, (c) => {
    const session = c.get("session");
    const id = c.req.param("id");
    // The token is in this page: no browser or proxy may keep a copy.
    c.header("Cache-Control", "no-store");
    const pending = tokens.get(id);
    tokens.delete(id);
    return renderPage(c, {
      title: "New agent token",
      viewer: viewerOf(session),
      current: "agents",
      body: newTokenPage(shownToken(session, pending)),
    });
  });

  // Only takes power away: a plain form, no passkey (like pausing).
  app.post("/agents/:name/revoke", signedIn, requireCsrfField(), (c) => {
    const session = c.get("session");
    const name = c.req.param("name");
    const agent = mine(session, name);
    if (agent === null) return c.text("There's no live agent of yours by that name.", 404);
    revokeAgent(deps.db, deps.orgId, name, deps.now());
    // Its background scripts stop too, as `heel agent revoke` does.
    stopScriptsOf(agent.id);
    deps.log.info({ agent: name, by: session.userId }, "agent revoked from the web app");
    return c.redirect("/agents?revoked", 303);
  });

  app.post("/agents/:name/workdirs/remove", signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const name = c.req.param("name");
    if (mine(session, name) === null)
      return c.text("There's no live agent of yours by that name.", 404);
    const path = (await formField(c, "path")) ?? "";
    const agent = mine(session, name);
    const left = workRootsByName(deps.db, deps.orgId, name).workRoots.filter(
      (root) => root !== path,
    );
    // Removing only takes power away, so the rest aren't checked again: a folder that's
    // since been deleted mustn't stop the owner removing another.
    if (agent !== null) saveWorkRootsUnchecked(deps.db, deps.orgId, agent.id, left);
    return c.redirect("/agents?workdir-removed", 303);
  });

  return app;
}
