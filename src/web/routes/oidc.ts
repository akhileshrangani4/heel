import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { OIDC_CALLBACK_PATH } from "../../config/integrations.ts";
import type { OidcClient, SignInStart } from "../../teams/oidc.ts";
import { savePending, takePending, userForIdentity } from "../../teams/sign-in.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { readSessionCookie, renderPage, setSessionCookie } from "../http.ts";
import { endSession, startSession } from "../sessions.ts";
import { clientScript } from "../ui/client.ts";
import { oidcSignIn, type SignInNotice } from "../ui/sign-in.ts";
import { safeNext } from "./sign-in.ts";

/**
 * Team sign-in through the organization's IdP: the authorization code flow with PKCE.
 *
 * - `GET /auth/oidc?next=` stores the pending sign-in server-side, binds it
 *   to this browser with a short-lived cookie, and redirects to the IdP.
 * - `GET /auth/oidc/callback` completes it only in that browser, once:
 *   state, nonce, PKCE and the ID token are checked by `OidcClient`, then
 *   the person's groups are mapped to a role. No mapped group, or a disabled
 *   user, and nobody is signed in.
 * - The session it starts lets a person see requests. Every decision still
 *   needs a fresh assertion from a passkey enrolled to that person, which
 *   only `heel user enroll` on the host can add (I-56).
 */

/** `__Host-` on https, so a sibling subdomain can't plant one (login CSRF). */
function bindingCookie(publicUrl: URL): string {
  if (publicUrl.protocol === "https:") return "__Host-heel_oidc";
  return "heel_oidc";
}

/** The sign-in this browser started, once; none without its cookie. */
function takeBinding(deps: HumanPlaneDeps, binding: string | undefined, now: Date) {
  if (binding === undefined) return null;
  return takePending(deps.db, binding, now);
}

const MESSAGES: Record<string, string> = {
  no_role: "Your account isn't in a group that may use heel. Ask an admin.",
  disabled: "Your heel account is disabled. Ask an admin.",
  name_unavailable:
    "Your organization's user name is already taken in heel, or can't be used as a name. Ask an admin.",
  busy: "Too many sign-ins are in progress. Try again in a few minutes.",
  discovery_failed: "Your organization's sign-in isn't reachable right now. Try again shortly.",
  pkce_unsupported: "Your organization's sign-in isn't set up the way heel needs. Ask an admin.",
  expired: "That sign-in has expired or was already used. Start again.",
  sign_in_expired: "That sign-in took too long. Start again.",
  idp_error: "Your organization's sign-in was cancelled or refused.",
  token_exchange_failed: "Your organization's sign-in couldn't be completed. Start again.",
  response_invalid: "Your organization's sign-in couldn't be verified. Start again.",
  groups_malformed: "Your organization's sign-in didn't say which groups you're in. Ask an admin.",
  unavailable: "Your organization's sign-in isn't reachable right now. Try again shortly.",
};

export function oidcRoutes(deps: HumanPlaneDeps): Hono {
  const app = new Hono();
  const oidc = deps.oidc;
  if (oidc == null) return app;
  const secure = deps.publicUrl.protocol === "https:";
  const BINDING_COOKIE = bindingCookie(deps.publicUrl);
  const STATUS: Record<string, 400 | 403 | 503> = {
    no_role: 403,
    disabled: 403,
    name_unavailable: 403,
    busy: 503,
    unavailable: 503,
    discovery_failed: 503,
  };

  const failed = (c: Context, code: string) => {
    const notice: SignInNotice = {
      kind: "error",
      message: MESSAGES[code] ?? MESSAGES["expired"] ?? "",
    };
    return renderPage(
      c,
      {
        title: "Sign in",
        viewer: null,
        body: oidcSignIn({ providerName: oidc.name, startHref: "/auth/oidc", notice }),
        script: clientScript(null),
      },
      STATUS[code] ?? 400,
    );
  };

  app.get("/auth/oidc", async (c) => {
    const now = deps.now();
    let start: SignInStart;
    try {
      const discovered = await oidc.client();
      if (!discovered.ok) {
        const err = discovered.cause;
        deps.log.warn(
          { code: discovered.code, ...(err !== undefined && { err }) },
          "OIDC sign-in couldn't start",
        );
        return failed(c, "unavailable");
      }
      start = await discovered.client.beginSignIn();
    } catch (error) {
      // A boundary around the IdP library: anything it throws is "unavailable", never a 500.
      deps.log.warn({ err: error }, "OIDC sign-in couldn't start");
      return failed(c, "unavailable");
    }
    const saved = savePending(
      deps.db,
      start.pending,
      safeNext(c.req.query("next"), deps.publicUrl),
      now,
    );
    if (!saved.ok) return failed(c, "busy");
    setCookie(c, BINDING_COOKIE, saved.cookie, {
      path: "/",
      httpOnly: true,
      secure,
      // The IdP sends the person back with a top-level GET from its own site.
      sameSite: "Lax",
      expires: start.pending.expiresAt,
    });
    return c.redirect(start.authorizationUrl.href, 303);
  });

  app.get(OIDC_CALLBACK_PATH, async (c) => {
    const now = deps.now();
    const binding = getCookie(c, BINDING_COOKIE);
    deleteCookie(c, BINDING_COOKIE, { path: "/", secure });
    const taken = takeBinding(deps, binding, now);
    if (taken === null) return failed(c, "expired");
    // The URL the IdP redirected to, on heel's public origin (the registered redirect URI).
    const incoming = new URL(c.req.url);
    const callback = new URL(`${incoming.pathname}${incoming.search}`, deps.publicUrl);
    let completed: Awaited<ReturnType<OidcClient["completeSignIn"]>>;
    try {
      const discovered = await oidc.client();
      if (!discovered.ok) {
        deps.log.info({ code: discovered.code }, "OIDC sign-in refused");
        return failed(c, discovered.code);
      }
      completed = await discovered.client.completeSignIn(callback, taken.pending);
    } catch (error) {
      // A boundary around the IdP library: anything it throws is "unavailable", never a 500.
      deps.log.info({ code: "unavailable", err: error }, "OIDC sign-in refused");
      return failed(c, "unavailable");
    }
    if (!completed.ok) {
      // A network fault's error goes to the log, never the page.
      const err = completed.cause;
      deps.log.info(
        { code: completed.code, ...(err !== undefined && { err }) },
        "OIDC sign-in refused",
      );
      return failed(c, completed.code);
    }
    const user = userForIdentity(deps.db, deps.orgId, completed.identity, now);
    if (!user.ok) {
      deps.log.info({ code: user.code }, "OIDC sign-in refused");
      return failed(c, user.code);
    }
    // A session this browser already had ends; the new one replaces it.
    const previous = readSessionCookie(c, deps);
    if (previous !== undefined) endSession(deps.db, previous, now);
    const started = startSession(deps.db, {
      orgId: deps.orgId,
      userId: user.userId,
      method: "oidc",
      now,
    });
    setSessionCookie(c, deps, started);
    return c.redirect(taken.next, 303);
  });

  return app;
}
