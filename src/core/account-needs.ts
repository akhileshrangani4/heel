/**
 * What an account needs from its owner before calls on it run: a first
 * sign-in (`sign_in_needed`), or a reconnect (`reconnect_required`: a
 * sign-in that expired or was revoked, or a key that isn't stored). Pure.
 */
export type AccountNeed = "sign_in_needed" | "reconnect_required";

/**
 * What an account with this status needs, or null for an active one. Calls
 * run only on an active account, so any other status, even one heel doesn't
 * know, fails closed as needing a reconnect.
 */
export function accountNeed(status: string): AccountNeed | null {
  if (status === "active") return null;
  if (status === "sign_in_needed") return "sign_in_needed";
  return "reconnect_required";
}

export interface AccountNeeds {
  signIn: number;
  reconnect: number;
}

export function accountNeeds(accounts: readonly { status: string }[]): AccountNeeds {
  const needs = { signIn: 0, reconnect: 0 };
  for (const account of accounts) {
    const need = accountNeed(account.status);
    if (need === "sign_in_needed") needs.signIn += 1;
    if (need === "reconnect_required") needs.reconnect += 1;
  }
  return needs;
}

/** "1 to sign in, 2 to reconnect"; empty when nothing needs the person. */
export function accountNeedsText(needs: AccountNeeds): string {
  const parts: string[] = [];
  if (needs.signIn > 0) parts.push(`${needs.signIn} to sign in`);
  if (needs.reconnect > 0) parts.push(`${needs.reconnect} to reconnect`);
  return parts.join(", ");
}
