import { type Context, Hono } from "hono";
import {
  approveRequest,
  findRequest,
  pendingRequests,
  type RequestRow,
  rejectRequest,
} from "../../store/agent-requests.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  jsonBody,
  nameOf,
  notFoundPage,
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
import { clientScript } from "../ui/client.ts";
import { html } from "../ui/html.ts";
import { renamePage } from "../ui/rename-request.ts";
import { requestPage } from "../ui/requests.ts";
import { confirmRename, renameProblem, renameView } from "./rename-request.ts";
import { approvedHref, connectFromRequest, connectionInput } from "./request-connect.ts";
import { connectionProblem, requestHash, requestView } from "./request-view.ts";

/**
 * Connection and rename requests on the human plane. Renames are in
 * rename-request.ts; the rest of this file is about connections.
 *
 * - `GET /requests/:id` shows what the agent asks for in heel's words, its
 *   own words labelled as its claim, and what the owner's rules would let it
 *   do with the account.
 * - `POST /requests/challenge` then `POST /requests/confirm` connect it,
 *   with a passkey bound to the request and a hash of what it asks for. The
 *   account is made from the stored request, never from the confirm body.
 * - `POST /requests/:id/reject` is a plain form: it only keeps things as
 *   they are.
 *
 * Only the requesting agent's owner sees or decides a request. Nothing the
 * agent named is contacted here: a sign-in, if the account needs one, starts
 * from the Connections sign-in route after approval.
 */

export function ownRequest(
  deps: HumanPlaneDeps,
  session: SessionView,
  id: string | undefined,
): RequestRow | null {
  if (typeof id !== "string") return null;
  const row = findRequest(deps.db, deps.orgId, id);
  if (row !== null && row.ownerId === session.userId) return row;
  return null;
}

/** Why it can't be done as asked; checked at the challenge and again on confirm. */
function problemOf(deps: HumanPlaneDeps, row: RequestRow): string | null {
  if (row.kind === "rename") return renameProblem(deps, row);
  return connectionProblem(deps, row);
}

export function requestRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);

  const notFound = (c: Context<SignedInEnv>) =>
    notFoundPage(c, html`There's no request with that id for you.`);

  app.get("/requests/:id", signedIn, (c) => {
    const session = c.get("session");
    const now = deps.now();
    pendingRequests(deps.db, deps.orgId, session.userId, now); // expires old ones first
    const row = ownRequest(deps, session, c.req.param("id"));
    if (row === null) return notFound(c);
    if (row.kind === "rename") {
      return renderPage(c, {
        title: "Rename request",
        viewer: viewerOf(session),
        current: "approvals",
        body: renamePage(renameView(deps, session, row, c.req.query(), now)),
        script: clientScript(session.csrfToken),
      });
    }
    return renderPage(c, {
      title: "Connection request",
      viewer: viewerOf(session),
      current: "approvals",
      body: requestPage(requestView(deps, session, row, c.req.query(), now)),
      script: clientScript(session.csrfToken),
    });
  });

  app.post("/requests/:id/reject", signedIn, requireCsrfField(), (c) => {
    const session = c.get("session");
    const row = ownRequest(deps, session, c.req.param("id"));
    if (row === null) return notFound(c);
    rejectRequest(deps.db, row, session.userId, deps.now());
    deps.log.info(
      { request: row.id, kind: row.kind, by: session.userId },
      "agent request rejected",
    );
    return c.redirect(`/requests/${encodeURIComponent(row.id)}?rejected`, 303);
  });

  app.post("/requests/challenge", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const body = await jsonBody(c);
    const row = ownRequest(deps, session, stringField(body, "requestId") ?? "");
    if (row === null || row.status !== "pending" || row.expiresAt < deps.now()) {
      return c.json({ ok: false, message: "That request isn't waiting for you." }, 404);
    }
    // The page showed the request as it was stored; sign only that.
    const hash = requestHash(row);
    if (stringField(body, "hash") !== hash) {
      return c.json({ ok: false, message: "This request changed. Reload the page." }, 409);
    }
    const problem = problemOf(deps, row);
    if (problem !== null) return c.json({ ok: false, message: problem }, 409);
    return passkeyChallenge(c, deps, "connection", { request: row.id, hash });
  });

  app.post("/requests/confirm", signedIn, requireCsrfHeader(), async (c) => {
    const session = c.get("session");
    const body = await jsonBody(c);
    const binding = await verifiedBinding(c, deps, "connection");
    if (binding === null) return passkeyFailed(c);
    // What to connect comes from the signed challenge and the stored request, never this body.
    const { request, hash } = binding;
    const now = deps.now();
    const row = ownRequest(deps, session, request);
    if (
      row === null ||
      row.status !== "pending" ||
      row.expiresAt < now ||
      hash !== requestHash(row)
    ) {
      return c.json({ ok: false, message: "That request isn't waiting for you." }, 409);
    }
    if (row.kind === "rename") return confirmRename(c, deps, session, row, now);
    const { details } = row;
    const problem = problemOf(deps, row);
    if (problem !== null) return c.json({ ok: false, message: problem }, 409);
    const input = await connectionInput(deps, row, body);
    if (!input.ok) return c.json({ ok: false, message: input.message }, input.status);
    const { pasted, checked } = input;
    const approved = approveRequest(deps.db, row, session.userId, now, () =>
      connectFromRequest(deps, row, pasted, now),
    );
    if (!approved.ok) return c.json({ ok: false, message: approved.message }, 409);
    deps.log.warn(
      {
        request: row.id,
        agent: nameOf(deps, "agent", row.agentId),
        account: details.alias,
        provider: details.provider,
        by: session.userId,
      },
      "requested connection added",
    );
    return c.json({ ok: true, next: approvedHref(row.id, checked) });
  });

  return app;
}
