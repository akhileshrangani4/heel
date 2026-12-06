import { NO_CLIENT_REGISTRATION } from "../../definitions/mcp/upstream-sign-ins.ts";

/** A sign-in that failed a check of who the server is: after the notice's "Signing in didn't work." */
export const WONT_WORK_ON_RETRY = "It failed a security check, so trying again won't help.";

const NEEDS_A_KEY =
  "This server signs in only apps it registered ahead of time, so heel can't sign in to it. Remove this account, then connect it again with an API key from the service: heel connect mcp --as <name> --url <its address> --credential-stdin";

/** Pure: why a sign-in that trying again won't fix failed, after "Signing in didn't work." */
export function stuckNotice(reason: string): string {
  if (reason === NO_CLIENT_REGISTRATION) return NEEDS_A_KEY;
  return WONT_WORK_ON_RETRY;
}

/** Pure: the same, as the account's own line on Connections. */
export function stuckLine(reason: string): string {
  if (reason === NO_CLIENT_REGISTRATION) return NEEDS_A_KEY;
  return "Sign-in failed a security check, so trying again won't help.";
}
