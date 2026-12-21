import { Hono } from "hono";
import { isLoopbackUrl } from "../../config/schema.ts";
import { upstreamSettings } from "../../definitions/mcp/settings.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../definitions/mcp/upstream-oauth.ts";
import { finishUpstreamSignIn } from "../../definitions/mcp/upstream-sign-in.ts";
import { failedSignIn } from "../../definitions/mcp/upstream-sign-ins.ts";
import { finishSignIn, type ProviderSignIn, startSignIn } from "../../definitions/sign-in.ts";
import { accountsOwnedBy } from "../../store/directory.ts";
import { errorShape } from "../../util/error-shape.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import {
  formField,
  renderPage,
  requireCsrfField,
  requireSession,
  type SignedInEnv,
  viewerOf,
} from "../http.ts";
import { LoopbackRedirects } from "../loopback.ts";
import type { SessionView } from "../sessions.ts";
import { loopbackSignInPage } from "../ui/loopback-sign-in.ts";
import { stuckNotice } from "../ui/sign-in-failure.ts";
import { signInFinishedPage } from "../ui/sign-in-tab.ts";
import { back, type FailureNotes } from "./connection-notices.ts";
import { pasteRefusal, withScheme } from "./google-paste.ts";
import { upstreamSignInLocation } from "./upstream-sign-in-start.ts";

/** Where heel's built-in Google client finishes a sign-in, and where a pasted address goes. */
export const GOOGLE_LOOPBACK_PATH = "/connections/google/return";
const GOOGLE_PASTE_PATH = "/connections/google/paste";

/**
 * Signing a connection in, for the person who owns it.
 *
 * - `POST /connections/sign-in` starts a sign-in: heel discovers the server's
 *   authorization server, registers itself if needed, and sends the browser
 *   there.
 * - `GET /oauth/upstream/callback` finishes it: heel exchanges the code and
 *   keeps the tokens in its vault. Only the person who started a sign-in
 *   can finish it, and each one works once.
 * - Built-in mail accounts sign in the same way through the operator's own
 *   client: Gmail with Google, back to `/oauth/google/callback`, and
 *   Outlook with Microsoft, back to `/oauth/microsoft/callback`. A
 *   callback only finishes a sign-in for an account of its own provider.
 */

export function isOAuthUpstream(settings: Record<string, unknown>): boolean {
  const upstream = upstreamSettings(settings);
  return upstream?.transport === "http" && upstream.oauth;
}

function providerOf(
  providers: ReadonlyMap<string, ProviderSignIn>,
  account: { provider: string } | undefined,
): ProviderSignIn | undefined {
  if (account === undefined) return undefined;
  return providers.get(account.provider);
}

/** The account a sign-in was started for, while it's still this person's. */
function pendingAccount(
  deps: HumanPlaneDeps,
  session: SessionView,
  pending: { accountId: string } | null,
) {
  if (pending === null) return undefined;
  const owned = accountsOwnedBy(deps.db, session.orgId, session.userId);
  return owned.find((a) => a.id === pending.accountId);
}

export function connectionSignInRoutes(
  deps: HumanPlaneDeps,
  {
    oauth,
    providers,
    failures,
  }: {
    oauth: NonNullable<HumanPlaneDeps["upstreamOAuth"]>;
    /** Sign-in for built-in mail accounts, by account provider. */
    providers: ReadonlyMap<string, ProviderSignIn>;
    /** The Connections page's own, so the notice it shows is the one written here. */
    failures: FailureNotes;
  },
): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);
  const loopbacks = new LoopbackRedirects(new URL(GOOGLE_LOOPBACK_PATH, deps.publicUrl));
  // The redirect URI an OAuth app the owner registers for a server must list.
  const callbackUrl = new URL(UPSTREAM_CALLBACK_PATH, deps.publicUrl).toString();
  const oauthDeps = {
    db: deps.db,
    vault: oauth.vault,
    publicUrl: deps.publicUrl,
    now: deps.now,
    ...(oauth.fetch !== undefined && { fetch: oauth.fetch }),
    ...(deps.resolveHost !== undefined && { resolveHost: deps.resolveHost }),
  };
  const startDeps = { ...oauthDeps, signIns: oauth.signIns };

  app.post("/connections/sign-in", signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const alias = (await formField(c, "alias")) ?? "";
    const account = accountsOwnedBy(deps.db, session.orgId, session.userId).find(
      (a) => a.alias === alias,
    );
    const provider = providerOf(providers, account);
    if (account !== undefined && provider !== undefined && provider.loopback === true) {
      const redirectUri = await loopbacks.open(account.id);
      const { url, state } = startSignIn(
        { signIns: oauth.signIns, now: deps.now },
        provider,
        account,
        session.userId,
        redirectUri,
      );
      return renderPage(c, {
        title: "Sign in with Google",
        viewer: viewerOf(session),
        current: "connections",
        body: loopbackSignInPage({
          alias: account.alias,
          google: url.toString(),
          paste: { action: GOOGLE_PASTE_PATH, csrfToken: session.csrfToken },
          state,
          remote: !isLoopbackUrl(deps.publicUrl),
        }),
      });
    }
    if (account !== undefined && provider !== undefined) {
      const { url } = startSignIn(
        { signIns: oauth.signIns, now: deps.now },
        provider,
        account,
        session.userId,
      );
      return c.redirect(url.toString(), 303);
    }
    if (account === undefined || !isOAuthUpstream(account.settings)) {
      return c.text("Refused: no such account that signs in.", 404);
    }
    const start = { account, userId: session.userId };
    return c.redirect(await upstreamSignInLocation(deps, startDeps, failures, start), 303);
  });

  app.get(UPSTREAM_CALLBACK_PATH, signedIn, async (c) => {
    const session = c.get("session");
    const params = new URL(c.req.url).searchParams;
    const state = params.get("state") ?? "";
    const pending = oauth.signIns.take(state, deps.now());
    // Only the person who started this sign-in can finish it.
    if (pending === null || pending.userId !== session.userId) {
      return c.redirect(
        back({ failed: failures.add("", "That sign-in expired or wasn't yours. Start again.") }),
        303,
      );
    }
    const account = accountsOwnedBy(deps.db, session.orgId, session.userId).find(
      (a) => a.id === pending.accountId,
    );
    const alias = account?.alias ?? "";
    // It asked whose account this is and the server refused those scopes: ask again without.
    if (
      params.get("error") === "invalid_scope" &&
      pending.identity === true &&
      account !== undefined
    ) {
      const start = { account, userId: session.userId, identity: false };
      return c.redirect(await upstreamSignInLocation(deps, startDeps, failures, start), 303);
    }
    try {
      await finishUpstreamSignIn(oauthDeps, { state, pending }, params);
    } catch (error) {
      // The error's name only: its message can carry what the callback sent.
      deps.log.warn({ account: alias, error: errorShape(error) }, "upstream sign-in failed");
      const failure = failedSignIn(error);
      oauth.signIns.failed(pending.accountId, failure);
      let message = "The server didn't accept the sign-in.";
      if (!failure.retryHelps) message = stuckNotice(failure.reason, callbackUrl);
      return c.redirect(back({ account: alias, failed: failures.add(alias, message) }), 303);
    }
    oauth.signIns.succeeded(pending.accountId);
    deps.log.info({ account: alias, by: session.userId }, "signed in to an upstream MCP server");
    return c.redirect(back({ account: alias, connected: "1" }), 303);
  });

  // A browser that isn't on heel's host can't load the loopback redirect; the
  // person pastes its address here instead. Only an address for this
  // sign-in's own listener, for a sign-in this person started, goes on to
  // the callback, which checks everything again.
  app.post(GOOGLE_PASTE_PATH, signedIn, requireCsrfField(), async (c) => {
    const session = c.get("session");
    const state = (await formField(c, "state")) ?? "";
    const address = withScheme(((await formField(c, "address")) ?? "").trim());
    const pending = oauth?.signIns.get(state, deps.now()) ?? null;
    const pasted = URL.parse(address);
    const ownListener =
      pending !== null &&
      pending.userId === session.userId &&
      pending.redirectUri !== undefined &&
      pasted !== null &&
      pasted.origin === new URL(pending.redirectUri).origin &&
      pasted.pathname === "/" &&
      pasted.searchParams.get("state") === state;
    if (!ownListener || pasted === null) {
      // Why, without the address itself (it carries the sign-in code).
      const reason = pasteRefusal(pending, session.userId, pasted, state);
      deps.log.info({ by: session.userId, reason }, "Google sign-in paste refused");
      return c.redirect(
        back({
          failed: failures.add(
            "",
            "That isn't the address Google sent you to. Start again and paste the address of the page that didn't load.",
          ),
        }),
        303,
      );
    }
    const forward = new URLSearchParams();
    for (const key of ["code", "state", "error"]) {
      const value = pasted.searchParams.get(key);
      if (value !== null) forward.set(key, value);
    }
    // Pasted on the sign-in page itself: the result shows right here.
    forward.set("pasted", "1");
    return c.redirect(`${GOOGLE_LOOPBACK_PATH}?${forward}`, 303);
  });

  // One route per callback path; Gmail and Google Calendar share Google's.
  const callbackPaths = new Set([...providers.values()].map((p) => p.callbackPath));
  for (const callbackPath of callbackPaths) {
    // Google opened in a new tab: the result goes back to the tab the sign-in started from.
    const newTab = [...providers.values()].some(
      (p) => p.callbackPath === callbackPath && p.loopback === true,
    );
    app.get(callbackPath, signedIn, async (c) => {
      const session = c.get("session");
      const params = new URL(c.req.url).searchParams;
      const done = (alias: string, outcome: Record<string, string>): Response => {
        const to = back({ account: alias, ...outcome });
        if (!newTab || params.has("pasted")) return c.redirect(to, 303);
        return renderPage(c, {
          title: "Sign-in",
          viewer: viewerOf(session),
          current: "connections",
          reloads: false,
          body: signInFinishedPage({ alias, to, connected: "connected" in outcome }),
        });
      };
      const pending = oauth.signIns.take(params.get("state") ?? "", deps.now());
      const account = pendingAccount(deps, session, pending);
      const provider = providerOf(providers, account);
      // Only the person who started this sign-in can finish it, and only for
      // an account whose provider comes back to this callback.
      if (
        pending === null ||
        pending.userId !== session.userId ||
        account === undefined ||
        provider === undefined ||
        provider.callbackPath !== callbackPath
      ) {
        if (pending !== null && provider?.loopback === true) loopbacks.close(pending.accountId);
        return c.redirect(
          back({ failed: failures.add("", "That sign-in expired or wasn't yours. Start again.") }),
          303,
        );
      }
      if (provider.loopback === true) loopbacks.close(account.id);
      let finished: Awaited<ReturnType<typeof finishSignIn>>;
      try {
        finished = await finishSignIn(
          { db: deps.db, vault: oauth.vault },
          provider,
          pending,
          params,
        );
      } catch (error) {
        // The network or the store failed, not the sign-in itself.
        deps.log.warn(
          { account: account.alias, error: errorShape(error) },
          `${provider.label} sign-in failed`,
        );
        oauth.signIns.failed(account.id, failedSignIn(error));
        const failed = failures.add(account.alias, `${provider.label} didn't accept the sign-in.`);
        return done(account.alias, { failed });
      }
      if (!finished.ok) {
        deps.log.warn(
          { account: account.alias, code: finished.code },
          `${provider.label} sign-in failed`,
        );
        oauth.signIns.failed(account.id, { reason: finished.code, retryHelps: true });
        const failed = failures.add(account.alias, finished.message);
        return done(account.alias, { failed });
      }
      deps.log.info(
        { account: account.alias, mailbox: finished.mailbox, by: session.userId },
        `signed in to ${provider.label}`,
      );
      oauth.signIns.succeeded(account.id);
      return done(account.alias, { connected: "1" });
    });
  }

  return app;
}
