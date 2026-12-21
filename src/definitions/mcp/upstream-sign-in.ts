import {
  auth,
  type FetchLike,
  type StoredOAuthClientInformation,
} from "@modelcontextprotocol/client";
import type { AccountRecord } from "../../store/directory.ts";
import { publicOnlyFetch } from "./public-only.ts";
import { hasOwnClient } from "./settings.ts";
import { learnSignedInAs, startWithIdentity } from "./upstream-identity.ts";
import { httpUpstream, type UpstreamOAuthDeps, UpstreamOAuthProvider } from "./upstream-oauth.ts";
import type { PendingSignIn, UpstreamSignIns } from "./upstream-sign-ins.ts";

/**
 * A person signing an account in to its remote MCP server: starting, with
 * the server's sign-in page to send their browser to, and finishing, with
 * the code it sent back. The provider in `./upstream-oauth.ts` keeps the
 * state; this drives the MCP SDK's `auth` through both halves.
 */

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
  const asking = {
    pending,
    upstream,
    fetchFn,
    identity: options.identity !== false,
    ownClient: hasOwnClient(upstream),
  };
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
  // The sign-in finished with a fresh registration: it becomes the account's client.
  const fresh = signIn.pending.client;
  if (signIn.pending.fresh === true && fresh !== undefined) {
    signIn.pending.fresh = false;
    provider.saveClientInformation(fresh as StoredOAuthClientInformation);
  }
  await learnSignedInAs(deps, signIn.pending, provider, fetchFn ?? fetch);
}
