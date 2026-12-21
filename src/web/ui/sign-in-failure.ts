import { CLIENT_REFUSED, NO_CLIENT_REGISTRATION } from "../../definitions/mcp/upstream-sign-ins.ts";

/** A sign-in that failed a check of who the server is: after the notice's "Signing in didn't work." */
export const WONT_WORK_ON_RETRY = "It failed a security check, so trying again won't help.";

const RECONNECT =
  "Remove this account, then connect it again: heel connect mcp --as <name> --url <its address> --client-id <id>, with --client-secret-stdin if it has a secret, or --credential-stdin with an API key.";

const NEEDS_OWN_CLIENT = `This server signs in only apps registered ahead of time, so heel can't register itself. Register an OAuth app with the service, then use it here. ${RECONNECT}`;

const CLIENT_REFUSED_LINE =
  "The server refused heel's OAuth client. If it's an app you registered, check its client id, secret and redirect URI at the service, then sign in again.";

/** Pure: where the owner registers heel's callback, for a notice that asks them to. */
function redirectNote(callbackUrl: string): string {
  return ` Give the app this redirect URI: ${callbackUrl}`;
}

/**
 * Pure: why a sign-in that trying again won't fix failed, after "Signing in
 * didn't work." `callbackUrl` is the redirect URI an app the owner registers
 * must list.
 */
export function stuckNotice(reason: string, callbackUrl: string): string {
  if (reason === NO_CLIENT_REGISTRATION) return NEEDS_OWN_CLIENT + redirectNote(callbackUrl);
  if (reason === CLIENT_REFUSED) return CLIENT_REFUSED_LINE + redirectNote(callbackUrl);
  return WONT_WORK_ON_RETRY;
}

/** Pure: the same, as the account's own line on Connections. */
export function stuckLine(reason: string): string {
  if (reason === NO_CLIENT_REGISTRATION) return NEEDS_OWN_CLIENT;
  if (reason === CLIENT_REFUSED) return CLIENT_REFUSED_LINE;
  return "Sign-in failed a security check, so trying again won't help.";
}
