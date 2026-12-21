import { Hono } from "hono";
import { GOOGLE_CALLBACK_PATH, MICROSOFT_CALLBACK_PATH } from "../../config/integrations.ts";
import { hideGaps } from "../../core/rules/hide-gaps.ts";
import { CALENDAR_PROFILE, GMAIL_PROFILE, googleSignIn } from "../../definitions/google/oauth.ts";
import { unhideableOperations } from "../../definitions/http/unhideable.ts";
import {
  type HttpUpstream,
  hasOwnClient,
  upstreamSettings,
} from "../../definitions/mcp/settings.ts";
import { UPSTREAM_CALLBACK_PATH } from "../../definitions/mcp/upstream-oauth.ts";
import type { LastFailedSignIn } from "../../definitions/mcp/upstream-sign-ins.ts";
import { microsoftSignIn } from "../../definitions/microsoft/oauth.ts";
import type { ProviderSignIn } from "../../definitions/sign-in.ts";
import { missingSignInSetup } from "../../definitions/sign-in-setup.ts";
import { type IconState, iconStates } from "../../store/account-icons.ts";
import { lastUsedByAccount } from "../../store/activity.ts";
import { sealedClientSecret } from "../../store/client-secrets.ts";
import { hasCredential } from "../../store/credentials.ts";
import type { HeelDb } from "../../store/db.ts";
import { type AccountRecord, accountsOwnedBy } from "../../store/directory.ts";
import { activePeople } from "../../store/people.ts";
import { sharingById } from "../../store/sharing.ts";
import { isMcpProvider } from "../../vault/providers.ts";
import { accountNotes } from "../account-notes.ts";
import type { HumanPlaneDeps } from "../deps.ts";
import { renderPage, requireSession, type SignedInEnv, viewerOf } from "../http.ts";
import type { SessionView } from "../sessions.ts";
import { accountPage } from "../ui/account-page.ts";
import { clientScript } from "../ui/client.ts";
import { connectionsPage, type ServerDetails } from "../ui/connections.ts";
import { holdsReplaceableKey } from "./account-key.ts";
import { connectionIconRoutes, iconPath } from "./connection-icon.ts";
import { FailureNotes, outcomeFrom } from "./connection-notices.ts";
import {
  connectionSignInRoutes,
  GOOGLE_LOOPBACK_PATH,
  isOAuthUpstream,
} from "./connection-sign-in.ts";

/**
 * Connections: the accounts a person owns. `GET /connections` lists them;
 * signing one in (OAuth for remote MCP servers that want it, and built-in
 * mail accounts) is in connection-sign-in.ts.
 */

/** Why an account's last sign-in failed, when trying again won't fix it. */
function stuck(failure: LastFailedSignIn | null): { signInStuck?: string } {
  if (failure === null || failure.retryHelps) return {};
  return { signInStuck: failure.reason };
}

/** Whose account the last sign-in was, when the server said, with a time that parses. */
function signedInAs(upstream: HttpUpstream): { signedInAs?: { email: string; at: Date } } {
  if (upstream.signedInAs === undefined || upstream.signedInAt === undefined) return {};
  const at = new Date(upstream.signedInAt);
  if (Number.isNaN(at.getTime())) return {};
  return { signedInAs: { email: upstream.signedInAs, at } };
}

/** Where an MCP account's server is and how heel gets in, from its settings and the vault; never a secret. */
function serverDetails(db: HeelDb, account: AccountRecord): { server?: ServerDetails } {
  if (!isMcpProvider(account.provider)) return {};
  const upstream = upstreamSettings(account.settings);
  if (upstream === null) return {};
  if (upstream.transport === "stdio") {
    return { server: { transport: "stdio", command: upstream.command, args: upstream.args } };
  }
  let auth: "oauth" | "key" | "none" = "none";
  if (upstream.oauth) auth = "oauth";
  else if (hasCredential(db, account.id)) auth = "key";
  return {
    server: {
      transport: "http",
      url: upstream.url,
      auth,
      ...(upstream.oauthClient !== undefined && { clientId: upstream.oauthClient.client_id }),
      ...(hasOwnClient(upstream) && { ownClient: true }),
      ...(sealedClientSecret(db, account.id) !== null && { clientSecretStored: true }),
      ...signedInAs(upstream),
    },
  };
}

/** The row's logo, when heel has one stored for the account. */
function iconOf(alias: string, state: IconState | undefined): { icon?: string } {
  if (state?.digest == null) return {};
  return { icon: iconPath(alias, state.digest) };
}

export function connectionRoutes(deps: HumanPlaneDeps): Hono<SignedInEnv> {
  const app = new Hono<SignedInEnv>();
  const signedIn = requireSession(deps);
  const oauth = deps.upstreamOAuth;
  const failures = new FailureNotes(deps.now);
  const builtIn = deps.builtInGoogle;
  // Sign-in for built-in mail accounts, by account provider; only for the
  // providers the operator configured a client for.
  const providers = new Map<string, ProviderSignIn>();
  if (oauth !== null) {
    const http = { fetch: oauth.fetch ?? fetch, now: deps.now };
    const { google, microsoft } = deps.providerClients;
    if (google !== null) {
      providers.set("gmail", googleSignIn(http, google, GOOGLE_CALLBACK_PATH, GMAIL_PROFILE));
      providers.set(
        "google-calendar",
        googleSignIn(http, google, GOOGLE_CALLBACK_PATH, CALENDAR_PROFILE),
      );
    } else if (builtIn != null) {
      // heel's own desktop client: each sign-in gets its own loopback redirect.
      const client = { ...builtIn, redirectUri: new URL("http://127.0.0.1") };
      const loopback = { loopback: true };
      providers.set(
        "gmail",
        googleSignIn(http, client, GOOGLE_LOOPBACK_PATH, GMAIL_PROFILE, loopback),
      );
      providers.set(
        "google-calendar",
        googleSignIn(http, client, GOOGLE_LOOPBACK_PATH, CALENDAR_PROFILE, loopback),
      );
    }
    if (microsoft !== null) {
      providers.set("outlook", microsoftSignIn(http, microsoft, MICROSOFT_CALLBACK_PATH));
    }
  }

  /** Every account this person owns, as Connections shows them. */
  const rowsFor = (session: SessionView) => {
    const owned = accountsOwnedBy(deps.db, session.orgId, session.userId);
    const lastUsed = lastUsedByAccount(
      deps.db,
      session.orgId,
      owned.map((a) => a.alias),
    );
    const gaps = hideGaps(
      deps.rules.set,
      owned.map((a) => ({
        alias: a.alias,
        owner: a.ownerName,
        unhideable: unhideableOperations(a.settings),
      })),
    );
    const icons = iconStates(
      deps.db,
      owned.map((a) => a.id),
    );
    // In the background, a week after heel last looked; this page shows what it has now.
    for (const account of owned) if (isMcpProvider(account.provider)) deps.icons?.refresh(account);
    const rows = owned.map((account) => ({
      alias: account.alias,
      ...iconOf(account.alias, icons.get(account.id)),
      unhideable: gaps.find((gap) => gap.alias === account.alias)?.operations ?? [],
      lastUsedAt: lastUsed.get(account.alias) ?? null,
      provider: account.provider,
      status: account.status,
      signsIn:
        providers.has(account.provider) || (oauth !== null && isOAuthUpstream(account.settings)),
      ...stuck(oauth?.signIns.lastFailure(account.id) ?? null),
      // From the config, not `providers`: that's also empty when the vault is closed.
      holdsKey: holdsReplaceableKey(deps.db, account),
      sharing: sharingById(deps.db, session.orgId, account.id),
      ...serverDetails(deps.db, account),
      setup: missingSignInSetup(account.provider, {
        google: deps.providerClients.google !== null || builtIn != null,
        microsoft: deps.providerClients.microsoft !== null,
      }),
    }));
    return rows;
  };

  const manageFor = (session: SessionView) => ({
    csrfToken: session.csrfToken,
    people: activePeople(deps.db, session.orgId)
      .filter((u) => u.id !== session.userId)
      .map((u) => u.name)
      .sort(),
    groups: deps.oidc != null,
    admin: session.role === "admin",
    callbackUrl: new URL(UPSTREAM_CALLBACK_PATH, deps.publicUrl).toString(),
  });

  app.get("/connections", signedIn, (c) => {
    const session = c.get("session");
    const rows = rowsFor(session);
    return renderPage(c, {
      title: "Connections",
      viewer: viewerOf(session),
      script: clientScript(session.csrfToken),
      current: "connections",
      body: connectionsPage({
        rows,
        // "Connected" only for an account that is: a crafted link can't claim it.
        outcome: outcomeFrom(
          c.req.query(),
          failures,
          new Set(rows.filter((row) => row.status === "active").map((row) => row.alias)),
          new Set(rows.map((row) => row.alias)),
          accountNotes(deps).take(session.userId, c.req.query("note") ?? ""),
        ),
        signInForm: { action: "/connections/sign-in", csrfToken: session.csrfToken },
        now: deps.now(),
        manage: manageFor(session),
      }),
    });
  });

  // One account's own page; only its owner manages it.
  app.get("/connections/:alias", signedIn, (c) => {
    const session = c.get("session");
    const rows = rowsFor(session);
    const row = rows.find((r) => r.alias === c.req.param("alias"));
    if (row === undefined) return c.text("There's no account of yours by that name.", 404);
    return renderPage(c, {
      title: row.alias,
      viewer: viewerOf(session),
      script: clientScript(session.csrfToken),
      current: "connections",
      body: accountPage({
        row,
        manage: manageFor(session),
        signInForm: { action: "/connections/sign-in", csrfToken: session.csrfToken },
        outcome: outcomeFrom(
          c.req.query(),
          failures,
          new Set(rows.filter((r) => r.status === "active").map((r) => r.alias)),
          new Set(rows.map((r) => r.alias)),
          accountNotes(deps).take(session.userId, c.req.query("note") ?? ""),
        ),
        now: deps.now(),
      }),
    });
  });

  app.route("/", connectionIconRoutes(deps));
  if (oauth === null) return app;
  return app.route("/", connectionSignInRoutes(deps, { oauth, providers, failures }));
}
