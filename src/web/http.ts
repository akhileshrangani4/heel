import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { agentNameOf } from "../store/directory.ts";
import { findPerson } from "../store/people.ts";
import type { ChallengeBinding } from "./challenges.ts";
import type { HumanPlaneDeps } from "./deps.ts";
import type { AssertionSubject } from "./passkeys.ts";
import {
  csrfMatches,
  readSession,
  type SessionView,
  type StartedSession,
  sessionCookieName,
} from "./sessions.ts";
import { errorPage } from "./ui/error-page.ts";
import { type Html, html, toHtmlString } from "./ui/html.ts";
import { type PageProps, page, type Viewer } from "./ui/layout.ts";
import { waitingVersion } from "./waiting.ts";

/**
 * Plumbing every human-plane route shares: who is signed in, and the checks
 * every state-changing request passes. Routes stay small because the rules
 * about cookies, origins and CSRF live only here. What every route is given
 * is `HumanPlaneDeps`, in deps.ts.
 */

/** What a route behind `requireSession` can read from the context. */
export interface SignedInEnv {
  Variables: { session: SessionView; approvalsWaiting?: number; waitingVersion?: string };
}

/** The header the page script sends its CSRF token in; plain forms send a `csrf` field. */
export const CSRF_HEADER = "x-heel-csrf";

export function viewerOf(session: SessionView): Viewer {
  return { name: session.userName, role: session.role, csrfToken: session.csrfToken };
}

/** Renders a full page. Every human-plane page goes through `page()`, so all share one layout. */
export function renderPage(
  c: Context,
  props: PageProps,
  status: 200 | 400 | 403 | 404 | 503 = 200,
): Response {
  // requireSession counts what waits for the viewer once per page, for the menu, title and banner.
  const signedIn = c as Context<SignedInEnv>;
  const waiting = props.waiting ?? signedIn.get("approvalsWaiting");
  const version = signedIn.get("waitingVersion");
  // no-cache: a page the browser or the installed app restores revalidates
  // first, so it never shows a request as waiting after it was decided.
  // A route that set its own (no-store, for a page showing a one-time secret) keeps it.
  if (!c.res.headers.has("cache-control")) c.header("Cache-Control", "no-cache");
  const full = {
    ...props,
    // A page that answers a post never reloads itself: that would post again.
    ...(c.req.method !== "GET" && { reloads: false }),
    ...(waiting !== undefined && { waiting }),
    ...(version !== undefined && { waitingVersion: version }),
  };
  return c.html(toHtmlString(page(full)), status);
}

/** The 404 for something on the Approvals page that doesn't exist or isn't the viewer's to see. */
export function notFoundPage(c: Context<SignedInEnv>, message: Html): Response {
  return renderPage(
    c,
    {
      title: "Not found",
      viewer: viewerOf(c.get("session")),
      current: "approvals",
      body: html`<h1>Not found</h1>
          <p>${message}</p>`,
    },
    404,
  );
}

/** A person's or an agent's name in this org, or `unknown` once it's gone. */
export function nameOf(deps: HumanPlaneDeps, table: "user" | "agent", id: string): string {
  if (table === "user") return findPerson(deps.db, deps.orgId, id)?.name ?? "unknown";
  return agentNameOf(deps.db, deps.orgId, id) ?? "unknown";
}

/** True for a browser page load or form post, which can show a page; false for a script's fetch. */
export function wantsPage(c: Context): boolean {
  return (c.req.header("accept") ?? "").includes("text/html");
}

/**
 * A refusal or failure a person sees: a page with a way back to Home for a
 * browser (an installed app has no back button), plain text for anything
 * else. Status and wording are the caller's; nothing internal goes in them.
 */
export function errorResponse(
  c: Context,
  status: 403 | 404 | 500,
  title: string,
  message: string,
): Response {
  if (!wantsPage(c)) return c.text(message, status);
  return c.html(
    toHtmlString(page({ title, viewer: null, body: errorPage({ title, message }) })),
    status,
  );
}

/**
 * Lets a request through only with a live session. A page request without
 * one goes to the sign-in page; anything else gets 401, since a script
 * can't follow a redirect into a passkey prompt.
 */
export function requireSession(deps: HumanPlaneDeps): MiddlewareHandler<SignedInEnv> {
  return async (c, next) => {
    const cookie = getCookie(c, sessionCookieName(deps.publicUrl));
    const session = cookieSession(deps, cookie);
    if (session === null || session.orgId !== deps.orgId) {
      if (c.req.method === "GET") {
        // Path and query: an OAuth authorize request needs its parameters back after sign-in.
        const url = new URL(c.req.url);
        const next = encodeURIComponent(url.pathname + url.search);
        return c.redirect(signInPath(next, cookie), 303);
      }
      // A plain form post (sign out, pause, revoke) is a page load: go sign in
      // instead of showing JSON. Nothing was done; the post isn't replayed.
      if (wantsPage(c)) return c.redirect(signInPath("%2F", cookie), 303);
      return c.json({ error: "signed_out" }, 401);
    }
    c.set("session", session);
    if (c.req.method === "GET") {
      // Calls, connection requests, rule changes and recovery links: one count everywhere.
      const { waiting, version } = waitingVersion(deps, session, deps.now());
      c.set("approvalsWaiting", waiting);
      c.set("waitingVersion", version);
    }
    return next();
  };
}

function cookieSession(deps: HumanPlaneDeps, cookie: string | undefined): SessionView | null {
  if (cookie === undefined) return null;
  return readSession(deps.db, cookie, deps.now());
}

function signInPath(next: string, cookie: string | undefined): string {
  if (cookie === undefined) return `/sign-in?next=${next}`;
  // A cookie that no longer opens a session: say so on the sign-in page.
  return `/sign-in?next=${next}&expired`;
}

export function setSessionCookie(c: Context, deps: HumanPlaneDeps, started: StartedSession): void {
  setCookie(c, sessionCookieName(deps.publicUrl), started.cookieValue, {
    path: "/",
    httpOnly: true,
    secure: deps.publicUrl.protocol === "https:",
    // Lax, not Strict: a link or redirect from another site (a Slack or email
    // notification, a connector's sign-in, Google or an MCP server sending
    // you back) is a top-level GET, and it should arrive signed in. Lax still
    // keeps the cookie off cross-site forms, frames and scripts, and every
    // change needs a same-origin POST with a CSRF token on top; deciding
    // needs a passkey. GET routes change nothing a state check doesn't guard.
    sameSite: "Lax",
    expires: started.expiresAt,
  });
}

export function readSessionCookie(c: Context, deps: HumanPlaneDeps): string | undefined {
  return getCookie(c, sessionCookieName(deps.publicUrl));
}

export function clearSessionCookie(c: Context, deps: HumanPlaneDeps): void {
  deleteCookie(c, sessionCookieName(deps.publicUrl), {
    path: "/",
    secure: deps.publicUrl.protocol === "https:",
  });
}

/**
 * OAuth endpoints a connector's servers call directly, server to server. They
 * send no Origin and carry no session; each checks its own credentials
 * (client registration, code plus PKCE verifier, refresh token).
 */
const SERVER_TO_SERVER_PATHS = new Set(["/oauth/register", "/oauth/token"]);

/**
 * Refuses a POST that didn't come from heel's own pages. Browsers send
 * `Origin` on every POST, so a missing or foreign one is refused outright.
 * This runs before CSRF, and also guards the sign-in and enrollment posts,
 * which have no session yet.
 */
export function requireSameOrigin(deps: HumanPlaneDeps): MiddlewareHandler {
  return async (c, next) => {
    if (SERVER_TO_SERVER_PATHS.has(new URL(c.req.url).pathname)) return next();
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      if (c.req.header("origin") !== deps.publicUrl.origin) {
        return c.json({ error: "cross_origin" }, 403);
      }
    }
    return next();
  };
}

/**
 * For script requests from a signed-in page: the CSRF token must arrive in
 * the `x-heel-csrf` header. Runs after `requireSession`.
 */
export function requireCsrfHeader(): MiddlewareHandler<SignedInEnv> {
  return async (c, next) => {
    if (!csrfMatches(c.get("session").csrfToken, c.req.header(CSRF_HEADER))) {
      return c.json({ ok: false, message: "This page is stale. Reload it." }, 403);
    }
    return next();
  };
}

/**
 * For plain form posts from a signed-in page: the CSRF token must arrive in
 * the `csrf` field. Runs after `requireSession`; read fields with `formField`.
 */
export function requireCsrfField(): MiddlewareHandler<SignedInEnv> {
  return async (c, next) => {
    const form = await c.req.parseBody();
    if (!csrfMatches(c.get("session").csrfToken, stringField(form, "csrf"))) {
      return errorResponse(
        c,
        403,
        "This form is out of date",
        "Go back, reload the page and try again.",
      );
    }
    return next();
  };
}

/** A text field of a form post (Hono caches the parsed body after `requireCsrfField`). */
export async function formField(c: Context, name: string): Promise<string | undefined> {
  return stringField(await c.req.parseBody(), name);
}

/** Reads a JSON body; null when it is missing or isn't JSON. */
export async function jsonBody(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

/** A string field from a parsed body, or undefined. */
export function stringField(body: Record<string, unknown> | null, key: string): string | undefined {
  const value = body?.[key];
  if (typeof value === "string") return value;
  return undefined;
}

/** What a signed-in person confirms with a passkey; sign-in has its own routes. */
type ConfirmPurpose = Exclude<AssertionSubject["purpose"], "sign_in">;

/**
 * Answers a passkey challenge bound to `binding` for the signed-in person:
 * the options their page signs, or 400 when they have no passkey.
 */
export async function passkeyChallenge(
  c: Context<SignedInEnv>,
  deps: HumanPlaneDeps,
  purpose: ConfirmPurpose,
  binding: ChallengeBinding,
): Promise<Response> {
  const issued = await deps.passkeys.assertionOptions({
    orgId: deps.orgId,
    purpose,
    userId: c.get("session").userId,
    binding,
    now: deps.now(),
  });
  if (!issued.ok) return c.json({ ok: false, message: "You have no passkey enrolled." }, 400);
  return c.json(issued);
}

/**
 * Checks the signed answer in the JSON body against a `passkeyChallenge` of
 * the same purpose. Returns what the person signed, or null, which the route
 * answers with `passkeyFailed`.
 */
export async function verifiedBinding(
  c: Context<SignedInEnv>,
  deps: HumanPlaneDeps,
  purpose: ConfirmPurpose,
  now?: Date,
): Promise<ChallengeBinding | null> {
  const body = await jsonBody(c);
  const verified = await deps.passkeys.verifyAssertion({
    orgId: deps.orgId,
    purpose,
    userId: c.get("session").userId,
    challengeId: stringField(body, "challengeId") ?? "",
    response: body?.["response"],
    now: now ?? deps.now(),
  });
  if (verified.ok) return verified.binding;
  return null;
}

export function passkeyFailed(c: Context): Response {
  return c.json({ ok: false, message: "The passkey check didn't pass." }, 401);
}
