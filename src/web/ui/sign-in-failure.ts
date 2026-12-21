import { CLIENT_REFUSED, NO_CLIENT_REGISTRATION } from "../../definitions/mcp/upstream-sign-ins.ts";

/** A sign-in that failed a check of who the server is: after the notice's "Signing in didn't work." */
export const WONT_WORK_ON_RETRY = "It failed a security check, so trying again won't help.";

const CLIENT_REFUSED_LINE =
  "The server refused heel's OAuth client. If it's an app you registered, check its client id, secret and redirect URI at the service, then sign in again.";

/** Pure: what to do about a server that signs in only apps registered ahead of time. */
function needsOwnClient(callbackUrl: string): string {
  return `This server only signs in apps registered with it. Register one with the redirect URI ${callbackUrl}, then add it under OAuth app on the account's page.`;
}

/**
 * Pure: why a sign-in that trying again won't fix failed, after "Signing in
 * didn't work." `callbackUrl` is the redirect URI an app the owner registers
 * must list.
 */
export function stuckNotice(reason: string, callbackUrl: string): string {
  if (reason === NO_CLIENT_REGISTRATION) return needsOwnClient(callbackUrl);
  if (reason === CLIENT_REFUSED) {
    return `${CLIENT_REFUSED_LINE} Its redirect URI must be ${callbackUrl}`;
  }
  return WONT_WORK_ON_RETRY;
}

/** Pure: the same, as the account's own line on Connections. */
export function stuckLine(reason: string): string {
  if (reason === NO_CLIENT_REGISTRATION) {
    return "This server only signs in apps registered with it. Register one, then add it under OAuth app below.";
  }
  if (reason === CLIENT_REFUSED)
    return "The server refused your OAuth app: check it at the service.";
  return "Sign-in failed a security check, so trying again won't help.";
}
