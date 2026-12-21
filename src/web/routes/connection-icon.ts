import { Hono } from "hono";
import type { IconType } from "../../definitions/mcp/icon-bytes.ts";
import { mayUseAccount } from "../../store/account-access.ts";
import { accountIcon } from "../../store/account-icons.ts";
import { findAccount } from "../../store/directory.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { requireSession, type SignedInEnv } from "../http.ts";

/**
 * `GET /connections/:alias/icon`: an MCP account's logo, as heel stored it.
 * Only on the human plane, only signed in, and only to the account's owner
 * or someone it is shared with: anyone else gets the same 404 as an account
 * with no logo. The type comes from the stored bytes, never from the server
 * the logo came from.
 */

/** How long a browser keeps a logo before asking again; the page's URL changes when it does. */
const MAX_AGE_S = 24 * 60 * 60;

/** The `Content-Type` each stored type is served as. */
const SERVED_AS: Record<IconType, string> = {
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "image/gif": "image/gif",
  "image/webp": "image/webp",
  "image/x-icon": "image/x-icon",
};

/** Where the Connections page loads an account's logo; the digest changes the URL when the logo does. */
export function iconPath(alias: string, digest: string): string {
  return `/connections/${encodeURIComponent(alias)}/icon?v=${digest.slice(0, 16)}`;
}

/** The account's stored logo, if it has one and this person may use the account. */
function visibleIcon(
  deps: HumanPlaneDeps,
  session: { orgId: string; userId: string },
  alias: string,
): ReturnType<typeof accountIcon> {
  const account = findAccount(deps.db, session.orgId, alias);
  if (account === null || !mayUseAccount(deps.db, account, session.userId, deps.now())) return null;
  return accountIcon(deps.db, account.id);
}

export function connectionIconRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  app.get("/connections/:alias/icon", requireSession(deps), (c) => {
    const icon = visibleIcon(deps, c.get("session"), c.req.param("alias"));
    if (icon === null) return c.body(null, 404);
    const etag = `"${icon.digest}"`;
    const headers = {
      ETag: etag,
      "Cache-Control": `private, max-age=${MAX_AGE_S}`,
      "Cross-Origin-Resource-Policy": "same-origin",
    };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    return c.body(new Uint8Array(icon.bytes), 200, {
      ...headers,
      "Content-Type": SERVED_AS[icon.mime],
    });
  });
  return app;
}
