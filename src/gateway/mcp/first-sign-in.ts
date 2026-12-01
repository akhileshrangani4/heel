import type { SignInFailure } from "../../definitions/mcp/upstream-sign-ins.ts";

/**
 * An account an agent asked for that its owner approved but hasn't signed in
 * to yet (`sign_in_needed`). `heel_accounts` with `wait: true` waits on it
 * like a request: until it turns active, its sign-in fails, or the wait for
 * it runs out.
 */

/** How long after approving it heel waits on an account's first sign-in. */
export const FIRST_SIGN_IN_WAIT_MS = 60 * 60_000;

export interface FirstSignIn {
  accountId: string;
  alias: string;
  provider: string;
  /** When heel stops waiting on it. */
  until: Date;
  /** How its last sign-in failed, if one did; one trying again can fix keeps it waiting. */
  failure: SignInFailure | null;
}

/**
 * Pure: of the accounts the agent may use, those it asked for that still
 * wait for their first sign-in. One whose sign-in failed a check trying
 * again won't fix no longer waits, nor one approved too long ago.
 */
export function firstSignInsWaiting(
  accounts: readonly { id: string; alias: string; provider: string; status: string }[],
  connected: readonly { accountId: string; connectedAt: Date }[],
  lastFailure: (accountId: string) => SignInFailure | null,
  at: Date,
): FirstSignIn[] {
  const connectedAt = new Map(connected.map((c) => [c.accountId, c.connectedAt]));
  return accounts.flatMap((account) => {
    const since = connectedAt.get(account.id);
    if (account.status !== "sign_in_needed" || since === undefined) return [];
    const until = new Date(since.getTime() + FIRST_SIGN_IN_WAIT_MS);
    const failure = lastFailure(account.id);
    if (until <= at || failure?.retryHelps === false) return [];
    const { alias, provider } = account;
    return [{ accountId: account.id, alias, provider, until, failure }];
  });
}

/** Pure: a first sign-in as the wait's key sees it, so a repeat failure still reads as a change. */
export function firstSignInKey(signIn: FirstSignIn): string {
  return `${signIn.accountId}:${signIn.failure?.count ?? 0}`;
}

/**
 * Pure: what an account that needs its first sign-in tells the agent: where
 * its owner signs in, and how the last sign-in failed, if it did.
 */
export function signInNotes(
  failure: SignInFailure | null,
  connectionsUrl: string | undefined,
): { signInAt?: string; signInFailed?: { reason: string; retryHelps: boolean } } {
  return {
    ...(connectionsUrl !== undefined && { signInAt: connectionsUrl }),
    ...(failure !== null && {
      signInFailed: { reason: failure.reason, retryHelps: failure.retryHelps },
    }),
  };
}
