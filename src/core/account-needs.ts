/**
 * What a person's accounts need from them, counted: a first sign-in
 * (`sign_in_needed`), or a reconnect (`reconnect_required`: a sign-in that
 * expired or was revoked, or a key that isn't stored). Pure.
 */
export interface AccountNeeds {
  signIn: number;
  reconnect: number;
}

export function accountNeeds(accounts: readonly { status: string }[]): AccountNeeds {
  let signIn = 0;
  let reconnect = 0;
  for (const account of accounts) {
    if (account.status === "sign_in_needed") signIn += 1;
    else if (account.status !== "active") reconnect += 1;
  }
  return { signIn, reconnect };
}

/** "1 to sign in, 2 to reconnect"; empty when nothing needs the person. */
export function accountNeedsText(needs: AccountNeeds): string {
  const parts: string[] = [];
  if (needs.signIn > 0) parts.push(`${needs.signIn} to sign in`);
  if (needs.reconnect > 0) parts.push(`${needs.reconnect} to reconnect`);
  return parts.join(", ");
}
