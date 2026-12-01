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

/** Sign-ins in progress, by their OAuth `state`. */
export class UpstreamSignIns {
  readonly #byState = new Map<string, PendingSignIn>();
  /** Accounts whose last sign-in failed in a way trying again won't fix. */
  readonly #stuck = new Set<string>();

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

  /** Records how an account's last sign-in ended: stuck, or not. */
  ended(accountId: string, stuck: boolean): void {
    if (stuck) this.#stuck.add(accountId);
    else this.#stuck.delete(accountId);
  }

  /** The account's last sign-in failed in a way trying again won't fix. */
  stuck(accountId: string): boolean {
    return this.#stuck.has(accountId);
  }
}
