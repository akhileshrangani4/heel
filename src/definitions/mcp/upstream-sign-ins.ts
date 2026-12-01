import { randomBytes } from "node:crypto";
import {
  AuthorizationServerMismatchError,
  IssuerMismatchError,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/client";

/**
 * Sign-ins to remote MCP servers in progress, held in memory for ten
 * minutes. A restart in the middle just means signing in again.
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
  expiresAt: number;
}

/**
 * A sign-in that failed a check of who the authorization server is: its
 * metadata names another issuer, or the callback came from another one.
 * Trying again gets the same answer until the server changes.
 */
export function wontWorkOnRetry(error: unknown): boolean {
  return (
    IssuerMismatchError.isInstance(error) || AuthorizationServerMismatchError.isInstance(error)
  );
}

/** The code an agent sees for a failed sign-in: the error's class name, never its message. */
export function signInFailureCode(error: unknown): string {
  if (IssuerMismatchError.isInstance(error)) return "IssuerMismatchError";
  if (AuthorizationServerMismatchError.isInstance(error)) return "AuthorizationServerMismatchError";
  if (error instanceof Error) return error.name;
  return "sign_in_failed";
}

/** How an account's last sign-in failed, for its owner's agent. */
export interface SignInFailure {
  /** A code or an error's class name, never what the server or callback sent. */
  reason: string;
  /** False when it failed a check of who the server is: trying again gets the same answer. */
  retryHelps: boolean;
  /** How many sign-ins have failed so far, so a repeat failure still reads as a change. */
  count: number;
}

/** How accounts' last sign-ins ended, as heel_accounts reads them. */
export interface SignInOutcomes {
  lastFailure(accountId: string): SignInFailure | null;
}

/** Sign-ins in progress, by their OAuth `state`, and how each account's last one ended. */
export class UpstreamSignIns implements SignInOutcomes {
  readonly #byState = new Map<string, PendingSignIn>();
  /** Accounts whose last sign-in failed, and how. */
  readonly #failures = new Map<string, SignInFailure>();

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

  /** Records a failed sign-in: its code, and whether trying again could help. */
  failed(accountId: string, reason: string, stuck: boolean): void {
    const count = (this.#failures.get(accountId)?.count ?? 0) + 1;
    this.#failures.set(accountId, { reason, retryHelps: !stuck, count });
  }

  /** A sign-in that worked clears what the last one said. */
  succeeded(accountId: string): void {
    this.#failures.delete(accountId);
  }

  lastFailure(accountId: string): SignInFailure | null {
    return this.#failures.get(accountId) ?? null;
  }

  /** The account's last sign-in failed in a way trying again won't fix. */
  stuck(accountId: string): boolean {
    return this.#failures.get(accountId)?.retryHelps === false;
  }
}
