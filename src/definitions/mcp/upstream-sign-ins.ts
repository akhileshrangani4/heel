import { randomBytes } from "node:crypto";
import {
  AuthorizationServerMismatchError,
  IssuerMismatchError,
  type OAuthDiscoveryState,
  OAuthError,
  OAuthErrorCode,
} from "@modelcontextprotocol/client";

/**
 * Sign-ins in progress, held in memory for ten minutes, and how each
 * account's last one failed. A restart in the middle just means signing in
 * again.
 */

const SIGN_IN_TTL_MS = 10 * 60_000;

export interface PendingSignIn {
  accountId: string;
  /** The person who started it; only they can finish it. */
  userId: string;
  /** The exact redirect URI a loopback sign-in sent; its code exchange must repeat it. */
  redirectUri?: string;
  verifier: string;
  /**
   * The authorization server this sign-in discovered, kept beside the
   * verifier: the callback is checked against it, so a code is only ever
   * redeemed at the server that issued it (the MCP SDK's SEP-2352 binding).
   */
  discovery?: OAuthDiscoveryState;
  /**
   * The sign-in also asked for `openid email`, to learn whose account it is.
   * A server that refuses them is asked again without (`./upstream-identity.ts`).
   */
  identity?: boolean;
  /**
   * This sign-in registers heel afresh, so it can ask for `openid email`
   * where heel's old registration didn't. The new registration waits here,
   * in `client`, until the sign-in finishes: abandoned halfway, the account
   * keeps its old client, which its tokens were issued to.
   */
  fresh?: boolean;
  client?: Record<string, unknown>;
  expiresAt: number;
}

/** How a sign-in failed, as its owner's agent sees it. */
export interface FailedSignIn {
  /** A code or an error's class name, never what the server or callback sent. */
  reason: string;
  /**
   * False when trying again gets the same answer until something changes:
   * it failed a check of who the authorization server is, the server signs
   * in only apps registered ahead of time, or it refused the client.
   */
  retryHelps: boolean;
}

/** The server has no registration endpoint, so heel can't sign in to it at all. */
export const NO_CLIENT_REGISTRATION = "no_client_registration";

/**
 * The server refused the OAuth client heel signed in as, even after heel
 * registered afresh, or the owner's own client, which heel keeps: its owner
 * fixes it at the service, or brings another.
 */
export const CLIENT_REFUSED = "client_refused";

/** Pure: how a sign-in that threw failed. Its message is matched, never passed on. */
export function failedSignIn(error: unknown): FailedSignIn {
  if (
    error instanceof Error &&
    error.message.includes("does not support dynamic client registration")
  ) {
    return { reason: NO_CLIENT_REGISTRATION, retryHelps: false };
  }
  if (
    OAuthError.isInstance(error) &&
    (error.code === OAuthErrorCode.InvalidClient ||
      error.code === OAuthErrorCode.UnauthorizedClient)
  ) {
    return { reason: CLIENT_REFUSED, retryHelps: false };
  }
  if (IssuerMismatchError.isInstance(error)) {
    return { reason: "IssuerMismatchError", retryHelps: false };
  }
  if (AuthorizationServerMismatchError.isInstance(error)) {
    return { reason: "AuthorizationServerMismatchError", retryHelps: false };
  }
  if (error instanceof Error) return { reason: error.name, retryHelps: true };
  return { reason: "sign_in_failed", retryHelps: true };
}

/** An account's last failed sign-in, and how many have failed, so a repeat still reads as a change. */
export type LastFailedSignIn = FailedSignIn & { count: number };

/** How accounts' last sign-ins ended, as heel_accounts reads them. */
export interface SignInOutcomes {
  lastFailure(accountId: string): LastFailedSignIn | null;
}

export class UpstreamSignIns implements SignInOutcomes {
  readonly #byState = new Map<string, PendingSignIn>();
  readonly #failures = new Map<string, LastFailedSignIn>();

  open(input: Omit<PendingSignIn, "expiresAt" | "verifier">, now: Date): string {
    for (const [state, pending] of this.#byState) {
      if (pending.expiresAt <= now.getTime()) this.#byState.delete(state);
    }
    const state = randomBytes(24).toString("base64url");
    this.#byState.set(state, { ...input, verifier: "", expiresAt: now.getTime() + SIGN_IN_TTL_MS });
    return state;
  }

  get(state: string, now: Date): PendingSignIn | null {
    const pending = this.#byState.get(state);
    if (pending === undefined || pending.expiresAt <= now.getTime()) return null;
    return pending;
  }

  /** Takes the sign-in out: a state works once. */
  take(state: string, now: Date): PendingSignIn | null {
    const pending = this.get(state, now);
    this.#byState.delete(state);
    return pending;
  }

  failed(accountId: string, failure: FailedSignIn): void {
    const count = (this.#failures.get(accountId)?.count ?? 0) + 1;
    this.#failures.set(accountId, { ...failure, count });
  }

  succeeded(accountId: string): void {
    this.#failures.delete(accountId);
  }

  lastFailure(accountId: string): LastFailedSignIn | null {
    return this.#failures.get(accountId) ?? null;
  }
}
