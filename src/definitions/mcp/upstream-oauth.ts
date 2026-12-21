import {
  type AuthorizationServerMetadata,
  auth,
  type FetchLike,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from "@modelcontextprotocol/client";
import { accountSettings, setAccountSettings } from "../../store/accounts.ts";
import type { HeelDb } from "../../store/db.ts";
import type { AccountRecord } from "../../store/directory.ts";
import type { Vault } from "../../vault/vault.ts";
import { VaultError } from "../../vault/vault-error.ts";
import { authenticateClient } from "./client-auth.ts";
import { publicOnlyFetch } from "./public-only.ts";
import { type HttpUpstream, hasOwnClient, upstreamSettings } from "./settings.ts";
import { learnSignedInAs, startWithIdentity } from "./upstream-identity.ts";
import type { PendingSignIn, UpstreamSignIns } from "./upstream-sign-ins.ts";

/**
 * heel as the OAuth client of a remote MCP server that wants sign-in. The
 * SDK does the protocol (discovery, dynamic
 * registration, PKCE, refresh); this provider decides where its state lives:
 *
 * - what the server registered heel as: the account's settings (public);
 * - the tokens: the vault, like every other credential (I-02);
 * - a sign-in in progress (its state, PKCE verifier and the authorization
 *   server it discovered): memory, for ten minutes (`./upstream-sign-ins.ts`).
 *
 * A server that answers registration with a client secret is refused, so no
 * secret ever lands in settings: heel registers as a public client.
 *
 * A server without registration signs in only clients registered ahead of
 * time. For one of those the owner brings their own client: its id is in
 * the settings, marked as the owner's, and its secret, if it has one, is
 * sealed in the vault. heel never registers over that client, never
 * forgets it, and sends its secret only to the token endpoint.
 */

/** Where every upstream sends the person back after they sign in. */
export const UPSTREAM_CALLBACK_PATH = "/oauth/upstream/callback";

export interface UpstreamOAuthDeps {
  db: HeelDb;
  vault: Vault;
  /** The human plane's public URL; the callback lives there. */
  publicUrl: URL;
  now: () => Date;
}

function httpUpstream(db: HeelDb, accountId: string): HttpUpstream {
  const settings = accountSettings(db, accountId);
  if (settings !== null) {
    const upstream = upstreamSettings(settings);
    if (upstream !== null && upstream.transport === "http") return upstream;
  }
  throw new Error(`account ${accountId} isn't a remote MCP server`);
}

/**
 * The OAuth client provider for one account. `signIn` is set only while a
 * person is signing in: it holds their state and receives the authorization
 * URL to send their browser to.
 */
export class UpstreamOAuthProvider implements OAuthClientProvider {
  readonly #deps: UpstreamOAuthDeps;
  readonly #accountId: string;
  readonly #signIn: { state: string; pending: PendingSignIn } | null;
  /** Where to send the person's browser, once `auth` asks to redirect. */
  authorizationUrl: URL | null = null;
  /** A sign-in's `id_token`, in memory only, to read whose account it was (`./upstream-identity.ts`). */
  idToken: string | null = null;

  constructor(
    deps: UpstreamOAuthDeps,
    accountId: string,
    signIn: { state: string; pending: PendingSignIn } | null = null,
  ) {
    this.#deps = deps;
    this.#accountId = accountId;
    this.#signIn = signIn;
  }

  get redirectUrl(): string {
    return new URL(UPSTREAM_CALLBACK_PATH, this.#deps.publicUrl).toString();
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "heel",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  state(): string {
    if (this.#signIn === null) throw new Error("no sign-in in progress for this account");
    return this.#signIn.state;
  }

  /**
   * The client heel signs in as. An owner's client is its id and the issuer
   * its first sign-in found, never its secret (that goes through
   * `addClientAuthentication`). Should the server later name another
   * issuer, the SDK sets the client aside and tries to register, which
   * `saveClientInformation` refuses: the secret never reaches a token
   * endpoint of another authorization server.
   */
  clientInformation(): StoredOAuthClientInformation | undefined {
    const upstream = httpUpstream(this.#deps.db, this.#accountId);
    const client = upstream.oauthClient;
    if (client !== undefined && hasOwnClient(upstream)) {
      const { issuer } = client;
      return { client_id: client.client_id, ...(typeof issuer === "string" && { issuer }) };
    }
    return client as StoredOAuthClientInformation | undefined;
  }

  saveClientInformation(info: StoredOAuthClientInformation): void {
    if ("client_secret" in info && info.client_secret !== undefined) {
      throw new Error(
        "the server registered heel as a confidential client; heel only connects as a public one",
      );
    }
    const upstream = httpUpstream(this.#deps.db, this.#accountId);
    if (hasOwnClient(upstream)) {
      if (info.client_id !== upstream.oauthClient?.client_id) {
        throw new Error(
          "this account signs in with its owner's own OAuth client; heel won't register",
        );
      }
      // The SDK stamping the issuer it found on the owner's client: only that is kept.
      const oauthClient = {
        client_id: info.client_id,
        source: "owner",
        ...(info.issuer !== undefined && { issuer: info.issuer }),
      };
      setAccountSettings(this.#deps.db, this.#accountId, { ...upstream, oauthClient });
      return;
    }
    // Only heel marks a client as the owner's, never a server's registration answer.
    const registered = Object.fromEntries(
      Object.entries(info).filter(([key]) => key !== "source"),
    ) as StoredOAuthClientInformation;
    setAccountSettings(this.#deps.db, this.#accountId, { ...upstream, oauthClient: registered });
  }

  /**
   * Says who heel is on every request to the token endpoint, and nowhere
   * else: the SDK calls this only there (`./client-auth.ts`). An arrow,
   * since the SDK calls it detached from the provider.
   */
  readonly addClientAuthentication = (
    headers: Headers,
    params: URLSearchParams,
    _url: string | URL,
    metadata?: AuthorizationServerMetadata,
  ): void => {
    const client = this.clientInformation();
    if (client === undefined) throw new Error("no OAuth client for this account");
    const secret = this.#deps.vault.clientSecret(this.#accountId);
    authenticateClient({ headers, params }, client.client_id, secret, metadata);
  };

  tokens(): StoredOAuthTokens | undefined {
    let credential: ReturnType<Vault["get"]>;
    try {
      credential = this.#deps.vault.get(this.#accountId);
    } catch (error) {
      if (error instanceof VaultError && error.code === "no_credential") return undefined;
      throw error;
    }
    if (credential.type !== "oauth") return undefined;
    const now = this.#deps.now().getTime();
    return {
      access_token: credential.accessToken.reveal(),
      token_type: "Bearer",
      ...(credential.refreshToken !== null && { refresh_token: credential.refreshToken.reveal() }),
      ...(credential.expiresAt !== null && {
        expires_in: Math.max(0, Math.floor((credential.expiresAt.getTime() - now) / 1_000)),
      }),
      ...(credential.scope !== null && { scope: credential.scope }),
    } as StoredOAuthTokens;
  }

  /**
   * Stores new tokens in the vault. Only a sign-in marks the account usable:
   * the SDK also saves tokens while refreshing (and to stamp their issuer),
   * and that must not undo an account its server has said needs its owner.
   * A refresh that rotates no refresh token keeps the old one; a sign-in
   * never does, since the person may have signed in as someone else.
   */
  saveTokens(tokens: StoredOAuthTokens): void {
    const signingIn = this.#signIn !== null;
    let refreshToken = tokens.refresh_token;
    if (!signingIn) refreshToken ??= this.tokens()?.refresh_token;
    const payload = {
      type: "oauth",
      accessToken: tokens.access_token,
      ...(refreshToken !== undefined && { refreshToken }),
      ...(tokens.expires_in !== undefined && {
        expiresAt: this.#deps.now().getTime() + tokens.expires_in * 1_000,
      }),
      ...(tokens.scope !== undefined && { scope: tokens.scope }),
    } as const;
    this.#deps.vault.put(this.#accountId, payload, { activate: signingIn });
    if (signingIn) this.idToken = tokens.id_token ?? null;
  }

  /**
   * During a sign-in, where to send the person. Outside one (a call), the
   * server wants a person to sign in again and no refresh will do: the
   * account stops being ready, so its owner sees it on Connections and
   * every call is refused until they sign in.
   */
  redirectToAuthorization(url: URL): void {
    this.authorizationUrl = url;
    if (this.#signIn === null) this.#deps.vault.requireReconnect(this.#accountId);
  }

  /**
   * The server said something heel holds is no longer good. Tokens: the
   * account needs a new sign-in (outside one; a sign-in replaces them
   * anyway). The registered client: forgotten, so the next sign-in
   * registers heel again instead of failing with the old one forever. An
   * owner's own client is kept: heel can't register another, and a server
   * refusing it is for its owner to fix at the service.
   */
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "client" || scope === "all") this.#forgetRegisteredClient();
    if ((scope === "tokens" || scope === "all") && this.#signIn === null) {
      this.#deps.vault.requireReconnect(this.#accountId);
    }
  }

  #forgetRegisteredClient(): void {
    const upstream = httpUpstream(this.#deps.db, this.#accountId);
    if (hasOwnClient(upstream)) return;
    const kept = Object.fromEntries(
      Object.entries(upstream).filter(([key]) => key !== "oauthClient"),
    );
    setAccountSettings(this.#deps.db, this.#accountId, kept);
  }

  saveCodeVerifier(verifier: string): void {
    if (this.#signIn === null) throw new Error("no sign-in in progress for this account");
    this.#signIn.pending.verifier = verifier;
  }

  codeVerifier(): string {
    if (this.#signIn === null || this.#signIn.pending.verifier === "") {
      throw new Error("no sign-in in progress for this account");
    }
    return this.#signIn.pending.verifier;
  }

  /**
   * What the start of a sign-in discovered, kept with its verifier so the
   * callback is held to the same authorization server. Outside a sign-in
   * (a refresh, a call answered 401) there is nothing to keep: the SDK
   * discovers afresh.
   */
  saveDiscoveryState(state: OAuthDiscoveryState): void {
    if (this.#signIn !== null) this.#signIn.pending.discovery = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.#signIn?.pending.discovery;
  }
}

/**
 * The fetch a sign-in uses. For a server an agent asked for, every URL the
 * server's metadata names (its authorization server, its registration and
 * token endpoints) is held to public https hosts too.
 */
function signInFetch(
  deps: { fetch?: FetchLike; resolveHost?: (host: string) => Promise<readonly string[]> },
  upstream: { publicOnly: boolean },
): FetchLike | undefined {
  if (!upstream.publicOnly) return deps.fetch;
  return publicOnlyFetch(deps.fetch ?? fetch, deps.resolveHost);
}

/**
 * Starts a sign-in for an account: discovers the server's authorization
 * server, registers heel if needed, and returns the URL to send the person's
 * browser to.
 */
export async function startUpstreamSignIn(
  deps: UpstreamOAuthDeps & {
    signIns: UpstreamSignIns;
    fetch?: FetchLike;
    resolveHost?: (host: string) => Promise<readonly string[]>;
  },
  account: AccountRecord,
  userId: string,
  options: { identity?: boolean } = {},
): Promise<URL> {
  const upstream = httpUpstream(deps.db, account.id);
  const state = deps.signIns.open({ accountId: account.id, userId }, deps.now());
  const pending = deps.signIns.get(state, deps.now());
  if (pending === null) throw new Error("the sign-in expired before it started");
  const provider = new UpstreamOAuthProvider(deps, account.id, { state, pending });
  const fetchFn = signInFetch(deps, upstream);
  // A person asked to sign in, so always send them to the server, even when
  // the tokens heel holds would refresh: that's how they switch accounts or
  // replace a sign-in. Without this, the SDK refreshes and never redirects.
  const asking = { pending, upstream, fetchFn, identity: options.identity !== false };
  const result = await startWithIdentity(asking, (asked) =>
    auth(provider, {
      serverUrl: upstream.url,
      forceReauthorization: true,
      ...(asked !== undefined && { scope: asked }),
      ...(fetchFn !== undefined && { fetchFn }),
    }),
  );
  if (result !== "REDIRECT" || provider.authorizationUrl === null) {
    throw new Error("the server didn't ask for sign-in");
  }
  return provider.authorizationUrl;
}

/** Finishes a sign-in with the code the server sent back; the tokens go to the vault. */
export async function finishUpstreamSignIn(
  deps: UpstreamOAuthDeps & {
    fetch?: FetchLike;
    resolveHost?: (host: string) => Promise<readonly string[]>;
  },
  signIn: { state: string; pending: PendingSignIn },
  callback: URLSearchParams,
): Promise<void> {
  const code = callback.get("code");
  if (code === null) throw new Error(callback.get("error") ?? "the server sent no code");
  const upstream = httpUpstream(deps.db, signIn.pending.accountId);
  const provider = new UpstreamOAuthProvider(deps, signIn.pending.accountId, signIn);
  const fetchFn = signInFetch(deps, upstream);
  // RFC 9207: the server says who it is on the way back. The SDK checks it
  // against the issuer this sign-in discovered, and refuses a server that
  // promised `iss` and left it off.
  const iss = callback.get("iss");
  const result = await auth(provider, {
    serverUrl: upstream.url,
    authorizationCode: code,
    ...(iss !== null && { iss }),
    ...(fetchFn !== undefined && { fetchFn }),
  });
  if (result !== "AUTHORIZED") throw new Error("the server didn't accept the sign-in");
  await learnSignedInAs(deps, signIn.pending, provider, fetchFn ?? fetch);
}
