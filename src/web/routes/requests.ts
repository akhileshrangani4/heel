import { type Context, Hono } from "hono";
import { resolveAll } from "../../definitions/mcp/public-only.ts";
import { needsKey, publicHostProblem, serviceLabel } from "../../requests/connection.ts";
import {
  approveRequest,
  findRequest,
  pendingRequests,
  type RequestRow,
  rejectRequest,
} from "../../store/agent-requests.ts";
import { connectAccount } from "../../vault/connect.ts";
import type { KeyCheck } from "../../vault/key-check.ts";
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

function ownRequest(
  deps: HumanPlaneDeps,
  session: SessionView,
  id: string | undefined,
): RequestRow | null {
  if (typeof id !== "string") return null;
  const row = findRequest(deps.db, deps.orgId, id);
  if (row !== null && row.ownerId === session.userId) return row;
  return null;
}

/** What the service says about a pasted key; null when the service takes none or can't be asked. */
async function checkedKey(
  deps: HumanPlaneDeps,
  provider: string,
  key: string,
): Promise<KeyCheck | null> {
  if (needsKey(provider) && deps.checkKey !== undefined) return deps.checkKey(provider, key);
  return null;
}

/** The page after connecting; `&unchecked` cautions that the service couldn't check the key. */
function approvedHref(id: string, checked: KeyCheck | null): string {
  if (checked?.status === "unchecked")
    return `/requests/${encodeURIComponent(id)}?approved&unchecked`;
  return `/requests/${encodeURIComponent(id)}?approved`;
}

/** Why it can't be done as asked; checked at the challenge and again on confirm. */
function problemOf(deps: HumanPlaneDeps, row: RequestRow): string | null {
  if (row.kind === "rename") return renameProblem(deps, row);
  return connectionProblem(deps, row);
}

/** Longer than any real API key; a paste past it is a mistake. */
const MAX_KEY_CHARS = 8_192;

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
    // A key the owner pasted: the one thing read from this body. It goes to the vault and nowhere
    // else: not the request row, not a log line, not the redirect.
    const pasted = stringField(body, "key")?.trim() ?? "";
    if (needsKey(details.provider) && (pasted === "" || pasted.length > MAX_KEY_CHARS)) {
      return c.json(
        { ok: false, message: `Paste the ${serviceLabel(details)} key, then connect again.` },
        400,
      );
    }
    // A key the service turns down is never stored, and the request keeps waiting.
    const checked = await checkedKey(deps, details.provider, pasted);
    if (checked?.status === "rejected") return c.json({ ok: false, message: checked.message }, 409);
    // A name the agent gave may resolve inside the network; check before heel ever contacts it.
    if (details.url !== undefined) {
      const unsafe = await publicHostProblem(details.url, deps.resolveHost ?? resolveAll);
      if (unsafe !== null) return c.json({ ok: false, message: unsafe }, 409);
    }
    const approved = approveRequest(deps.db, row, session.userId, now, () => {
      const connected = connectAccount(
        deps.db,
        deps.upstreamOAuth?.vault ?? null,
        {
          orgId: deps.orgId,
          ownerId: row.ownerId,
          provider: details.provider,
          alias: details.alias,
          ...(details.url !== undefined && { url: details.url }),
          ...(details.oauth !== undefined && { oauth: details.oauth }),
          // heel contacts this server, its redirects and its sign-in only on public hosts.
          ...(details.url !== undefined && { publicOnly: true }),
          ...(needsKey(details.provider) && {
            credential: { type: "static" as const, value: pasted },
          }),
        },
        now,
      );
      if (!connected.ok) return connected;
      return { ok: true, accountId: connected.account.accountId };
    });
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
