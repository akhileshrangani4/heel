import {
  discoverOAuthServerInfo,
  type FetchLike,
  type OAuthDiscoveryState,
  RegistrationRejectedError,
} from "@modelcontextprotocol/client";
import { accountSettings, setAccountSettings } from "../../store/accounts.ts";
import type { HeelDb } from "../../store/db.ts";
import { cappedFetch } from "./capped-fetch.ts";
import type { PendingSignIn } from "./upstream-sign-ins.ts";

/**
 * Which account a remote MCP server sign-in belongs to, for the owner's
 * Manage panel. When the server's authorization server offers OpenID
 * Connect, a sign-in also asks for `openid email`, and heel keeps the
 * `email` claim from the token response's `id_token` (or, without one,
 * from the userinfo endpoint) in the account's settings.
 *
 * It is display only: never sent to an agent, never used to decide
 * anything. Learning it is never why a sign-in fails: anything that goes
 * wrong leaves the email unset. heel keeps no `id_token`.
 */

const IDENTITY_SCOPES = ["openid", "email"] as const;
const USERINFO_TIMEOUT_MS = 5_000;
const MAX_USERINFO_BYTES = 64 * 1024;
const MAX_EMAIL_LENGTH = 320;

function listsAll(scopes: unknown, wanted: readonly string[]): boolean {
  if (!Array.isArray(scopes)) return false;
  return wanted.every((scope) => scopes.includes(scope));
}

/**
 * Pure: the scope a sign-in asks for, or undefined to leave the SDK's own
 * pick. `auth({ scope })` replaces what the SDK would ask for, so this is
 * that pick (the resource's scopes) plus `openid email`; the SDK still adds
 * `offline_access`. Nothing changes when:
 *
 * - the authorization server doesn't list both `openid` and `email`;
 * - the resource lists no scopes (asking for only `openid email` could
 *   narrow what the sign-in grants);
 * - heel is registered without them. A server may refuse a client the
 *   scopes it didn't register, and accounts signed in before heel asked for
 *   identity are registered that way. The registration says so in its
 *   `scope`; when the server left that out, heel goes by `identityClientId`,
 *   the client its last sign-in asked for identity with and got through.
 */
export function identityScope(
  discovery: OAuthDiscoveryState,
  client: Record<string, unknown> | undefined,
  identityClientId?: string,
): string | undefined {
  if (!listsAll(discovery.authorizationServerMetadata?.scopes_supported, IDENTITY_SCOPES)) {
    return undefined;
  }
  const resourceScopes = discovery.resourceMetadata?.scopes_supported ?? [];
  if (resourceScopes.length === 0) return undefined;
  if (client !== undefined) {
    const registered = client["scope"];
    if (typeof registered === "string") {
      if (!listsAll(registered.split(" "), IDENTITY_SCOPES)) return undefined;
    } else if (client["client_id"] !== identityClientId) {
      return undefined;
    }
  }
  const scopes = new Set([...resourceScopes, ...IDENTITY_SCOPES]);
  return [...scopes].join(" ");
}

/**
 * Discovers the server's authorization server ahead of `auth`, so the scope
 * can depend on it. Null when discovery fails: `auth` then discovers as it
 * always has, and fails the same way it would have.
 */
async function discoverForSignIn(
  serverUrl: string,
  fetchFn: FetchLike | undefined,
): Promise<OAuthDiscoveryState | null> {
  try {
    return await discoverOAuthServerInfo(serverUrl, {
      ...(fetchFn !== undefined && { fetchFn }),
    });
  } catch {
    return null;
  }
}

/**
 * Starts a sign-in, asking for identity when the server offers it (and
 * `identity` isn't turned off, as when the server refused it once). What
 * discovery found is kept with the sign-in for `auth` to reuse. When the
 * server refuses to register heel with the wider scope, it runs once more
 * without. The pending sign-in says which went through, for its callback.
 */
/**
 * Pure: whether a sign-in should register heel afresh to learn whose account
 * it is. heel's registration predates asking for `openid email`, the
 * server offers them, and it registers clients, so a new one costs nothing.
 */
export function registersForIdentity(
  discovery: OAuthDiscoveryState,
  client: Record<string, unknown> | undefined,
  identityClientId: string | undefined,
): boolean {
  if (client === undefined) return false;
  if (identityScope(discovery, client, identityClientId) !== undefined) return false;
  if (identityScope(discovery, undefined) === undefined) return false;
  return typeof discovery.authorizationServerMetadata?.registration_endpoint === "string";
}

export async function startWithIdentity<T>(
  asking: {
    pending: PendingSignIn;
    upstream: {
      url: string;
      oauthClient?: Record<string, unknown> | undefined;
      identityClientId?: string | undefined;
    };
    fetchFn: FetchLike | undefined;
    identity: boolean;
    /** The account signs in with its owner's own client, which heel never registers over. */
    ownClient: boolean;
  },
  run: (scope: string | undefined) => Promise<T>,
): Promise<T> {
  const { pending, upstream } = asking;
  let scope: string | undefined;
  const discovery = await discoverForSignIn(upstream.url, asking.fetchFn);
  if (discovery !== null) {
    pending.discovery = discovery;
    if (asking.identity) {
      let client = upstream.oauthClient;
      if (!asking.ownClient && registersForIdentity(discovery, client, upstream.identityClientId)) {
        pending.fresh = true;
        client = undefined;
      }
      scope = identityScope(discovery, client, upstream.identityClientId);
    }
  }
  pending.identity = scope !== undefined;
  if (scope === undefined) return run(undefined);
  try {
    return await run(scope);
  } catch (error) {
    if (!RegistrationRejectedError.isInstance(error)) throw error;
    // Refused: sign in as before, with the client heel already had, if any.
    pending.identity = false;
    pending.fresh = false;
    delete pending.client;
    return run(undefined);
  }
}

/** Pure: an email worth showing, or null. */
function emailOf(claims: unknown): string | null {
  if (typeof claims !== "object" || claims === null) return null;
  const email = (claims as Record<string, unknown>)["email"];
  if (typeof email !== "string") return null;
  if (email.length > MAX_EMAIL_LENGTH || !email.includes("@")) return null;
  if (/\p{Cc}/u.test(email)) return null;
  return email;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Pure: the email in an `id_token`'s claims, when the token was issued by
 * this sign-in's issuer for heel's client. Decoded, not verified: it came
 * straight from the token endpoint over TLS, and it is only shown.
 */
export function emailFromIdToken(
  idToken: string,
  expected: { issuer: string; clientId: string },
): string | null {
  const parts = idToken.split(".");
  if (parts.length !== 3 || parts[1] === undefined) return null;
  const claims = parseJson(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (typeof claims !== "object" || claims === null) return null;
  const { iss, aud } = claims as Record<string, unknown>;
  if (iss !== expected.issuer) return null;
  const audiences: unknown[] = [];
  if (Array.isArray(aud)) audiences.push(...aud);
  else audiences.push(aud);
  if (!audiences.includes(expected.clientId)) return null;
  return emailOf(claims);
}

/** Pure: `url` is an https URL on the issuer's own origin. */
function onIssuer(url: unknown, issuer: string): url is string {
  if (typeof url !== "string") return false;
  const parsed = URL.parse(url);
  const own = URL.parse(issuer);
  if (parsed === null || own === null) return false;
  return parsed.protocol === "https:" && parsed.origin === own.origin;
}

async function getJson(
  fetchFn: FetchLike,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  try {
    const response = await cappedFetch(fetchFn, MAX_USERINFO_BYTES).fetch(url, {
      headers: { accept: "application/json", ...headers },
      redirect: "error",
      signal: AbortSignal.timeout(USERINFO_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * The email from the authorization server's userinfo endpoint, asked once
 * with the new access token. The endpoint comes from the metadata the
 * sign-in discovered or, as Granola's and Railway's do, from the issuer's
 * OpenID configuration. The token only goes to the issuer's own origin.
 */
export async function emailFromUserinfo(
  fetchFn: FetchLike,
  issuer: string,
  discovered: unknown,
  accessToken: string,
): Promise<string | null> {
  let endpoint = discovered;
  if (endpoint === undefined) {
    const config = await getJson(
      fetchFn,
      `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
      {},
    );
    if (typeof config !== "object" || config === null) return null;
    const doc = config as Record<string, unknown>;
    if (doc["issuer"] !== issuer) return null;
    endpoint = doc["userinfo_endpoint"];
  }
  if (!onIssuer(endpoint, issuer)) return null;
  return emailOf(await getJson(fetchFn, endpoint, { authorization: `Bearer ${accessToken}` }));
}

/**
 * After a sign-in went through: whose account it was, from its `id_token`
 * or, failing that and only when it asked for identity, from userinfo.
 * Kept in the account's settings, or cleared when the server didn't say.
 * Never throws for anything the server sent.
 */
export async function learnSignedInAs(
  deps: { db: HeelDb; now: () => Date },
  pending: PendingSignIn,
  signedIn: {
    idToken: string | null;
    tokens(): { access_token: string } | undefined;
    clientInformation(): { client_id: string } | undefined;
  },
  fetchFn: FetchLike,
): Promise<void> {
  const discovery = pending.discovery;
  const clientId = signedIn.clientInformation()?.client_id;
  const accessToken = signedIn.tokens()?.access_token;
  let email: string | null = null;
  if (discovery !== undefined && clientId !== undefined) {
    const issuer =
      discovery.authorizationServerMetadata?.issuer ?? discovery.authorizationServerUrl;
    if (signedIn.idToken !== null) {
      email = emailFromIdToken(signedIn.idToken, { issuer, clientId });
    }
    if (email === null && pending.identity === true && accessToken !== undefined) {
      const metadata = discovery.authorizationServerMetadata as Record<string, unknown> | undefined;
      email = await emailFromUserinfo(
        fetchFn,
        issuer,
        metadata?.["userinfo_endpoint"],
        accessToken,
      );
    }
  }
  let asked: string | undefined;
  if (pending.identity === true) asked = clientId;
  recordSignedInAs(deps.db, pending.accountId, { email, asked }, deps.now());
}

const RECORDED = new Set(["signedInAs", "signedInAt", "identityClientId"]);

/**
 * Keeps whose sign-in it was, or clears it: a new sign-in always replaces
 * the last one's. `asked` is the client it asked for identity with, if it
 * did, so the next sign-in knows that client may.
 */
function recordSignedInAs(
  db: HeelDb,
  accountId: string,
  learnt: { email: string | null; asked: string | undefined },
  at: Date,
): void {
  const settings = accountSettings(db, accountId);
  if (settings === null) return;
  const kept = Object.fromEntries(Object.entries(settings).filter(([key]) => !RECORDED.has(key)));
  const { email, asked } = learnt;
  setAccountSettings(db, accountId, {
    ...kept,
    ...(email !== null && { signedInAs: email, signedInAt: at.toISOString() }),
    ...(asked !== undefined && { identityClientId: asked }),
  });
}
